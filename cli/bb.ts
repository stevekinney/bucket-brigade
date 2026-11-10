#!/usr/bin/env bun
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { FITS, FORMATS, SIZES, snap, TRANSFORMABLE, type VariantOptions, variantUrl } from "../src/shared.ts";
import { CommandError, config, deleteAsset, getAsset, listAssets, toKey, uploadFile } from "./store.ts";

const HELP = `bb — Bucket Brigade: shareable links for screenshots and videos

Usage
  bb upload <file...>         Upload files and print their URLs
  bb list                     List assets, newest first
  bb info <key|url>           Show an asset's metadata and saved resized copies
  bb url <key|url>            Print an asset's URL, optionally resized
  bb open <key|url>           Open an asset in the browser
  bb delete <key|url...>      Delete assets and purge them from the edge cache
  bb ui                       Open a local gallery

Resize flags (upload, url, open)
  -w, --width <px>            Width; snaps up to one of ${SIZES.join(", ")}
      --height <px>           Height; snaps the same way
      --fit <mode>            ${[...FITS].join(", ")}
  -q, --quality <1-100>       Defaults to 85
  -f, --format <format>       ${Object.keys(FORMATS).join(", ")} (defaults to webp when resizing)

Other flags
  -m, --markdown              Print Markdown instead of bare URLs (upload, url)
  -n, --limit <count>         Show at most this many assets (list)
      --type <image|video>    Only show this kind of asset (list)
      --json                  Print JSON (list, info, upload)
  -y, --yes                   Skip the delete confirmation
  -p, --port <port>           Port for the gallery (ui), defaults to 9182
      --no-open               Don't open the gallery in a browser (ui)

Assets are keyed by a hash of their contents, so there's no update: upload the new file to get a new URL.`;

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		width: { type: "string", short: "w" },
		height: { type: "string" },
		fit: { type: "string" },
		quality: { type: "string", short: "q" },
		format: { type: "string", short: "f" },
		markdown: { type: "boolean", short: "m" },
		limit: { type: "string", short: "n" },
		type: { type: "string" },
		json: { type: "boolean" },
		yes: { type: "boolean", short: "y" },
		port: { type: "string", short: "p" },
		"no-open": { type: "boolean" },
		help: { type: "boolean", short: "h" },
	},
});

const [command, ...args] = positionals;
const tty = process.stdout.isTTY;
const color = (code: number, text: string) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
// OSC 8 makes the URL clickable in terminals that support it; the visible text is still the full URL.
const link = (url: string) => (tty ? `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\` : url);

function resizeOptions(): VariantOptions {
	const options: VariantOptions = {};
	for (const [flag, name] of [["width", "width"], ["height", "height"]] as const) {
		const requested = values[flag];
		if (!requested) continue;
		const snapped = snap(requested);
		if (!snapped) throw new CommandError(`--${flag} must be a positive number`);
		if (snapped !== Number(requested)) console.error(color(2, `${name} ${requested} snaps to ${snapped}`));
		options[name] = snapped;
	}
	if (values.fit) {
		if (!FITS.has(values.fit)) throw new CommandError(`--fit must be one of ${[...FITS].join(", ")}`);
		options.fit = values.fit;
	}
	if (values.quality) options.quality = Math.min(100, Math.max(10, Math.round(Number(values.quality) / 5) * 5));
	if (values.format) {
		if (!(values.format in FORMATS)) throw new CommandError(`--format must be one of ${Object.keys(FORMATS).join(", ")}`);
		options.format = values.format;
	}
	return options;
}

function format(key: string, contentType: string | undefined, options: VariantOptions, alt = key) {
	const isImage = !contentType || TRANSFORMABLE.has(contentType) || /\.(png|jpe?g|webp|avif|gif)$/i.test(key);
	const original = `${config.baseUrl}/${key}`;
	const url = isImage ? variantUrl(config.baseUrl, key, options) : original;
	if (!values.markdown) return url;
	if (!isImage) return `[${alt}](${original})`;
	return url === original ? `![${alt}](${url})` : `[![${alt}](${url})](${original})`;
}

function openInBrowser(url: string) {
	const command =
		process.platform === "darwin"
			? ["open", url]
			: process.platform === "win32"
				? ["cmd", "/c", "start", "", url]
				: ["xdg-open", url];
	try {
		Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
	} catch {
		console.error(`Couldn't open a browser; visit ${url}`);
	}
}

const formatSize = (bytes: number) => {
	const units = ["B", "KB", "MB", "GB"];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

const formatDate = (iso: string) => {
	const date = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

function requireArgs(min: number, usage: string) {
	if (args.length < min) throw new CommandError(`Usage: bb ${usage}`);
}

async function confirm(message: string) {
	if (values.yes) return true;
	if (!process.stdin.isTTY) throw new CommandError("Refusing to delete without a terminal to confirm; pass --yes");
	process.stdout.write(`${message} [y/N] `);
	for await (const line of console) return /^y(es)?$/i.test(line.trim());
	return false;
}

const commands: Record<string, () => Promise<void>> = {
	async upload() {
		requireArgs(1, "upload <file...>");
		const options = resizeOptions();
		const results = [];
		for (const path of args) {
			const result = await uploadFile(path);
			results.push({ ...result, path });
			if (!values.json) console.log(format(result.key, result.contentType, options, basename(path, extname(path))));
		}
		if (values.json) console.log(JSON.stringify(results, null, 2));
	},

	async list() {
		let assets = await listAssets();
		if (values.type) assets = assets.filter((asset) => asset.contentType.startsWith(`${values.type}/`));
		if (values.limit) assets = assets.slice(0, Number(values.limit));
		if (values.json) return console.log(JSON.stringify(assets, null, 2));
		if (assets.length === 0) return console.error("No assets.");

		for (const asset of assets) {
			const kind = asset.contentType.split("/")[1] ?? asset.contentType;
			console.log(
				`${color(2, formatDate(asset.uploaded))}  ${formatSize(asset.size).padStart(8)}  ${kind.padEnd(5)}  ${link(asset.url)}`,
			);
		}
		if (tty) console.error(color(2, `${assets.length} asset${assets.length === 1 ? "" : "s"}`));
	},

	async info() {
		requireArgs(1, "info <key|url>");
		const asset = await getAsset(toKey(args[0]));
		if (!asset) throw new CommandError(`No asset named ${toKey(args[0])}`);
		if (values.json) return console.log(JSON.stringify(asset, null, 2));

		console.log(`${color(1, asset.key)}
  URL       ${link(asset.url)}
  Type      ${asset.contentType}
  Size      ${formatSize(asset.size)}
  Uploaded  ${formatDate(asset.uploaded)}
  Variants  ${asset.variants.length || "none"}`);
		for (const variant of asset.variants) {
			console.log(`    ${variant.key.split("/").pop()?.padEnd(20)} ${formatSize(variant.size).padStart(8)}`);
		}
	},

	async url() {
		requireArgs(1, "url <key|url>");
		console.log(format(toKey(args[0]), undefined, resizeOptions()));
	},

	async open() {
		requireArgs(1, "open <key|url>");
		openInBrowser(variantUrl(config.baseUrl, toKey(args[0]), resizeOptions()));
	},

	async delete() {
		requireArgs(1, "delete <key|url...>");
		const keys = args.map(toKey);
		if (!(await confirm(`Delete ${keys.join(", ")} and every resized copy?`))) return console.error("Cancelled.");
		for (const key of keys) {
			const result = await deleteAsset(key);
			const copies = result.variants.length;
			console.log(`Deleted ${key}${copies > 0 ? ` and ${copies} resized ${copies === 1 ? "copy" : "copies"}` : ""}`);
		}
	},

	async ui() {
		const { serve } = await import("./ui/server.ts");
		const server = serve(Number(values.port ?? 9182));
		console.log(`Gallery running at ${link(server.url.toString())} (Ctrl+C to stop)`);
		if (!values["no-open"]) openInBrowser(server.url.toString());
	},
};

try {
	if (!command || values.help || command === "help") {
		console.log(HELP);
	} else if (!(command in commands)) {
		throw new CommandError(`Unknown command: ${command}\n\n${HELP}`);
	} else {
		await commands[command]();
	}
} catch (error) {
	if (!(error instanceof CommandError)) throw error;
	console.error(color(31, error.message));
	process.exit(1);
}

