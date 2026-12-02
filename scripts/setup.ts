/// <reference types="bun" />
// Deploys a new Bucket Brigade, finishes one deployed some other way, or connects `bb` to someone else's.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';
import { experimental_readRawConfig } from 'wrangler';
import { ENV_FILE_VARIABLE, envFilePath, readEnvFile, withoutSettings } from './env-file.ts';

const ROOT = join(import.meta.dirname, '..');
const ENV_FILE = envFilePath(ROOT);
const ENV_FILE_NAME = relative(ROOT, ENV_FILE);
const APP_PATH = '/dashboard';
const MODES = ['new', 'finish', 'connect'] as const;
type Mode = (typeof MODES)[number];

const HELP = `bun run setup [-- options]

Modes
  new       Create the bucket, database and Access application, then deploy (the default)
  finish    Set up Access and the Worker variables for a Worker that's already deployed
  connect   Point bb at a deployment someone else runs, with a service token they gave you

Options
  --mode <new|finish|connect>
  --account-id <id>     Cloudflare account, when Wrangler can use several
  --worker <name>       Worker name (new, finish)
  --bucket <name>       R2 bucket name (new)
  --database <name>     D1 database name (new)
  --image-host <host>   Hostname for image links; blank or "workers.dev" for workers.dev (new), or the image URL (finish, connect)
  --app-host <host>     Hostname for the web app, blank for workers.dev${APP_PATH}, or "none" (new); the app URL (finish, connect)
  --email <address>     Email address the Access application allows (new, finish)
  --client-id <id>      Service token client ID (connect)
  -y, --yes             Accept the default for anything not given, without prompting

Settings go to ${ENV_FILE_VARIABLE}, relative to the repo root, or .env.
Setup asks before using a Worker, bucket, database, custom domain or env file that belongs to another deployment, and refuses without a terminal.
connect reads the client secret with echo off, or from stdin when stdin isn't a terminal.`;

const { values: flags } = parseArgs({
	options: {
		mode: { type: 'string' },
		'account-id': { type: 'string' },
		worker: { type: 'string' },
		bucket: { type: 'string' },
		database: { type: 'string' },
		'image-host': { type: 'string' },
		'app-host': { type: 'string' },
		email: { type: 'string' },
		'client-id': { type: 'string' },
		yes: { type: 'boolean', short: 'y' },
		help: { type: 'boolean', short: 'h' },
	},
});
type Flag = Exclude<keyof typeof flags, 'yes' | 'help'>;

if (flags.help) {
	console.log(HELP);
	process.exit(0);
}

const tty = Boolean(process.stdin.isTTY);
const interactive = tty && !flags.yes;

const saved: Record<string, string | undefined> = readEnvFile(ENV_FILE);
const get = (name: string) => saved[`BUCKET_BRIGADE_${name}`] || undefined;
const set = (name: string, value: string) => (saved[`BUCKET_BRIGADE_${name}`] = value);
const unset = (...names: string[]) => names.forEach((name) => delete saved[`BUCKET_BRIGADE_${name}`]);

function save() {
	const lines = Object.entries(saved)
		.filter(([, value]) => value)
		.map(([name, value]) => `${name}=${value}`);
	writeFileSync(ENV_FILE, `${lines.join('\n')}\n`, { mode: 0o600 });
	chmodSync(ENV_FILE, 0o600);
}

function fail(message: string): never {
	console.error(`\n${message}`);
	process.exit(1);
}

// Children get the chosen env file, not whatever `bun run` auto-loaded from ./.env.
const childEnv = () => ({
	...withoutSettings(process.env),
	[ENV_FILE_VARIABLE]: ENV_FILE,
	...(get('ACCOUNT_ID') ? { CLOUDFLARE_ACCOUNT_ID: get('ACCOUNT_ID') } : {}),
});

function run(command: string[], options: { interactive?: boolean; allowFailure?: boolean } = {}) {
	const proc = Bun.spawnSync(command, {
		cwd: ROOT,
		stdio: options.interactive ? ['inherit', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
		env: childEnv(),
	});
	const stdout = proc.stdout?.toString() ?? '';
	const stderr = proc.stderr?.toString() ?? '';
	// Only stderr on failure, since stdout can carry a service token's secret.
	if (!proc.success && !options.allowFailure) {
		console.error(stderr.trim());
		throw new Error(`\`${command.slice(0, 4).join(' ')}\` failed`);
	}
	return { ok: proc.success, stdout, stderr, output: `${stdout}${stderr}` };
}

const wrangler = (...args: string[]) => ['bunx', 'wrangler', ...args];
const cf = (...args: string[]) => ['bunx', 'cf', ...args];

function ask(question: string, options: { flag?: Flag; fallback?: string; required?: boolean } = {}) {
	const { flag, fallback, required } = options;
	const given = flag ? flags[flag] : undefined;
	let answer: string;
	if (typeof given === 'string') answer = given.trim();
	else if (interactive) answer = prompt(fallback ? `${question} [${fallback}]` : question)?.trim() || fallback || '';
	else answer = fallback ?? '';
	if (!answer && required) {
		fail(`${question}: ${flag ? `pass --${flag}` : 'an answer is required'}${tty ? '' : ", since stdin isn't a terminal"}.`);
	}
	return answer;
}

function confirm(question: string, fallback: boolean) {
	if (!interactive) return fallback;
	const answer = prompt(`${question} [${fallback ? 'Y/n' : 'y/N'}]`)?.trim().toLowerCase();
	return answer ? answer.startsWith('y') : fallback;
}

let pipedInput: string | undefined;

// Echo off in a terminal; otherwise the first line of stdin, so a secret can be piped in.
export async function readSecret(question: string, fallback?: string): Promise<string> {
	if (!tty) {
		pipedInput ??= await Bun.stdin.text();
		return pipedInput.split(/\r?\n/)[0].trim() || fallback || '';
	}
	process.stdout.write(`${question}${fallback ? ' [keep saved]' : ''} `);
	const stdin = process.stdin;
	const value = await new Promise<string>((resolve) => {
		let text = '';
		const finish = (result: string) => {
			stdin.off('data', onData);
			stdin.setRawMode(false);
			stdin.pause();
			process.stdout.write('\n');
			resolve(result);
		};
		const onData = (chunk: Buffer) => {
			for (const char of chunk.toString('utf8')) {
				if (char === '\r' || char === '\n') return finish(text);
				if (char === '\u0003') {
					finish('');
					process.exit(130);
				}
				if (char === '\u007f' || char === '\b') text = text.slice(0, -1);
				else if (char >= ' ') text += char;
			}
		};
		stdin.setRawMode(true);
		stdin.resume();
		stdin.on('data', onData);
	});
	return value.trim() || fallback || '';
}

const isWorkersDev = (url: string) => new URL(url).host.endsWith('.workers.dev');
const withScheme = (input: string) => (/^https?:\/\//.test(input) ? input : `https://${input}`);
const toOrigin = (input: string) => (input ? new URL(withScheme(input)).origin : '');
const toAppUrl = (input: string) => {
	const url = new URL(withScheme(input));
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
};
const hostOf = (url?: string) => (url && !isWorkersDev(url) ? new URL(url).host : undefined);
// `cf` writes `result_info:` to stderr, so stdout is JSON; the slice is a fallback.
const parseJson = <T>(text: string): T => JSON.parse(text.slice(text.search(/[[{]/)));

function signIn() {
	let whoami = run(wrangler('whoami', '--json'), { allowFailure: true });
	if (!whoami.ok) {
		if (!tty) fail('Wrangler isn\'t signed in. Run `bunx wrangler login` or set CLOUDFLARE_API_TOKEN, then run setup again.');
		run(wrangler('login'), { interactive: true });
		whoami = run(wrangler('whoami', '--json'));
	}
	if (flags['account-id']) return set('ACCOUNT_ID', flags['account-id']);
	if (get('ACCOUNT_ID')) return;
	const accounts = parseJson<{ accounts?: { id: string; name: string }[] }>(whoami.stdout).accounts ?? [];
	if (accounts.length === 1) return set('ACCOUNT_ID', accounts[0].id);
	if (!interactive) fail('Wrangler can use more than one account. Pass --account-id.');
	accounts.forEach((account, index) => console.log(`  ${index + 1}. ${account.name}`));
	const account = accounts[Number(ask('Which account?', { fallback: '1' })) - 1];
	if (!account) fail('No such account.');
	set('ACCOUNT_ID', account.id);
}

// Succeeds, or fails only with Cloudflare's not-found error; anything else (network, auth, rate limit) stops setup.
function lookup(command: string[], notFound: RegExp, what: string) {
	const result = run(command, { allowFailure: true });
	if (result.ok || notFound.test(result.output)) return result;
	console.error(result.stderr.trim());
	fail(`Setup couldn't check whether ${what} exists.`);
}

const workerExists = (name: string) => lookup(wrangler('deployments', 'list', '--name', name, '--json'), /\[code: 10007\]/, `the Worker ${name}`).ok;
const bucketInfo = (name: string) => lookup(wrangler('r2', 'bucket', 'info', name, '--json'), /\[code: 10006\]/, `the R2 bucket ${name}`);
const databaseInfo = (name: string) => lookup(wrangler('d1', 'info', name, '--json'), /Couldn't find a D1 DB/, `the D1 database ${name}`);

// The Worker a hostname is a custom domain of, if any. Asked directly because a piped `wrangler deploy` moves custom domains without asking.
async function customDomainOwner(host: string) {
	const auth = parseJson<{ type: string; token?: string; key?: string; email?: string }>(run(wrangler('auth', 'token', '--json')).stdout);
	const headers: Record<string, string> = auth.type === 'api_key' ? { 'X-Auth-Key': auth.key!, 'X-Auth-Email': auth.email! } : { Authorization: `Bearer ${auth.token}` };
	const url = `https://api.cloudflare.com/client/v4/accounts/${get('ACCOUNT_ID')}/workers/domains?hostname=${encodeURIComponent(host)}`;
	const response = await fetch(url, { headers }).catch(() => undefined);
	const body = (await response?.json().catch(() => undefined)) as { success?: boolean; result?: { hostname: string; service: string }[] } | undefined;
	if (!response?.ok || !body?.success) fail(`Setup couldn't check whether ${host} is already a custom domain of another Worker${response ? ` (HTTP ${response.status})` : ''}.`);
	return body.result?.find((domain) => domain.hostname === host)?.service;
}

function readTeamDomain() {
	const organization = run(cf('zero-trust', 'organization', 'get'), { allowFailure: true });
	if (!organization.ok) {
		fail(
			'`cf` could not read your Zero Trust organization. Sign in with `bunx cf auth login`, and turn on Zero Trust in the Cloudflare dashboard if you never have (the free plan is enough). Then run `bun run setup` again.',
		);
	}
	return parseJson<{ auth_domain: string }>(organization.stdout).auth_domain;
}

function askEmail() {
	const email = ask('Email address allowed to sign in to the web app (used only when creating its Access application)', {
		flag: 'email',
	});
	if (!email && !interactive && !get('ACCESS_AUD')) fail('The web app needs an email address to allow. Pass --email.');
	return email;
}

function printPlan(rows: [string, string][], { account = true } = {}) {
	console.log('\nSetup will use:');
	const context: [string, string][] = account ? [['Account', get('ACCOUNT_ID') ?? "Wrangler's default"]] : [];
	for (const [label, value] of [...rows, ...context, ['Env file', ENV_FILE_NAME]]) {
		console.log(`  ${`${label}:`.padEnd(10)} ${value}`);
	}
	if (!confirm('\nContinue?', true)) process.exit(1);
}

type Token = { id: string; name: string; client_id: string; client_secret?: string };

// `bb` reaches the app with this service token instead of a browser login.
async function ensureServiceToken() {
	const name = `${get('WORKER')}-cli`;
	const savedId = get('ACCESS_TOKEN_ID');
	if (savedId && run(cf('zero-trust', 'access', 'service-tokens', 'get', savedId), { allowFailure: true }).ok) return savedId;
	if (savedId) {
		console.log(`The service token saved in ${ENV_FILE_NAME} no longer exists`);
		unset('ACCESS_TOKEN_ID', 'ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET');
	}

	const existing = parseJson<Token[]>(run(cf('zero-trust', 'access', 'service-tokens', 'list', '--name', name)).stdout).filter(
		(token) => token.name === name,
	);
	if (existing.length > 1) fail(`More than one service token is named ${name}. Delete the extras in Zero Trust › Access › Service auth.`);

	let token: Token;
	if (existing[0]) {
		token = existing[0];
		if (!(get('ACCESS_CLIENT_ID') === token.client_id && get('ACCESS_CLIENT_SECRET'))) {
			if (!interactive) {
				fail(
					`A service token named ${name} already exists, but its client secret isn't in ${ENV_FILE_NAME}. Run setup in a terminal to paste the secret or rotate the token, or delete the token in Zero Trust › Access › Service auth.`,
				);
			}
			const secret = await readSecret(`Client secret of the existing service token ${name} (blank to rotate it, which stops the old secret working)`);
			if (secret) token.client_secret = secret;
			else {
				console.log(`Rotating the service token ${name}`);
				token = { ...token, ...parseJson<Token>(run(cf('zero-trust', 'access', 'service-tokens', 'rotate', token.id)).stdout) };
			}
			set('ACCESS_CLIENT_ID', token.client_id);
			set('ACCESS_CLIENT_SECRET', token.client_secret!);
		}
	} else {
		console.log(`Creating the Access service token ${name} for the bb CLI`);
		token = parseJson<Token>(run(cf('zero-trust', 'access', 'service-tokens', 'create', '--name', name, '--duration', 'forever')).stdout);
		set('ACCESS_CLIENT_ID', token.client_id);
		set('ACCESS_CLIENT_SECRET', token.client_secret!);
	}
	set('ACCESS_TOKEN_ID', token.id);
	save();
	return token.id;
}

type Policy = { id?: string; name: string; decision: string; precedence?: number; reusable?: boolean; [field: string]: unknown };
type Application = { id: string; name: string; domain: string; aud: string; policies?: Policy[]; [field: string]: unknown };

// The account's reusable policy for this token, from an earlier run, so reruns don't pile up copies.
function findTokenPolicy(name: string, tokenId: string) {
	const seen = new Set<string>();
	for (let page = 1; ; page++) {
		const policies = parseJson<Policy[]>(run(cf('zero-trust', 'access', 'policies', 'list', '--page', String(page), '--per-page', '100')).stdout);
		const fresh = policies.filter((policy) => policy.id && !seen.has(policy.id));
		if (!fresh.length) return undefined;
		fresh.forEach((policy) => seen.add(policy.id!));
		const match = fresh.find((policy) => policy.name === name && JSON.stringify(policy.include ?? []).includes(tokenId));
		if (match) return match;
	}
}

// Every policy becomes reusable first, so the PUT only re-sends {id, precedence} references and can't recreate or drop one.
function addTokenPolicy(applicationId: string, domain: string, tokenId: string, tokenPolicy: Policy) {
	const fetchApplication = () => parseJson<Application>(run(cf('zero-trust', 'access', 'applications', 'get', applicationId)).stdout);
	const original = fetchApplication();
	mkdirSync(join(ROOT, '.wrangler'), { recursive: true });
	const backup = join(ROOT, '.wrangler', `access-application-${applicationId}.json`);
	writeFileSync(backup, `${JSON.stringify(original, null, '\t')}\n`, { mode: 0o600 });
	const where = `Its previous settings are in ${relative(ROOT, backup)}; check its policies in Zero Trust › Access › Applications.`;

	const appOnly = (original.policies ?? []).filter((policy) => !policy.reusable);
	if (appOnly.length) console.log(`Making the ${appOnly.length} app-only Access ${appOnly.length === 1 ? 'policy' : 'policies'} on ${domain} reusable, keeping their IDs`);
	for (const policy of appOnly) run(cf('zero-trust', 'access', 'applications', 'policies', 'make-reusable', policy.id!, '--app-id', applicationId));

	const current = fetchApplication();
	const policies = current.policies ?? [];
	const ids = new Set(policies.map((policy) => policy.id));
	const missing = (original.policies ?? []).filter((policy) => !ids.has(policy.id));
	if (missing.length || policies.some((policy) => !policy.reusable)) fail(`Making the policies on ${domain} reusable didn't keep all of them as reusable policies. ${where}`);

	let created = findTokenPolicy(tokenPolicy.name, tokenId);
	if (!created) {
		console.log('Creating a reusable Access policy for the service token');
		created = parseJson<Policy>(run(cf('zero-trust', 'access', 'policies', 'create', '--body', JSON.stringify(tokenPolicy))).stdout);
	}

	const readOnly = new Set(['id', 'uid', 'aud', 'created_at', 'updated_at', 'policies']);
	const fields = Object.fromEntries(Object.entries(current).filter(([name]) => !readOnly.has(name)));
	const references = policies.map((policy) => ({ id: policy.id, precedence: policy.precedence }));
	const precedence = Math.max(0, ...policies.map((policy) => policy.precedence ?? 0)) + 1;
	const update = (next: unknown[]) =>
		parseJson<Application>(run(cf('zero-trust', 'access', 'applications', 'update', applicationId, '--body', JSON.stringify({ ...fields, policies: next }))).stdout);

	console.log(`Allowing the bb CLI's service token on ${domain}`);
	const updated = update([...references, { id: created.id, precedence }]);
	const remaining = new Set((updated.policies ?? []).map((policy) => policy.id));
	const lost = policies.filter((policy) => !remaining.has(policy.id));
	if (lost.length) {
		const names = lost.map((policy) => `"${policy.name}"`).join(', ');
		const restored = (() => {
			try {
				return Boolean(update(references));
			} catch {
				return false;
			}
		})();
		fail(`Updating the Access application for ${domain} dropped its policies ${names}${restored ? ', so setup put them back' : ", and putting them back failed"}. ${where}`);
	}
	return updated;
}

async function setUpAccess(appUrl: string, email: string) {
	const { host, pathname } = new URL(appUrl);
	const domain = `${host}${pathname.replace(/\/$/, '')}`;
	set('ACCESS_TEAM_DOMAIN', readTeamDomain());
	const tokenId = await ensureServiceToken();
	const tokenPolicy: Policy = { name: 'bb CLI', decision: 'non_identity', include: [{ service_token: { token_id: tokenId } }] };

	const list = (...filters: string[]) =>
		parseJson<Application[]>(run(cf('zero-trust', 'access', 'applications', 'list', ...filters)).stdout).filter((candidate) => candidate.domain === domain);
	// The unfiltered list is a fallback in case the domain filter misses a domain with a path.
	let matches = list('--domain', domain, '--exact');
	if (!matches.length) matches = list();
	if (matches.length > 1) fail(`More than one Access application protects ${domain}. Keep one, then run setup again.`);
	let application = matches[0];
	if (!application) {
		if (!email) fail(`Creating the Access application for ${domain} needs an email address to allow. Pass --email.`);
		console.log(`Creating the Access application ${get('WORKER')} for ${domain}`);
		const body = {
			name: get('WORKER'),
			domain,
			type: 'self_hosted',
			session_duration: '720h',
			service_auth_401_redirect: true,
			policies: [{ name: `Allow ${email}`, decision: 'allow', include: [{ email: { email } }] }, tokenPolicy],
		};
		application = parseJson<Application>(run(cf('zero-trust', 'access', 'applications', 'create', '--body', JSON.stringify(body))).stdout);
	} else if (!JSON.stringify(application.policies ?? []).includes(tokenId)) {
		application = addTokenPolicy(application.id, domain, tokenId, tokenPolicy);
	}
	set('ACCESS_AUD', application.aud);
	save();
}

// GET /api/assets with the service token; Access answers a refused token with 401, 403 or a redirect.
async function verify(appUrl: string, clientId: string, clientSecret: string) {
	try {
		const response = await fetch(`${appUrl}/api/assets`, {
			headers: { 'CF-Access-Client-Id': clientId, 'CF-Access-Client-Secret': clientSecret, Origin: new URL(appUrl).origin },
			redirect: 'manual',
		});
		if (response.ok) console.log(`\nbb is connected: ${appUrl}/api/assets answered ${response.status}.`);
		else console.log(`\nbb could not use the app: ${appUrl}/api/assets answered ${response.status}.`);
		return response.ok;
	} catch (error) {
		console.log(`\nbb could not reach ${appUrl}: ${(error as Error).message}`);
		return false;
	}
}

async function setUpNew() {
	// A file with deployment values but no Worker name deploys to the name in wrangler.jsonc.
	const deployed = ['BUCKET', 'DATABASE', 'DATABASE_ID', 'URL', 'APP_URL'].some((name) => get(name));
	const previousWorker = get('WORKER') ?? (deployed ? experimental_readRawConfig({ config: join(ROOT, 'wrangler.jsonc') }).rawConfig.name : undefined);
	signIn();
	const worker = ask('Worker name', { flag: 'worker', fallback: previousWorker ?? 'bucket-brigade', required: true });
	const bucket = ask('R2 bucket name', { flag: 'bucket', fallback: (worker === previousWorker && get('BUCKET')) || worker, required: true });
	const database = ask('D1 database name', { flag: 'database', fallback: (worker === previousWorker && get('DATABASE')) || worker, required: true });
	const imageAnswer = ask('Hostname for image links, on a zone in this account (blank for workers.dev)', { flag: 'image-host', fallback: hostOf(get('URL')) });
	const imageOrigin = imageAnswer.toLowerCase() === 'workers.dev' ? '' : toOrigin(imageAnswer);
	const appAnswer = ask(`Hostname for the web app, on a zone in this account (blank for workers.dev${APP_PATH}, "none" to skip the app)`, {
		flag: 'app-host',
		fallback: hostOf(get('APP_URL')),
	});
	const wantsApp = appAnswer.toLowerCase() !== 'none';
	const appOrigin = wantsApp && appAnswer.toLowerCase() !== 'workers.dev' ? toOrigin(appAnswer) : '';
	const email = wantsApp ? askEmail() : '';
	if (wantsApp) readTeamDomain();

	const newWorker = worker !== previousWorker;
	if (newWorker && workerExists(worker)) {
		const warning = `A Worker named ${worker} already exists in this account, and ${ENV_FILE_NAME} isn't set up for it.`;
		if (!interactive) fail(`${warning} Pass a different --worker, or use --mode finish for a Worker that's already deployed.`);
		if (!confirm(`${warning} Deploy over it?`, false)) process.exit(1);
	}
	const bucketExists = bucketInfo(bucket).ok;
	let info = databaseInfo(database);
	// Another deployment's bucket or database would get this Worker's uploads, deletes and migrations.
	for (const [kind, name, exists, flag] of [['R2 bucket', bucket, bucketExists, 'bucket'], ['D1 database', database, info.ok, 'database']] as const) {
		const savedName = get(flag.toUpperCase());
		if (!exists || !(newWorker || (savedName && name !== savedName))) continue;
		const warning = `The ${kind} ${name} already exists in this account, and ${ENV_FILE_NAME} isn't set up for it.`;
		if (!interactive) fail(`${warning} Pass a different --${flag}.`);
		if (!confirm(`${warning} Use the existing ${kind}?`, false)) process.exit(1);
	}
	// A piped `wrangler deploy` takes a custom domain from another Worker without asking.
	for (const origin of [imageOrigin, appOrigin]) {
		const host = origin && new URL(origin).host;
		const owner = host ? await customDomainOwner(host) : undefined;
		if (!owner || owner === worker) continue;
		const warning = `${host} is a custom domain of the Worker ${owner}.`;
		if (!interactive) fail(`${warning} Pick another hostname, or remove it from ${owner} first.`);
		if (!confirm(`${warning} Move it to ${worker}?`, false)) process.exit(1);
	}

	const workersDev = `https://${worker}.<your subdomain>.workers.dev`;
	const state = (exists: boolean) => (exists ? 'existing' : 'new');
	printPlan([
		['Worker', worker],
		['Bucket', `${bucket} (${state(bucketExists)})`],
		['Database', `${database} (${state(info.ok)})`],
		['Images', imageOrigin || workersDev],
		['Web app', wantsApp ? appOrigin || `${workersDev}${APP_PATH}` : 'none'],
	]);

	if (worker !== previousWorker) unset('DATABASE_ID', 'ACCESS_TOKEN_ID', 'ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET', 'ACCESS_AUD');
	set('MODE', 'new');
	set('WORKER', worker);
	set('BUCKET', bucket);
	set('DATABASE', database);
	unset('URL', 'APP_URL');
	if (imageOrigin) set('URL', imageOrigin);
	if (appOrigin) set('APP_URL', appOrigin);
	save();

	if (!bucketExists) {
		console.log(`Creating R2 bucket ${bucket}`);
		run(wrangler('r2', 'bucket', 'create', bucket));
	}
	if (!info.ok) {
		console.log(`Creating D1 database ${database}`);
		run(wrangler('d1', 'create', database));
		info = run(wrangler('d1', 'info', database, '--json'));
	}
	set('DATABASE_ID', parseJson<{ uuid: string }>(info.stdout).uuid);
	save();

	console.log('\nBuilding and deploying');
	run(['bun', 'run', 'build'], { interactive: true });
	run(['bun', 'run', 'migrate'], { interactive: true });
	const deploy = run(wrangler('deploy'));
	console.log(deploy.output.trim());

	const deployedUrl = deploy.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
	if ((!imageOrigin || (wantsApp && !appOrigin)) && !deployedUrl) throw new Error('Could not find the workers.dev URL in the deploy output');
	if (!imageOrigin) set('URL', deployedUrl!);
	if (wantsApp && !appOrigin) set('APP_URL', `${deployedUrl}${APP_PATH}`);
	save();
	if (wantsApp) await setUpAccess(get('APP_URL')!, email);

	// The first deploy has neither the workers.dev URL nor the Access values, so deploy again with them.
	if (wantsApp || !imageOrigin) {
		console.log('\nRedeploying with the final settings');
		run(['bun', 'run', 'build']);
		run(wrangler('deploy'));
	}

	console.log(`\nImages: ${get('URL')}`);
	if (wantsApp) {
		console.log(`Web app: ${get('APP_URL')}`);
		if (!(await verify(get('APP_URL')!, get('ACCESS_CLIENT_ID')!, get('ACCESS_CLIENT_SECRET')!))) {
			console.log('A new Access application can take a minute to apply. Try `bb list` shortly.');
		}
	}
	console.log(`\nSettings are saved in ${ENV_FILE_NAME}. Run \`bun link\` to put the \`bb\` CLI on your PATH.`);
}

async function setUpFinish() {
	signIn();
	const worker = ask('Name of the deployed Worker', { flag: 'worker', fallback: get('WORKER') ?? 'bucket-brigade', required: true });
	const imageUrl = toOrigin(
		ask('URL for image links, such as https://<worker>.<subdomain>.workers.dev', { flag: 'image-host', fallback: get('URL'), required: true }),
	);
	const appAnswer = ask(`URL of the web app, such as https://<worker>.<subdomain>.workers.dev${APP_PATH} ("none" to skip the app)`, {
		flag: 'app-host',
		fallback: get('APP_URL'),
		required: true,
	});
	const wantsApp = appAnswer.toLowerCase() !== 'none';
	const appUrl = wantsApp ? toAppUrl(appAnswer) : '';
	if (!workerExists(worker)) fail(`No Worker named ${worker} is deployed in this account. Use --mode new to deploy one.`);
	const email = wantsApp ? askEmail() : '';
	if (wantsApp) readTeamDomain();

	printPlan([
		['Worker', worker],
		['Bucket', 'unchanged'],
		['Database', 'unchanged'],
		['Images', imageUrl],
		['Web app', appUrl || 'none'],
	]);

	if (worker !== get('WORKER')) unset('ACCESS_TOKEN_ID', 'ACCESS_CLIENT_ID', 'ACCESS_CLIENT_SECRET', 'ACCESS_AUD');
	unset('BUCKET', 'DATABASE', 'DATABASE_ID', 'APP_URL');
	set('MODE', 'finish');
	set('WORKER', worker);
	set('URL', imageUrl);
	if (appUrl) set('APP_URL', appUrl);
	save();
	if (wantsApp) await setUpAccess(appUrl, email);

	// Secrets, unlike plain variables, survive any later deploy, with or without keep_vars.
	const variables: Record<string, string> = { PUBLIC_URL: imageUrl };
	if (wantsApp) Object.assign(variables, { APP_URL: appUrl, ACCESS_TEAM_DOMAIN: get('ACCESS_TEAM_DOMAIN')!, ACCESS_AUD: get('ACCESS_AUD')! });
	console.log(`Setting ${Object.keys(variables).join(', ')} on ${worker}`);
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-'));
	try {
		const file = join(directory, 'variables.json');
		writeFileSync(file, JSON.stringify(variables), { mode: 0o600 });
		const result = run(wrangler('secret', 'bulk', file, '--name', worker), { allowFailure: true });
		if (!result.ok) {
			console.error(result.output.trim());
			fail(`Setting the Worker's variables failed. If ${worker} already has plain-text variables with these names, delete them under its Settings › Variables and Secrets, then run setup again.`);
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}

	console.log(`\nImages: ${imageUrl}`);
	if (wantsApp) {
		console.log(`Web app: ${appUrl}`);
		const connected = await verify(appUrl, get('ACCESS_CLIENT_ID')!, get('ACCESS_CLIENT_SECRET')!);
		const basePath = new URL(appUrl).pathname;
		if (!connected && basePath !== '/') {
			console.log(
				`\nA redeploy is needed. The app lives under ${basePath}, and the build bakes that path in, so ${worker} has to be built again with it. Setup didn't redeploy, because the bucket and database names belong to the existing deployment. Add BUCKET_BRIGADE_APP_URL=${appUrl} under the Worker's Settings › Build › Build variables and secrets, then retry its latest build.`,
			);
		} else if (!connected) {
			console.log('A new Access application can take a minute to apply. Try `bb list` shortly.');
		}
	}
	console.log(`\nSettings are saved in ${ENV_FILE_NAME}. Run \`bun link\` to put the \`bb\` CLI on your PATH.`);
}

async function setUpConnect() {
	const imageUrl = toOrigin(ask('URL for image links', { flag: 'image-host', fallback: get('URL'), required: true }));
	const appUrl = toAppUrl(ask('URL of the web app', { flag: 'app-host', fallback: get('APP_URL'), required: true }));
	const clientId = ask('Service token client ID', { flag: 'client-id', fallback: get('ACCESS_CLIENT_ID'), required: true });
	printPlan(
		[
			['Images', imageUrl],
			['Web app', appUrl],
			['Client ID', clientId],
		],
		{ account: false },
	);
	const clientSecret = await readSecret('Service token client secret', get('ACCESS_CLIENT_SECRET'));
	if (!clientSecret) fail(tty ? 'The client secret is required.' : 'Pipe the client secret into setup on stdin.');

	unset('ACCESS_TOKEN_ID');
	set('MODE', 'connect');
	set('URL', imageUrl);
	set('APP_URL', appUrl);
	set('ACCESS_CLIENT_ID', clientId);
	set('ACCESS_CLIENT_SECRET', clientSecret);
	save();
	console.log(`Settings are saved in ${ENV_FILE_NAME}.`);
	if (!(await verify(appUrl, clientId, clientSecret))) process.exit(1);
}

// A file another mode wrote holds a different deployment's settings, which this run would overwrite.
function guardEnvFile(mode: Mode) {
	const savedMode = get('MODE');
	const newStyle = mode !== 'new' && (get('DATABASE_ID') || (mode === 'connect' && get('ACCESS_TOKEN_ID')));
	if (!(savedMode && savedMode !== mode) && !newStyle) return;
	const owner = `${savedMode ?? 'new'} deployment${get('WORKER') ? ` of ${get('WORKER')}` : ''}`;
	const warning = `${ENV_FILE_NAME} holds the settings of a ${owner}, which ${mode} would overwrite. To keep them, set ${ENV_FILE_VARIABLE} to another file.`;
	if (!interactive) fail(warning);
	if (!confirm(`${warning}\nOverwrite them?`, false)) process.exit(1);
}

export async function main() {
	console.log('Bucket Brigade setup. Press Enter to accept the value in brackets.\n');
	const mode = ask(`Mode: new (deploy your own), finish (set up a Worker that's already deployed), or connect (use someone else's)`, {
		flag: 'mode',
		fallback: interactive || flags.yes ? (get('MODE') ?? 'new') : undefined,
		required: true,
	}).toLowerCase() as Mode;
	if (!MODES.includes(mode)) fail(`Unknown mode "${mode}". Use new, finish or connect.`);
	guardEnvFile(mode);

	if (mode === 'new') await setUpNew();
	else if (mode === 'finish') await setUpFinish();
	else await setUpConnect();
}

if (import.meta.main) await main();
