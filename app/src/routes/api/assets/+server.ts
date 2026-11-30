import { env } from 'cloudflare:workers';
import { error, json } from '@sveltejs/kit';
import { listAssets, uploadAsset } from '#lib/server/assets.ts';
import type { AssetKind } from '#lib/assets.ts';
import type { RequestHandler } from './$types';

const kinds = new Set<AssetKind>(['image', 'video']);

export const GET: RequestHandler = async ({ url }) => {
	const kind = url.searchParams.get('kind') as AssetKind | null;
	return json(
		await listAssets(env.DB, {
			cursor: url.searchParams.get('cursor'),
			kind: kind && kinds.has(kind) ? kind : null,
		}),
	);
};

export const POST: RequestHandler = async ({ request }) => {
	const files = (await request.formData()).getAll('file').filter((value): value is File => value instanceof File);
	if (files.length === 0) error(400, 'No files in the upload');
	const assets = [];
	for (const file of files) assets.push(await uploadAsset(env, file));
	return json({ assets });
};
