import { env } from "cloudflare:workers";

const IMMUTABLE = "public, max-age=31536000, immutable";
const TRANSFORMABLE = new Set(["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"]);
// Requested sizes snap up to this ladder so arbitrary URLs can't mint unbounded variants.
const SIZES = [64, 128, 256, 320, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, 3840];
const FITS = new Set(["scale-down", "contain", "cover", "crop", "pad"]);
const FORMATS = { webp: "image/webp", avif: "image/avif", jpeg: "image/jpeg", png: "image/png" } as const;

type Format = keyof typeof FORMATS;

interface Variant {
	width?: number;
	height?: number;
	fit?: string;
	quality: number;
	format: Format;
}

const snap = (value: string | null) => {
	const n = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	return SIZES.find((size) => size >= n) ?? SIZES.at(-1);
};

function parseVariant(params: URLSearchParams): Variant | undefined {
	const width = snap(params.get("w") ?? params.get("width"));
	const height = snap(params.get("h") ?? params.get("height"));
	const requestedFormat = params.get("format") ?? params.get("f");
	if (!width && !height && !requestedFormat) return undefined;

	const fit = params.get("fit") ?? undefined;
	const quality = Math.round(Number(params.get("q") ?? params.get("quality") ?? 85) / 5) * 5;
	const format: Format = requestedFormat && requestedFormat in FORMATS ? (requestedFormat as Format) : "webp";

	return {
		width,
		height,
		fit: fit && FITS.has(fit) ? fit : undefined,
		quality: Math.min(100, Math.max(10, quality || 85)),
		format,
	};
}

const variantKey = (key: string, v: Variant) => {
	const parts = [v.width && `w${v.width}`, v.height && `h${v.height}`, v.fit, `q${v.quality}`].filter(Boolean);
	return `variants/${key}/${parts.join("-")}.${v.format}`;
};

// Every response for an asset, original or variant, carries the same tag so one purge clears them all.
const cacheTag = (key: string) => `asset-${key}`;

function timingSafeEqual(a: string, b: string) {
	const encoder = new TextEncoder();
	const left = encoder.encode(a);
	const right = encoder.encode(b);
	return left.byteLength === right.byteLength && crypto.subtle.timingSafeEqual(left, right);
}

async function deleteAsset(key: string, request: Request, ctx: ExecutionContext) {
	const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
	if (!env.DELETE_TOKEN || !timingSafeEqual(token, env.DELETE_TOKEN)) {
		return new Response("Unauthorized", { status: 401 });
	}

	const keys = [key];
	let cursor: string | undefined;
	do {
		const page = await env.BUCKET.list({ prefix: `variants/${key}/`, cursor });
		keys.push(...page.objects.map((object) => object.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	await env.BUCKET.delete(keys);

	// Path prefix also catches entries cached before responses carried a Cache-Tag.
	const purge = (await ctx.cache?.purge({ tags: [cacheTag(key)], pathPrefixes: [`/${key}`] })) ?? {
		success: false,
		errors: [{ code: 0, message: "Workers Cache is unavailable" }],
	};

	return Response.json({ deleted: keys, purged: purge.success, errors: purge.errors }, { status: purge.success ? 200 : 502 });
}

function respond(key: string, object: R2Object | R2ObjectBody, request: Request): Response {
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	headers.set("Cache-Control", IMMUTABLE);
	headers.set("ETag", object.httpEtag);
	headers.set("Accept-Ranges", "bytes");
	headers.set("Access-Control-Allow-Origin", "*");
	headers.set("Cache-Tag", cacheTag(key));

	if (!("body" in object)) return new Response(null, { status: 304, headers });

	const range = object.range as { offset?: number; length?: number; suffix?: number } | undefined;
	if (range && request.headers.has("Range")) {
		const start = range.suffix !== undefined ? Math.max(0, object.size - range.suffix) : (range.offset ?? 0);
		const length = Math.min(range.suffix ?? range.length ?? object.size - start, object.size - start);
		headers.set("Content-Range", `bytes ${start}-${start + length - 1}/${object.size}`);
		headers.set("Content-Length", String(length));
		return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
	}

	headers.set("Content-Length", String(object.size));
	return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

async function serveVariant(key: string, variant: Variant, request: Request, ctx: ExecutionContext) {
	const derived = variantKey(key, variant);
	const cached = await env.BUCKET.get(derived, { onlyIf: request.headers });
	if (cached) return respond(key, cached, request);

	const original = await env.BUCKET.get(key);
	if (!original) return new Response("Not found", { status: 404 });
	const contentType = original.httpMetadata?.contentType ?? "";
	if (!TRANSFORMABLE.has(contentType)) return respond(key, original, request);

	const result = await env.IMAGES.input(original.body)
		.transform({ width: variant.width, height: variant.height, fit: variant.fit as ImageTransform["fit"] })
		.output({ format: FORMATS[variant.format], quality: variant.quality });
	const bytes = await result.response().arrayBuffer();
	const outputType = result.contentType();

	ctx.waitUntil(env.BUCKET.put(derived, bytes, { httpMetadata: { contentType: outputType } }));

	return new Response(request.method === "HEAD" ? null : bytes, {
		headers: {
			"Content-Type": outputType,
			"Content-Length": String(bytes.byteLength),
			"Cache-Control": IMMUTABLE,
			"Access-Control-Allow-Origin": "*",
			"Cache-Tag": cacheTag(key),
		},
	});
}

export default {
	async fetch(request, _env, ctx) {
		if (!["GET", "HEAD", "DELETE"].includes(request.method)) {
			return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, DELETE" } });
		}

		const url = new URL(request.url);
		const key = decodeURIComponent(url.pathname.slice(1));
		if (!key || key.includes("/")) return new Response("Not found", { status: 404 });

		if (request.method === "DELETE") return deleteAsset(key, request, ctx);

		const variant = parseVariant(url.searchParams);
		if (variant) return serveVariant(key, variant, request, ctx);

		const object = await env.BUCKET.get(key, { onlyIf: request.headers, range: request.headers });
		if (!object) return new Response("Not found", { status: 404 });
		return respond(key, object, request);
	},
} satisfies ExportedHandler;
