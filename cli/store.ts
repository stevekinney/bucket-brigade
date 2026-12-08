import { readFile, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { envFilePath, resolveSettings } from "../scripts/env-file.ts";

const ROOT = join(import.meta.dirname, "..");
const ENV_FILE = envFilePath(ROOT);

// Neither runtime auto-loads the env file when `bb` runs from another directory.
const settings = resolveSettings(ROOT);
for (const name of Object.keys(process.env)) if (!(name in settings)) delete process.env[name];
Object.assign(process.env, settings);

export class CommandError extends Error {}

function required(name: string) {
	const value = process.env[name];
	if (!value) {
		throw new CommandError(`${name} is not set. Run \`npm run setup\` to write ${ENV_FILE}, or export it in your shell.`);
	}
	return value;
}

// Read lazily so `bb --help` works before anything is configured.
export const config = {
	get baseUrl() {
		return required("BUCKET_BRIGADE_URL").replace(/\/$/, "");
	},
	get appUrl() {
		return required("BUCKET_BRIGADE_APP_URL").replace(/\/$/, "");
	},
};

export interface Asset {
	key: string;
	url: string;
	size: number;
	contentType: string;
	uploaded: string;
	name?: string | null;
	views?: number;
}

interface AppAsset {
	key: string;
	contentType: string;
	size: number;
	name: string | null;
	uploadedAt: number;
	viewCount: number;
}

const toAsset = (asset: AppAsset): Asset => ({
	key: asset.key,
	url: `${config.baseUrl}/${asset.key}`,
	size: asset.size,
	contentType: asset.contentType,
	uploaded: new Date(asset.uploadedAt).toISOString(),
	name: asset.name,
	views: asset.viewCount,
});

async function api<T>(path: string, init: RequestInit = {}, options: { allow404?: boolean } = {}): Promise<T | undefined> {
	const headers = new Headers(init.headers);
	// SvelteKit rejects form posts and bodyless deletes whose Origin isn't its own.
	headers.set("Origin", new URL(config.appUrl).origin);
	const id = process.env.BUCKET_BRIGADE_ACCESS_CLIENT_ID;
	const secret = process.env.BUCKET_BRIGADE_ACCESS_CLIENT_SECRET;
	if (id && secret) {
		headers.set("CF-Access-Client-Id", id);
		headers.set("CF-Access-Client-Secret", secret);
	}

	const response = await fetch(`${config.appUrl}${path}`, { ...init, headers, redirect: "manual" });
	if (options.allow404 && response.status === 404) return undefined;
	if (response.ok) return (await response.json()) as T;

	// Access answers a missing or rejected service token with a redirect to its login page.
	if ([301, 302, 401, 403].includes(response.status)) {
		throw new CommandError(
			`The web app refused the request (${response.status}). Set BUCKET_BRIGADE_ACCESS_CLIENT_ID and BUCKET_BRIGADE_ACCESS_CLIENT_SECRET to a service token that the app's Access policy allows; \`npm run setup\` creates one, or saves one you were given.`,
		);
	}
	throw new CommandError(`${init.method ?? "GET"} ${path} failed (${response.status}): ${(await response.text()).slice(0, 500)}`);
}

/** Newest first. */
export async function listAssets(options: { type?: string; limit?: number } = {}) {
	const assets: Asset[] = [];
	let cursor: string | null = null;
	do {
		const params = new URLSearchParams();
		if (options.type) params.set("kind", options.type);
		if (cursor) params.set("cursor", cursor);
		const page = (await api<{ assets: AppAsset[]; cursor: string | null }>(`/api/assets?${params}`))!;
		assets.push(...page.assets.map(toAsset));
		cursor = page.cursor;
	} while (cursor && (!options.limit || assets.length < options.limit));
	return options.limit ? assets.slice(0, Math.max(1, Math.floor(options.limit))) : assets;
}

export async function getAsset(key: string) {
	const asset = await api<AppAsset & { variants: { key: string; size: number }[] }>(`/api/assets/${encodeURIComponent(key)}`, {}, { allow404: true });
	if (!asset) return undefined;
	return { ...toAsset(asset), variants: asset.variants.map((variant) => ({ ...variant, url: `${config.baseUrl}/${variant.key}` })) };
}

export async function syncAssets() {
	return (await api<{ added: string[]; orphaned: string[] }>("/api/sync", { method: "POST" }))!;
}

const CONTENT_TYPES: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".svg": "image/svg+xml",
	".mp4": "video/mp4",
	".mov": "video/quicktime",
	".webm": "video/webm",
	".m4v": "video/x-m4v",
	".pdf": "application/pdf",
	".txt": "text/plain",
	".json": "application/json",
};

export async function uploadFile(path: string, name = basename(path), type?: string) {
	if (!(await stat(path).catch(() => undefined))?.isFile()) throw new CommandError(`No such file: ${path}`);
	const contentType = type || CONTENT_TYPES[extname(name).toLowerCase()] || "application/octet-stream";
	const body = new FormData();
	body.append("file", new Blob([await readFile(path)], { type: contentType }), name);
	const { assets } = (await api<{ assets: AppAsset[] }>("/api/assets", { method: "POST", body }))!;
	const asset = toAsset(assets[0]);
	return { key: asset.key, url: asset.url, contentType: asset.contentType };
}

export async function deleteAsset(key: string) {
	return (await api<{ variants: string[]; purged: boolean }>(`/api/assets/${encodeURIComponent(key)}`, { method: "DELETE" }))!;
}

/** Accepts a bare key or any Bucket Brigade URL, with or without query parameters. */
export function toKey(input: string) {
	const key = decodeURIComponent(new URL(input, `${config.baseUrl}/`).pathname.slice(1));
	if (!key || key.includes("/")) throw new CommandError(`Not an asset key or URL: ${input}`);
	return key;
}
