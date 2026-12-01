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
const imageOrigin = toOrigin(ask('Hostname for image links, on a zone in this account (blank for workers.dev)', get('URL') && new URL(get('URL')!).host));
const appOrigin = toOrigin(ask('Hostname for the web app, on a zone in this account (blank to skip the app)', get('APP_URL') && new URL(get('APP_URL')!).host));
if (imageOrigin) set('URL', imageOrigin);
if (appOrigin) set('APP_URL', appOrigin);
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

if (appOrigin) {
	const host = new URL(appOrigin).host;
	const organization = run(cf('zero-trust', 'organization', 'get'), { allowFailure: true });
	if (!organization.ok) {
		console.error(
			'\n`cf` could not read your Zero Trust organization. Sign in with `bunx cf auth login`, and turn on Zero Trust in the Cloudflare dashboard if you never have (the free plan is enough). Then run `bun run setup` again.',
		);
		process.exit(1);
	}
	set('ACCESS_TEAM_DOMAIN', parseJson<{ auth_domain: string }>(organization.stdout).auth_domain);

	const applications = parseJson<{ domain: string; aud: string }[]>(run(cf('zero-trust', 'access', 'applications', 'list')).stdout);
	let application = applications.find((candidate) => candidate.domain === host);
	if (!application) {
		const email = ask('Email address allowed to sign in to the web app');
		if (!email) throw new Error('The web app needs at least one email address to allow');
		console.log(`Creating an Access application for ${host}`);
		const body = {
			name: get('WORKER'),
			domain: host,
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

if (!imageOrigin) {
	const workersDev = deploy.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
	if (workersDev) {
		set('URL', workersDev);
		save();
		console.log(`\nRedeploying so the app links to ${workersDev}`);
		run(['bun', 'run', 'build']);
		run(wrangler('deploy'));
	}
}

console.log(`\nImages: ${get('URL') ?? 'see the workers.dev URL above'}`);
if (appOrigin) console.log(`Web app: ${appOrigin}`);
console.log('\nSettings are saved in .env. Run `bun link` to put the `bb` CLI on your PATH, and `bunx cf auth login` if `bb` asks you to sign in.');
