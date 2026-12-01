import { env } from 'cloudflare:workers';
import { countAssets, listAssets } from '#lib/server/assets.ts';
import { publicUrl } from '#lib/server/settings.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const db = env.DB;
	const [page, counts] = await Promise.all([listAssets(db), countAssets(db)]);
	return { page, counts, publicUrl: publicUrl(url.origin) };
};
