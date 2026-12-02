import { env } from 'cloudflare:workers';
import { json } from '@sveltejs/kit';
import { syncAssets } from '#lib/server/assets.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async () => json(await syncAssets(env));
