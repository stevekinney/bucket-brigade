import { env } from 'cloudflare:workers';
import { error, json } from '@sveltejs/kit';
import { deleteAsset } from '#lib/server/assets.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async ({ params }) => {
	if (params.key.includes('/')) error(400, 'Not an asset key');
	await deleteAsset(env, params.key);
	return json({ deleted: params.key });
};
