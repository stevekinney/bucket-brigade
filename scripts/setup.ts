/// <reference types="bun" />
// Creates the bucket, database and Access application for a new deployment, writes `.env`, and deploys.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const ENV_FILE = '.env';
const saved: Record<string, string | undefined> = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')) : {};
const get = (name: string) => saved[`BUCKET_BRIGADE_${name}`] || undefined;
const set = (name: string, value: string) => (saved[`BUCKET_BRIGADE_${name}`] = value);

function save() {
	const lines = Object.entries(saved)
		.filter(([, value]) => value)
		.map(([name, value]) => `${name}=${value}`);
	writeFileSync(ENV_FILE, `${lines.join('\n')}\n`);
}

function run(command: string[], options: { interactive?: boolean; allowFailure?: boolean } = {}) {
	const proc = Bun.spawnSync(command, {
		stdio: options.interactive ? ['inherit', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, ...(get('ACCOUNT_ID') ? { CLOUDFLARE_ACCOUNT_ID: get('ACCOUNT_ID') } : {}) },
	});
	const output = `${proc.stdout?.toString() ?? ''}${proc.stderr?.toString() ?? ''}`;
	if (!proc.success && !options.allowFailure) {
		console.error(output.trim());
		throw new Error(`\`${command.slice(0, 4).join(' ')}\` failed`);
	}
	return { ok: proc.success, stdout: proc.stdout?.toString() ?? '', output };
}

const wrangler = (...args: string[]) => ['bunx', 'wrangler', ...args];
const cf = (...args: string[]) => ['bunx', 'cf', ...args];

function ask(question: string, fallback?: string) {
	const answer = prompt(fallback ? `${question} [${fallback}]` : question)?.trim();
	return answer || fallback || '';
}

const APP_PATH = '/dashboard';
const isWorkersDev = (url: string) => new URL(url).host.endsWith('.workers.dev');
const toOrigin = (input: string) => (input ? new URL(/^https?:\/\//.test(input) ? input : `https://${input}`).origin : '');
// `cf` prints a `result_info:` line before the JSON in list output.
const parseJson = <T>(text: string): T => JSON.parse(text.slice(text.search(/[[{]/)));

console.log('Bucket Brigade setup. Press Enter to accept the value in brackets.\n');

let whoami = run(wrangler('whoami', '--json'), { allowFailure: true });
if (!whoami.ok) {
	run(wrangler('login'), { interactive: true });
	whoami = run(wrangler('whoami', '--json'));
}
const accounts = parseJson<{ accounts: { id: string; name: string }[] }>(whoami.stdout).accounts;
if (!get('ACCOUNT_ID')) {
	if (accounts.length === 1) set('ACCOUNT_ID', accounts[0].id);
	else {
		accounts.forEach((account, index) => console.log(`  ${index + 1}. ${account.name}`));
		set('ACCOUNT_ID', accounts[Number(ask('Which account?', '1')) - 1].id);
	}
}

set('WORKER', ask('Worker name', get('WORKER') ?? 'bucket-brigade'));
set('BUCKET', ask('R2 bucket name', get('BUCKET') ?? get('WORKER')));
set('DATABASE', ask('D1 database name', get('DATABASE') ?? get('WORKER')));
const hostOf = (url?: string) => (url && !isWorkersDev(url) ? new URL(url).host : undefined);
const imageOrigin = toOrigin(ask('Hostname for image links, on a zone in this account (blank for workers.dev)', hostOf(get('URL'))));
const appAnswer = ask(
	`Hostname for the web app, on a zone in this account (blank for workers.dev${APP_PATH}, "none" to skip the app)`,
	hostOf(get('APP_URL'))
);
const wantsApp = appAnswer.toLowerCase() !== 'none';
const appOrigin = wantsApp ? toOrigin(appAnswer) : '';
if (imageOrigin) set('URL', imageOrigin);
if (appOrigin) set('APP_URL', appOrigin);
if (!wantsApp) delete saved.BUCKET_BRIGADE_APP_URL;
save();

if (!run(wrangler('r2', 'bucket', 'info', get('BUCKET')!, '--json'), { allowFailure: true }).ok) {
	console.log(`Creating R2 bucket ${get('BUCKET')}`);
	run(wrangler('r2', 'bucket', 'create', get('BUCKET')!));
}
let database = run(wrangler('d1', 'info', get('DATABASE')!, '--json'), { allowFailure: true });
if (!database.ok) {
	console.log(`Creating D1 database ${get('DATABASE')}`);
	run(wrangler('d1', 'create', get('DATABASE')!));
	database = run(wrangler('d1', 'info', get('DATABASE')!, '--json'));
}
set('DATABASE_ID', parseJson<{ uuid: string }>(database.stdout).uuid);
save();

function setUpAccess(appUrl: string) {
	const { host, pathname } = new URL(appUrl);
	const domain = `${host}${pathname.replace(/\/$/, '')}`;
	const organization = run(cf('zero-trust', 'organization', 'get'), { allowFailure: true });
	if (!organization.ok) {
		console.error(
			'\n`cf` could not read your Zero Trust organization. Sign in with `bunx cf auth login`, and turn on Zero Trust in the Cloudflare dashboard if you never have (the free plan is enough). Then run `bun run setup` again.',
		);
		process.exit(1);
	}
	set('ACCESS_TEAM_DOMAIN', parseJson<{ auth_domain: string }>(organization.stdout).auth_domain);

	const applications = parseJson<{ domain: string; aud: string }[]>(run(cf('zero-trust', 'access', 'applications', 'list')).stdout);
	let application = applications.find((candidate) => candidate.domain === domain);
	if (!application) {
		const email = ask('Email address allowed to sign in to the web app');
		if (!email) throw new Error('The web app needs at least one email address to allow');
		console.log(`Creating an Access application for ${domain}`);
		const body = {
			name: get('WORKER'),
			domain,
			type: 'self_hosted',
			session_duration: '720h',
			policies: [{ name: `Allow ${email}`, decision: 'allow', include: [{ email: { email } }] }],
		};
		application = parseJson(run(cf('zero-trust', 'access', 'applications', 'create', '--body', JSON.stringify(body))).stdout);
	}
	set('ACCESS_AUD', application!.aud);
	save();
}

console.log('\nBuilding and deploying');
run(['bun', 'run', 'build'], { interactive: true });
run(['bun', 'run', 'migrate'], { interactive: true });
const deploy = run(wrangler('deploy'));
console.log(deploy.output.trim());

const workersDev = deploy.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
if ((!imageOrigin || (wantsApp && !appOrigin)) && !workersDev) throw new Error('Could not find the workers.dev URL in the deploy output');
if (!imageOrigin) set('URL', workersDev!);
if (wantsApp && !appOrigin) set('APP_URL', `${workersDev}${APP_PATH}`);
if (wantsApp) setUpAccess(get('APP_URL')!);
save();

// The first deploy has neither the workers.dev URL nor the Access values, so deploy again with them.
if (wantsApp || !imageOrigin) {
	console.log('\nRedeploying with the final settings');
	run(['bun', 'run', 'build']);
	run(wrangler('deploy'));
}

console.log(`\nImages: ${get('URL')}`);
if (wantsApp) console.log(`Web app: ${get('APP_URL')}`);
console.log('\nSettings are saved in .env. Run `bun link` to put the `bb` CLI on your PATH, and `bunx cf auth login` if `bb` asks you to sign in.');
