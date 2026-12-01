import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { getAsset, getViewStats } from '#lib/server/assets.ts';
import { publicUrl } from '#lib/server/settings.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url }) => {
	const db = env.DB;
	const asset = await getAsset(db, params.key);
	if (!asset) error(404, 'No asset with that key');
	return { asset, stats: await getViewStats(db, params.key), publicUrl: publicUrl(url.origin) };
};
