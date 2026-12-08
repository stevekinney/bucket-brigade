import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { experimental_readRawConfig } from 'wrangler';
import { ENV_FILE_VARIABLE, envFilePath, resolveSettings } from './env-file.ts';

export const GENERATED_CONFIG = 'wrangler.local.json';

const isWorkersDev = (host: string) => host.endsWith('.workers.dev');

// The web app's base path, from the path part of BUCKET_BRIGADE_APP_URL (e.g. `/dashboard`), or '' for a whole hostname.
export function appBasePath(root: string) {
	const url = resolveSettings(root).BUCKET_BRIGADE_APP_URL;
	return url ? new URL(url).pathname.replace(/\/+$/, '') : '';
}

// Why this env file can't be built or deployed from this checkout, if it can't.
function deploymentProblem(root: string) {
	// A missing named file would otherwise fall back to wrangler.jsonc and its default names.
	if (process.env[ENV_FILE_VARIABLE] && !existsSync(envFilePath(root))) return `${ENV_FILE_VARIABLE} names ${envFilePath(root)}, which doesn't exist.`;
	if (process.env.WORKERS_CI) return undefined;
	const values = resolveSettings(root);
	const mode = values.BUCKET_BRIGADE_MODE;
	if (mode === 'finish' || mode === 'connect') {
		return `${envFilePath(root)} is for a deployment that's deployed elsewhere (BUCKET_BRIGADE_MODE=${mode}), so it can't build, migrate or deploy from this checkout.`;
	}
	const missing = ['WORKER', 'BUCKET', 'DATABASE'].map((name) => `BUCKET_BRIGADE_${name}`).filter((name) => !values[name]);
	// Otherwise a named file would fall back to wrangler.jsonc's names, which may be another deployment's.
	if (process.env[ENV_FILE_VARIABLE] && missing.length) {
		return `${envFilePath(root)} doesn't set ${missing.join(', ')}, so it would build for wrangler.jsonc's names. Run \`npm run setup\` with ${ENV_FILE_VARIABLE} set, or add them.`;
	}
}

// Runs at build time, not config time, because `svelte-kit sync` (and so `npm run check`) loads the Vite config as a build.
export function assertDeployable(root: string) {
	const problem = deploymentProblem(root);
	if (problem) throw new Error(problem);
}

// Layers a deployment's BUCKET_BRIGADE_* values from the env file (or the environment) over the committed wrangler.jsonc.
export function resolveWranglerConfig(root: string): string | undefined {
	const named = Boolean(process.env[ENV_FILE_VARIABLE]);
	// Leaves the last good wrangler.local.json alone; assertDeployable stops the build.
	if (deploymentProblem(root)) return undefined;
	const values = resolveSettings(root);
	const value = (name: string) => values[`BUCKET_BRIGADE_${name}`] || undefined;
	if (!named && !Object.keys(values).some((name) => name.startsWith('BUCKET_BRIGADE_') && values[name])) {
		return undefined;
	}
	// Workers Builds sets WORKERS_CI; there the Worker's variables and domains stay as set in the dashboard.
	const ci = Boolean(process.env.WORKERS_CI);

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

	if (!ci) {
		for (const [name, variable] of [['URL', 'PUBLIC_URL'], ['APP_URL', 'APP_URL']] as const) {
			const url = value(name);
			if (!url) continue;
			vars[variable] = url.replace(/\/$/, '');
			const { host } = new URL(url);
			if (!isWorkersDev(host)) domains.push(host);
		}
		if (value('ACCESS_TEAM_DOMAIN')) vars.ACCESS_TEAM_DOMAIN = value('ACCESS_TEAM_DOMAIN')!;
		if (value('ACCESS_AUD')) vars.ACCESS_AUD = value('ACCESS_AUD')!;
	}

	if (Object.keys(vars).length) config.vars = vars;
	if (domains.length) config.routes = domains.map((pattern) => ({ pattern, custom_domain: true }));

	const path = join(root, GENERATED_CONFIG);
	writeFileSync(path, `${JSON.stringify(config, null, '\t')}\n`);
	return path;
}
