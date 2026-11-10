import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

// Bun only auto-loads .env from the cwd, and `bb` runs from anywhere.
function loadEnv() {
	try {
		const text = readFileSync(join(import.meta.dir, "..", ".env"), "utf8");
		for (const line of text.split("\n")) {
			const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
			if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
		}
	} catch {}
}
loadEnv();

export const BASE_URL = (process.env.BUCKET_BRIGADE_URL ?? "https://bucket-brigade.lost-gradient.workers.dev").replace(/\/$/, "");
export const BUCKET = process.env.BUCKET_BRIGADE_BUCKET ?? "bucket-brigade";
export const ACCOUNT_ID = process.env.BUCKET_BRIGADE_ACCOUNT_ID ?? "1b27a6f6ca155c7e5ba264acbe2e9717";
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
		env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID },
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		const output = stderr.trim() || stdout.trim();
		const hint = /\b(401|403)\b|authenticat/i.test(output)
			? `\n\ncf isn't authorized for account ${ACCOUNT_ID}. Run \`cf auth whoami\` to check which login it's using, sign in with \`cf auth login\`, or set CLOUDFLARE_API_TOKEN to a token with R2 read and write access.`
			: "";
		throw new CommandError(`cf ${args.slice(0, 3).join(" ")} failed:\n${output}${hint}`);
	}
	return { stdout, stderr };
}

const toAsset = (object: RawObject): Asset => ({
	key: object.key,
	url: `${BASE_URL}/${object.key}`,
	size: object.size,
	contentType: object.http_metadata?.contentType ?? "application/octet-stream",
	uploaded: object.last_modified,
});

async function listObjects(options: { prefix?: string; delimiter?: string } = {}) {
	const objects: RawObject[] = [];
	let cursor: string | undefined;
	do {
		const args = ["r2", "objects", "list", "--bucket-name", BUCKET, "--per-page", "1000"];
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

export async function uploadFile(path: string) {
	const file = Bun.file(path);
	if (!(await file.exists())) throw new CommandError(`No such file: ${path}`);

	const hash = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex").slice(0, 16);
	const key = `${hash}${extname(path).toLowerCase()}`;
	const contentType = file.type.split(";")[0] || "application/octet-stream";

	await cf(["r2", "objects", "put", key, "--bucket-name", BUCKET, "--file", path, "--content-type", contentType, "--quiet"]);
	return { key, url: `${BASE_URL}/${key}`, contentType };
}

export async function deleteAsset(key: string) {
	const token = process.env.BUCKET_BRIGADE_DELETE_TOKEN;
	if (!token) throw new CommandError(`BUCKET_BRIGADE_DELETE_TOKEN is not set (looked in ${join(import.meta.dir, "..", ".env")})`);
	const response = await fetch(`${BASE_URL}/${key}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
	const body = await response.text();
	if (!response.ok) throw new CommandError(`Delete failed for ${key} (${response.status}): ${body}`);
	return JSON.parse(body) as { deleted: string[]; purged: boolean };
}

/** Accepts a bare key or any Bucket Brigade URL, with or without query parameters. */
export function toKey(input: string) {
	const key = decodeURIComponent(new URL(input, `${BASE_URL}/`).pathname.slice(1));
	if (!key || key.includes("/")) throw new CommandError(`Not an asset key or URL: ${input}`);
	return key;
}
