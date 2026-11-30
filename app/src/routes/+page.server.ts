import { env } from 'cloudflare:workers';
import { countAssets, listAssets } from '#lib/server/assets.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const db = env.DB;
	const [page, counts] = await Promise.all([listAssets(db), countAssets(db)]);
	return { page, counts, publicUrl: env.PUBLIC_URL };
};
