import { env } from 'cloudflare:workers';
import { error, json } from '@sveltejs/kit';
import { getAsset, listVariants } from '#lib/server/assets.ts';
import { removeAsset } from '#lib/server/media.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const asset = await getAsset(env.DB, params.key);
	if (!asset) error(404, 'No asset with that key');
	return json({ ...asset, variants: await listVariants(env.BUCKET, params.key) });
};

export const DELETE: RequestHandler = async ({ params }) => {
	if (params.key.includes('/')) error(400, 'Not an asset key');
	const { variants, purged } = await removeAsset(params.key);
	return json({ deleted: params.key, variants, purged });
};
