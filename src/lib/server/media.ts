import { cache, env, waitUntil } from "cloudflare:workers";
import { FITS, FORMATS, type Format, snap, TRANSFORMABLE } from "../shared.ts";
import { settings } from "./settings.ts";

// Revalidated on every view so each one reaches the Worker and is counted; a matching ETag costs only a 304.
const REVALIDATE = "public, no-cache";

interface Variant {
	width?: number;
	height?: number;
	fit?: string;
	quality: number;
	format: Format;
}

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

// Unauthenticated on purpose: it only cleans up after an original that `cf` (and its login) already deleted.
export async function cleanUpAsset(key: string) {
	if (await env.BUCKET.head(key)) {
		return new Response("Delete the original from R2 first", { status: 409 });
	}

	const variants: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await env.BUCKET.list({ prefix: `variants/${key}/`, cursor });
		variants.push(...page.objects.map((object) => object.key));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	for (let i = 0; i < variants.length; i += 1000) await env.BUCKET.delete(variants.slice(i, i + 1000));

	await env.DB.batch([
		env.DB.prepare("DELETE FROM views WHERE key = ?").bind(key),
		env.DB.prepare("DELETE FROM assets WHERE key = ?").bind(key),
	]);

	// Workers Cache is off, so there is usually nothing to purge; this clears anything cached before it was.
	// Workers Cache is off, so there is usually nothing to purge; this clears anything cached before it was.
	const purge = typeof cache?.purge === "function" ? await cache.purge({ tags: [cacheTag(key)], pathPrefixes: [`/${key}`] }) : undefined;
	const purged = purge?.success ?? true;

	return Response.json({ variants, purged, errors: purge?.errors ?? [] }, { status: purged ? 200 : 502 });
}

// A video plays as many Range requests; only the one that starts at byte 0 is a new view.
function isNewView(request: Request) {
	if (request.method !== "GET") return false;
	const range = request.headers.get("Range");
	if (range && !/^bytes=0-/.test(range)) return false;
	const referrer = request.headers.get("Referer");
	if (!referrer) return true;
	const { APP_URL } = settings();
	if (APP_URL && referrer.startsWith(APP_URL)) return false;
	// A local dev server loading thumbnails is the app, not a viewer.
	return !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(referrer);
}

function recordView(key: string, variant: string | null, request: Request, response: Response) {
	if (response.status >= 400 || !isNewView(request)) return;
	const cf = (request.cf ?? {}) as IncomingRequestCfProperties;
	const now = Date.now();
	waitUntil(
		env.DB.batch([
			env.DB.prepare(
				`INSERT INTO views (key, viewed_at, variant, host, referrer, user_agent, country, region, city, timezone, latitude, longitude, colo, asn, as_organization)
				 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15 WHERE EXISTS (SELECT 1 FROM assets WHERE key = ?1)`,
			).bind(
				key,
				now,
				variant,
				new URL(request.url).host,
				request.headers.get("Referer"),
				request.headers.get("User-Agent"),
				cf.country ?? null,
				cf.region ?? null,
				cf.city ?? null,
				cf.timezone ?? null,
				cf.latitude ?? null,
				cf.longitude ?? null,
				cf.colo ?? null,
				cf.asn ?? null,
				cf.asOrganization ?? null,
			),
			env.DB.prepare("UPDATE assets SET view_count = view_count + 1, last_viewed_at = ?2 WHERE key = ?1").bind(key, now),
		]),
	);
}

function respond(key: string, object: R2Object | R2ObjectBody, request: Request): Response {
	const headers = new Headers();
	object.writeHttpMetadata(headers);
	headers.set("Cache-Control", REVALIDATE);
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

async function serveVariant(key: string, variant: Variant, request: Request) {
	const derived = variantKey(key, variant);
	const response = await renderVariant(key, derived, variant, request);
	recordView(key, derived.split("/").pop() ?? null, request, response);
	return response;
}

async function renderVariant(key: string, derived: string, variant: Variant, request: Request) {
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

	waitUntil(env.BUCKET.put(derived, bytes, { httpMetadata: { contentType: outputType } }));

	return new Response(request.method === "HEAD" ? null : bytes, {
		headers: {
			"Content-Type": outputType,
			"Content-Length": String(bytes.byteLength),
			"Cache-Control": REVALIDATE,
			"Access-Control-Allow-Origin": "*",
			"Cache-Tag": cacheTag(key),
		},
	});
}

// Serves `/<key>` on every hostname except the web app's.
export async function serveMedia(request: Request) {
	if (!["GET", "HEAD", "DELETE"].includes(request.method)) {
		return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, DELETE" } });
	}

	const url = new URL(request.url);
	const key = decodeURIComponent(url.pathname.slice(1));
	if (!key || key.includes("/")) return new Response("Not found", { status: 404 });

	if (request.method === "DELETE") return cleanUpAsset(key);

	const variant = parseVariant(url.searchParams);
	if (variant) return serveVariant(key, variant, request);

	const object = await env.BUCKET.get(key, { onlyIf: request.headers, range: request.headers });
	if (!object) return new Response("Not found", { status: 404 });
	const response = respond(key, object, request);
	recordView(key, null, request, response);
	return response;
}
