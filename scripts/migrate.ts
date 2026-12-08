// Applies D1 migrations to the database the build deploys to; `wrangler d1` ignores the deploy config redirect.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { assertDeployable, resolveWranglerConfig } from './wrangler-config.ts';

const root = join(import.meta.dirname, '..');
let config: string;
try {
	// Stops `npm run deploy` too, since it migrates before deploying.
	assertDeployable(root);
	config = resolveWranglerConfig(root) ?? join(root, 'wrangler.jsonc');
} catch (error) {
	console.error((error as Error).message);
	process.exit(1);
}
const result = spawnSync(process.execPath, [join(root, 'node_modules/wrangler/bin/wrangler.js'), 'd1', 'migrations', 'apply', 'DB', '--remote', '--config', config], { stdio: 'inherit', cwd: root });
process.exit(result.status ?? 1);
