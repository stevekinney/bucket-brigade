import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { experimental_readRawConfig } from 'wrangler';

export const GENERATED_CONFIG = 'wrangler.local.json';

const isWorkersDev = (host: string) => host.endsWith('.workers.dev');

function readValues(root: string) {
	const file = join(root, '.env');
	const values: Record<string, string | undefined> = {
		...(existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}),
		...process.env,
	};
	return values;
}

// The web app's base path, from the path part of BUCKET_BRIGADE_APP_URL (e.g. `/dashboard`), or '' for a whole hostname.
export function appBasePath(root: string) {
	const url = readValues(root).BUCKET_BRIGADE_APP_URL;
	return url ? new URL(url).pathname.replace(/\/+$/, '') : '';
}

// Layers a deployment's BUCKET_BRIGADE_* values from `.env` (or the environment) over the committed wrangler.jsonc.
export function resolveWranglerConfig(root: string): string | undefined {
	const values = readValues(root);
	const value = (name: string) => values[`BUCKET_BRIGADE_${name}`] || undefined;
	if (!Object.keys(values).some((name) => name.startsWith('BUCKET_BRIGADE_') && values[name])) return undefined;

	const { rawConfig: config } = experimental_readRawConfig({ config: join(root, 'wrangler.jsonc') });
	const vars: Record<string, string> = { ...(config.vars as Record<string, string>) };
	const domains: string[] = [];

	if (value('WORKER')) config.name = value('WORKER');
	if (value('ACCOUNT_ID')) config.account_id = value('ACCOUNT_ID');
	const bucket = config.r2_buckets?.[0];
	if (bucket && value('BUCKET')) bucket.bucket_name = value('BUCKET')!;
	const database = config.d1_databases?.[0];
	if (database && value('DATABASE')) database.database_name = value('DATABASE');
	if (database && value('DATABASE_ID')) database.database_id = value('DATABASE_ID');

	for (const [name, variable] of [['URL', 'PUBLIC_URL'], ['APP_URL', 'APP_URL']] as const) {
		const url = value(name);
		if (!url) continue;
		vars[variable] = url.replace(/\/$/, '');
		const { host } = new URL(url);
		if (!isWorkersDev(host)) domains.push(host);
	}
	if (value('ACCESS_TEAM_DOMAIN')) vars.ACCESS_TEAM_DOMAIN = value('ACCESS_TEAM_DOMAIN')!;
	if (value('ACCESS_AUD')) vars.ACCESS_AUD = value('ACCESS_AUD')!;

	if (Object.keys(vars).length) config.vars = vars;
	if (domains.length) config.routes = domains.map((pattern) => ({ pattern, custom_domain: true }));

	const path = join(root, GENERATED_CONFIG);
	writeFileSync(path, `${JSON.stringify(config, null, '\t')}\n`);
	return path;
}
