import type { Asset, AssetKind, AssetPage } from '../assets.ts';

interface AssetRow {
	key: string;
	content_type: string;
	size: number;
	name: string | null;
	uploaded_at: number;
	view_count: number;
	last_viewed_at: number | null;
}

const toAsset = (row: AssetRow): Asset => ({
	key: row.key,
	contentType: row.content_type,
	size: row.size,
	name: row.name,
	uploadedAt: row.uploaded_at,
	viewCount: row.view_count,
	lastViewedAt: row.last_viewed_at,
});

const PAGE_SIZE = 48;

const INSERT_ASSET = 'INSERT OR IGNORE INTO assets (key, content_type, size, name, uploaded_at) VALUES (?, ?, ?, ?, ?)';

// Cursor is `<uploaded_at>:<key>`, so pages stay stable while new uploads arrive at the top.
export async function listAssets(db: D1Database, options: { cursor?: string | null; kind?: AssetKind | null } = {}): Promise<AssetPage> {
	const where: string[] = [];
	const params: unknown[] = [];
	if (options.kind) {
		where.push('content_type LIKE ?');
		params.push(`${options.kind}/%`);
	}
	if (options.cursor) {
		const separator = options.cursor.indexOf(':');
		where.push('(uploaded_at < ? OR (uploaded_at = ? AND key > ?))');
		const at = Number(options.cursor.slice(0, separator));
		params.push(at, at, options.cursor.slice(separator + 1));
	}
	const sql = `SELECT * FROM assets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY uploaded_at DESC, key ASC LIMIT ?`;
	const { results } = await db.prepare(sql).bind(...params, PAGE_SIZE + 1).all<AssetRow>();
	const rows = results.slice(0, PAGE_SIZE);
	const last = rows.at(-1);
	return {
		assets: rows.map(toAsset),
		cursor: results.length > PAGE_SIZE && last ? `${last.uploaded_at}:${last.key}` : null,
	};
}

export async function countAssets(db: D1Database) {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS total,
				SUM(content_type LIKE 'image/%') AS images,
				SUM(content_type LIKE 'video/%') AS videos,
				COALESCE(SUM(view_count), 0) AS views
			 FROM assets`,
		)
		.first<{ total: number; images: number | null; videos: number | null; views: number }>();
	return { total: row?.total ?? 0, images: row?.images ?? 0, videos: row?.videos ?? 0, views: row?.views ?? 0 };
}

export async function getAsset(db: D1Database, key: string) {
	const row = await db.prepare('SELECT * FROM assets WHERE key = ?').bind(key).first<AssetRow>();
	return row ? toAsset(row) : undefined;
}

export interface View {
	id: number;
	viewedAt: number;
	variant: string | null;
	host: string | null;
	referrer: string | null;
	userAgent: string | null;
	country: string | null;
	region: string | null;
	city: string | null;
	colo: string | null;
	asOrganization: string | null;
}

const DAY = 86_400_000;

export async function getViewStats(db: D1Database, key: string, days = 30) {
	const since = Date.now() - days * DAY;
	const [recent, daily, referrers, countries] = await db.batch([
		db
			.prepare(
				`SELECT id, viewed_at AS viewedAt, variant, host, referrer, user_agent AS userAgent, country, region, city, colo, as_organization AS asOrganization
				 FROM views WHERE key = ? ORDER BY viewed_at DESC LIMIT 100`,
			)
			.bind(key),
		db
			.prepare(
				`SELECT strftime('%Y-%m-%d', viewed_at / 1000, 'unixepoch') AS day, COUNT(*) AS views
				 FROM views WHERE key = ? AND viewed_at >= ? GROUP BY day ORDER BY day`,
			)
			.bind(key, since),
		db
			.prepare(
				`SELECT COALESCE(referrer, '') AS label, COUNT(*) AS views FROM views WHERE key = ?
				 GROUP BY label ORDER BY views DESC LIMIT 10`,
			)
			.bind(key),
		db
			.prepare(
				`SELECT COALESCE(country, '') AS label, COUNT(*) AS views FROM views WHERE key = ?
				 GROUP BY label ORDER BY views DESC LIMIT 10`,
			)
			.bind(key),
	]);

	const counts = new Map((daily.results as { day: string; views: number }[]).map((row) => [row.day, row.views]));
	const series = Array.from({ length: days }, (_, index) => {
		const day = new Date(Date.now() - (days - 1 - index) * DAY).toISOString().slice(0, 10);
		return { day: day.slice(5), views: counts.get(day) ?? 0 };
	});

	return {
		recent: recent.results as View[],
		daily: series,
		referrers: referrers.results as { label: string; views: number }[],
		countries: countries.results as { label: string; views: number }[],
	};
}

async function sha256Key(bytes: ArrayBuffer, name: string) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	const hash = Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
	const extension = name.match(/\.[A-Za-z0-9]+$/)?.[0].toLowerCase() ?? '';
	return `${hash}${extension}`;
}

// Same key scheme as `bb upload`: the first 16 hex characters of the SHA-256, plus the extension.
export async function uploadAsset(env: Env, file: File) {
	const bytes = await file.arrayBuffer();
	const key = await sha256Key(bytes, file.name);
	const contentType = file.type.split(';')[0] || 'application/octet-stream';
	if (!(await env.BUCKET.head(key))) await env.BUCKET.put(key, bytes, { httpMetadata: { contentType } });
	await env.DB.prepare(INSERT_ASSET)
		.bind(key, contentType, bytes.byteLength, file.name, Date.now())
		.run();
	return (await getAsset(env.DB, key))!;
}

export async function listVariants(bucket: R2Bucket, key: string) {
	const variants: { key: string; size: number }[] = [];
	let cursor: string | undefined;
	do {
		const page = await bucket.list({ prefix: `variants/${key}/`, cursor });
		variants.push(...page.objects.map(({ key, size }) => ({ key, size })));
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return variants;
}

/** Adds a row for every original in R2 that lacks one, and reports rows whose original is gone. */
export async function syncAssets(env: Env) {
	const objects: R2Object[] = [];
	let cursor: string | undefined;
	do {
		const page = await env.BUCKET.list({ delimiter: '/', cursor, include: ['httpMetadata'] });
		objects.push(...page.objects);
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);

	const { results } = await env.DB.prepare('SELECT key FROM assets').all<{ key: string }>();
	const known = new Set(results.map((row) => row.key));
	const missing = objects.filter((object) => !known.has(object.key));
	if (missing.length) {
		await env.DB.batch(
			missing.map((object) =>
				env.DB.prepare(INSERT_ASSET).bind(
					object.key,
					object.httpMetadata?.contentType ?? 'application/octet-stream',
					object.size,
					null,
					object.uploaded.getTime(),
				),
			),
		);
	}
	const inBucket = new Set(objects.map((object) => object.key));
	return { added: missing.map((object) => object.key), orphaned: [...known].filter((key) => !inBucket.has(key)) };
}
