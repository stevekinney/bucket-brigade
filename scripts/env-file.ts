import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const ENV_FILE_VARIABLE = 'BUCKET_BRIGADE_ENV_FILE';
const PREFIX = 'BUCKET_BRIGADE_';

/** The env file a deployment's settings live in: BUCKET_BRIGADE_ENV_FILE, relative to the repo root, or `.env`. */
export function envFilePath(root: string, environment: NodeJS.ProcessEnv = process.env) {
	return resolve(root, environment[ENV_FILE_VARIABLE] || '.env');
}

export function readEnvFile(path: string): Record<string, string> {
	return existsSync(path) ? (parseEnv(readFileSync(path, 'utf8')) as Record<string, string>) : {};
}

/** The environment without BUCKET_BRIGADE_* values, keeping BUCKET_BRIGADE_ENV_FILE. */
export function withoutSettings(environment: NodeJS.ProcessEnv): Record<string, string | undefined> {
	return Object.fromEntries(
		Object.entries(environment).filter(([name]) => !name.startsWith(PREFIX) || name === ENV_FILE_VARIABLE),
	);
}

/**
 * The environment with a deployment's settings applied. Without BUCKET_BRIGADE_ENV_FILE, the environment wins over `.env`.
 * With it, BUCKET_BRIGADE_* values come only from that file, because `bun run` auto-loads `./.env` into the environment.
 */
export function resolveSettings(root: string, environment: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
	const file = readEnvFile(envFilePath(root, environment));
	return environment[ENV_FILE_VARIABLE] ? { ...withoutSettings(environment), ...file } : { ...file, ...environment };
}
