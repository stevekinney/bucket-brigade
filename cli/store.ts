import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const ENV_FILE = join(import.meta.dir, "..", ".env");

// Bun only auto-loads .env from the cwd, and `bb` runs from anywhere.
function loadEnv() {
	try {
		const text = readFileSync(ENV_FILE, "utf8");
		for (const line of text.split("\n")) {
			const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
			if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
		}
	} catch {}
}
loadEnv();

function required(name: string) {
	const value = process.env[name];
	if (!value) {
		throw new CommandError(
			`${name} is not set. Copy .env.example to ${ENV_FILE} and fill it in, or export it in your shell.`,
		);
	}
	return value;
}

// Read lazily so `bb --help` works before anything is configured.
export const config = {
	get baseUrl() {
		return required("BUCKET_BRIGADE_URL").replace(/\/$/, "");
	},
	get bucket() {
		return required("BUCKET_BRIGADE_BUCKET");
	},
	get accountId() {
		return required("BUCKET_BRIGADE_ACCOUNT_ID");
	},
};

const PROFILE = process.env.BUCKET_BRIGADE_PROFILE;

// The project's pinned cf, since list parsing depends on its output format; fall back to whatever is on PATH.
const projectCf = join(import.meta.dir, "..", "node_modules", ".bin", "cf");
const CF = existsSync(projectCf) ? projectCf : "cf";

export interface Asset {
	key: string;
	url: string;
	size: number;
	contentType: string;
	uploaded: string;
}

interface RawObject {
	key: string;
	size: number;
	last_modified: string;
	http_metadata?: { contentType?: string };
}

export class CommandError extends Error {}

async function cf(args: string[]) {
	const command = [CF, ...args, ...(PROFILE ? ["--profile", PROFILE] : [])];
	const proc = Bun.spawn(command, {
		stdout: "pipe",
		stderr: "pipe",
		env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: config.accountId },
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		const output = stderr.trim() || stdout.trim();
		const hint = /\b(401|403)\b|authenticat/i.test(output)
			? `\n\ncf isn't authorized for account ${config.accountId}. Run \`cf auth whoami\` to check which login it's using, sign in with \`cf auth login\`, or set CLOUDFLARE_API_TOKEN to a token with R2 read and write access.`
			: "";
		throw new CommandError(`cf ${args.slice(0, 3).join(" ")} failed:\n${output}${hint}`);
	}
	return { stdout, stderr };
}

const toAsset = (object: RawObject): Asset => ({
	key: object.key,
	url: `${config.baseUrl}/${object.key}`,
	size: object.size,
	contentType: object.http_metadata?.contentType ?? "application/octet-stream",
	uploaded: object.last_modified,
});

async function listObjects(options: { prefix?: string; delimiter?: string } = {}) {
	const objects: RawObject[] = [];
	let cursor: string | undefined;
	do {
		const args = ["r2", "objects", "list", "--bucket-name", config.bucket, "--per-page", "1000"];
		if (options.prefix) args.push("--prefix", options.prefix);
		if (options.delimiter) args.push("--delimiter", options.delimiter);
		if (cursor) args.push("--cursor", cursor);
		const { stdout, stderr } = await cf(args);
		objects.push(...(JSON.parse(stdout || "[]") as RawObject[]));
		// cf prints pagination state to stderr as `result_info: {...}`.
		const info = stderr.match(/^result_info: (.*)$/m)?.[1];
		const parsed = info ? (JSON.parse(info) as { cursor?: string; is_truncated?: boolean }) : {};
		cursor = parsed.is_truncated ? parsed.cursor : undefined;
	} while (cursor);
	return objects;
}

/** Originals only, newest first. */
export async function listAssets() {
	const objects = await listObjects({ delimiter: "/" });
	return objects.map(toAsset).sort((a, b) => b.uploaded.localeCompare(a.uploaded));
}

export async function getAsset(key: string) {
	const [object] = (await listObjects({ prefix: key, delimiter: "/" })).filter((o) => o.key === key);
	if (!object) return undefined;
	const variants = await listObjects({ prefix: `variants/${key}/` });
	return { ...toAsset(object), variants: variants.map(toAsset) };
}

export async function uploadFile(path: string, name = path, type?: string) {
	const file = Bun.file(path);
	if (!(await file.exists())) throw new CommandError(`No such file: ${path}`);

	const hash = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex").slice(0, 16);
	const key = `${hash}${extname(name).toLowerCase()}`;
	const contentType = (type || Bun.file(name).type).split(";")[0] || "application/octet-stream";

	await cf(["r2", "objects", "put", key, "--bucket-name", config.bucket, "--file", path, "--content-type", contentType, "--quiet"]);
	return { key, url: `${config.baseUrl}/${key}`, contentType };
}

/** Uploads in-memory bytes (from the gallery) by staging them in a temp file for `cf`. */
export async function uploadBlob(blob: Blob, name: string) {
	const directory = await mkdtemp(join(tmpdir(), "bb-"));
	const path = join(directory, `upload${extname(name).toLowerCase()}`);
	try {
		await Bun.write(path, blob);
		return await uploadFile(path, name, blob.type);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

export async function deleteAsset(key: string) {
	await cf(["r2", "objects", "delete", key, "--bucket-name", config.bucket, "--force", "--quiet"]);
	// Only the Worker can purge its own cache; it refuses unless the original is already gone.
	const response = await fetch(`${config.baseUrl}/${key}`, { method: "DELETE" });
	const body = await response.text();
	if (!response.ok) throw new CommandError(`Deleted ${key} from R2, but cleanup failed (${response.status}): ${body}`);
	return JSON.parse(body) as { variants: string[]; purged: boolean };
}

/** Accepts a bare key or any Bucket Brigade URL, with or without query parameters. */
export function toKey(input: string) {
	const key = decodeURIComponent(new URL(input, `${config.baseUrl}/`).pathname.slice(1));
	if (!key || key.includes("/")) throw new CommandError(`Not an asset key or URL: ${input}`);
	return key;
}
