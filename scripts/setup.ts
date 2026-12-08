import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { experimental_readRawConfig } from 'wrangler';
import { APP_PATH, ask, chooseMode, confirm, fail, flags, heading, httpsUrl, interactive, next, readSecret, renderPlan, showUrls, tty, type Mode } from './setup-terminal.ts';
import { ENV_FILE_VARIABLE, envFilePath, readEnvFile, withoutSettings } from './env-file.ts';
const ROOT = join(import.meta.dirname, '..');
const ENV_FILE = envFilePath(ROOT);
const ENV_FILE_NAME = relative(ROOT, ENV_FILE);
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

// Children use the chosen env file for deployment settings.
const childEnv = () => ({
	...withoutSettings(process.env),
	[ENV_FILE_VARIABLE]: ENV_FILE,
	...(get('ACCOUNT_ID') ? { CLOUDFLARE_ACCOUNT_ID: get('ACCOUNT_ID') } : {}),
});

function run(command: string[], options: { interactive?: boolean; allowFailure?: boolean } = {}) {
	const proc = spawnSync(command[0], command.slice(1), {
		cwd: ROOT,
		encoding: 'utf8',
		stdio: options.interactive ? ['inherit', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'],
		env: childEnv(),
	});
	if (proc.error) throw proc.error;
	const stdout = proc.stdout ?? '';
	const stderr = proc.stderr ?? '';
	const ok = proc.status === 0;
	// Only stderr on failure, since stdout can carry a service token's secret.
	if (!ok && !options.allowFailure) {
		console.error(stderr.trim());
		throw new Error(`\`${command.slice(0, 4).join(' ')}\` failed`);
	}
	return { ok, stdout, stderr, output: `${stdout}${stderr}` };
}

const wrangler = (...args: string[]) => [process.execPath, join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), ...args];
const cf = (...args: string[]) => [process.execPath, join(ROOT, 'node_modules/cf/bin/cf'), ...args];
const npm = (script: string) => [...(process.env.npm_execpath ? [process.execPath, process.env.npm_execpath] : ['npm']), 'run', script];
const isWorkersDev = (url: string) => new URL(url).host.endsWith('.workers.dev');
const hostOf = (url?: string) => (url && !isWorkersDev(url) ? new URL(url).host : undefined);
// `cf` writes `result_info:` to stderr, so stdout is JSON; the slice is a fallback.
const parseJson = <T>(text: string): T => JSON.parse(text.slice(text.search(/[[{]/)));

async function signIn() {
	if (flags['account-id'] && get('ACCOUNT_ID') && flags['account-id'] !== get('ACCOUNT_ID')) {
		fail(`Choose a different ${ENV_FILE_VARIABLE} when setting up another Cloudflare account.`);
	}
	let whoami = run(wrangler('whoami', '--json'), { allowFailure: true });
	if (!whoami.ok) {
		if (!interactive) fail('Wrangler isn\'t signed in. Run `npx --no-install wrangler login` or set CLOUDFLARE_API_TOKEN, then run setup again.');
		run(wrangler('login'), { interactive: true });
		whoami = run(wrangler('whoami', '--json'));
	}
	if (flags['account-id']) return set('ACCOUNT_ID', flags['account-id']);
	if (get('ACCOUNT_ID')) return;
	const accounts = parseJson<{ accounts?: { id: string; name: string }[] }>(whoami.stdout).accounts ?? [];
	if (accounts.length === 1) return set('ACCOUNT_ID', accounts[0].id);
	if (!interactive) fail('Wrangler can use more than one account. Pass --account-id.');
	accounts.forEach((account, index) => console.log(`  ${index + 1}. ${account.name}`));
	const account = accounts[Number(await ask('Which account?', { fallback: '1' })) - 1];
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
	const domain = organization.ok ? parseJson<{ auth_domain?: string }>(organization.stdout).auth_domain : undefined;
	if (!domain) {
		fail(
			'`cf` could not read your Zero Trust organization. Sign in with `npx --no-install cf auth login`, and turn on Zero Trust in the Cloudflare dashboard if you never have (the free plan is enough). Then run `npm run setup` again.',
		);
	}
	return domain;
}
async function askEmail() {
	const email = await ask('Email address allowed to sign in to the web app (used only when creating its Access application)', {
		flag: 'email',
	});
	if (!email && !interactive && !get('ACCESS_AUD')) fail('The web app needs an email address to allow. Pass --email.');
	return email;
}

async function printPlan(rows: [string, string][], { account = true } = {}) {
	const context: [string, string][] = account ? [['Account', get('ACCOUNT_ID') ?? "Wrangler's default"]] : [];
	renderPlan([...rows, ...context, ['Settings file', ENV_FILE_NAME]]);
	if (!(await confirm('Continue?', true))) fail('Setup cancelled.');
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

async function setUpAccess(appUrl: string, email: string, teamDomain: string) {
	const { host, pathname } = new URL(appUrl);
	const domain = `${host}${pathname.replace(/\/$/, '')}`;
	set('ACCESS_TEAM_DOMAIN', teamDomain);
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
	const deployed = ['BUCKET', 'DATABASE', 'DATABASE_ID', 'URL', 'APP_URL'].some((name) => get(name));
	const previousWorker = get('WORKER') ?? (deployed ? experimental_readRawConfig({ config: join(ROOT, 'wrangler.jsonc') }).rawConfig.name : undefined);
	await signIn();
	const worker = await ask('Worker name', { flag: 'worker', fallback: previousWorker ?? 'bucket-brigade', required: true });
	const bucket = await ask('R2 bucket name', { flag: 'bucket', fallback: (worker === previousWorker && get('BUCKET')) || worker, required: true });
	const database = await ask('D1 database name', { flag: 'database', fallback: (worker === previousWorker && get('DATABASE')) || worker, required: true });
	const imageAnswer = await ask('Hostname for image links, on a zone in this account (blank for workers.dev)', { flag: 'image-host', fallback: hostOf(get('URL')) });
	const imageOrigin = !imageAnswer || imageAnswer.toLowerCase() === 'workers.dev' ? '' : httpsUrl(imageAnswer, 'image-host', true);
	const appAnswer = await ask(`Hostname for the web app, on a zone in this account (blank for workers.dev${APP_PATH}, "none" to skip the app)`, {
		flag: 'app-host',
		fallback: hostOf(get('APP_URL')),
	});
	const wantsApp = appAnswer.toLowerCase() !== 'none';
	const appOrigin = wantsApp && appAnswer && appAnswer.toLowerCase() !== 'workers.dev' ? httpsUrl(appAnswer, 'app-host', true) : '';
	if (imageOrigin && imageOrigin === appOrigin) fail('Choose separate custom hostnames for the public files and the dashboard.');
	const email = wantsApp ? await askEmail() : '';
	const teamDomain = wantsApp ? readTeamDomain() : undefined;

	const newWorker = worker !== previousWorker;
	if (newWorker && workerExists(worker)) {
		const warning = `A Worker named ${worker} already exists in this account, and ${ENV_FILE_NAME} isn't set up for it.`;
		if (!interactive) fail(`${warning} Pass a different --worker, or use --mode finish for a Worker that's already deployed.`);
		if (!(await confirm(`${warning} Deploy over it?`, false))) process.exit(1);
	}
	const bucketExists = bucketInfo(bucket).ok;
	let info = databaseInfo(database);
	// Another deployment's bucket or database would get this Worker's uploads, deletes and migrations.
	for (const [kind, name, exists, flag] of [['R2 bucket', bucket, bucketExists, 'bucket'], ['D1 database', database, info.ok, 'database']] as const) {
		const savedName = get(flag.toUpperCase());
		if (!exists || !(newWorker || (savedName && name !== savedName))) continue;
		const warning = `The ${kind} ${name} already exists in this account, and ${ENV_FILE_NAME} isn't set up for it.`;
		if (!interactive) fail(`${warning} Pass a different --${flag}.`);
		if (!(await confirm(`${warning} Use the existing ${kind}?`, false))) process.exit(1);
	}
	// A piped `wrangler deploy` takes a custom domain from another Worker without asking.
	for (const origin of [imageOrigin, appOrigin]) {
		const host = origin && new URL(origin).host;
		const owner = host ? await customDomainOwner(host) : undefined;
		if (!owner || owner === worker) continue;
		const warning = `${host} is a custom domain of the Worker ${owner}.`;
		if (!interactive) fail(`${warning} Pick another hostname, or remove it from ${owner} first.`);
		if (!(await confirm(`${warning} Move it to ${worker}?`, false))) process.exit(1);
	}

	const workersDev = `https://${worker}.<your subdomain>.workers.dev`;
	const state = (exists: boolean) => (exists ? 'existing' : 'new');
	await printPlan([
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

	heading('Build and deploy');
	run(npm('build'), { interactive });
	run(npm('migrate'), { interactive });
	const deploy = run(wrangler('deploy', '--name', worker));
	console.log(deploy.output.trim());

	const deployedUrl = deploy.output.match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0];
	if ((!imageOrigin || (wantsApp && !appOrigin)) && !deployedUrl) fail('Wrangler did not report a workers.dev URL. Check Domains & Routes on the Worker, then rerun setup.');
	if (!imageOrigin) set('URL', deployedUrl!);
	if (wantsApp && !appOrigin) set('APP_URL', `${deployedUrl}${APP_PATH}`);
	save();
	if (teamDomain) await setUpAccess(get('APP_URL')!, email, teamDomain);

	if (wantsApp || !imageOrigin) {
		heading('Publish the final settings');
		run(npm('build'));
		run(wrangler('deploy', '--name', worker));
	}

	await showResult(get('URL')!, get('APP_URL'));
}

async function setUpFinish() {
	const worker = await ask('Name of the deployed Worker', { flag: 'worker', fallback: get('WORKER') ?? 'bucket-brigade', required: true });
	if (get('WORKER') && worker !== get('WORKER')) fail(`Choose a different ${ENV_FILE_VARIABLE} for another Worker.`);
	await signIn();
	const imageUrl = httpsUrl(
		await ask('URL for image links, such as https://<worker>.<subdomain>.workers.dev', { flag: 'image-host', fallback: get('URL'), required: true }),
		'image-host', true,
	);
	const appAnswer = await ask(`URL of the web app, such as https://<worker>.<subdomain>.workers.dev${APP_PATH} ("none" to skip the app)`, {
		flag: 'app-host',
		fallback: get('APP_URL') ?? (isWorkersDev(imageUrl) ? `${imageUrl}${APP_PATH}` : undefined),
		required: true,
	});
	const wantsApp = appAnswer.toLowerCase() !== 'none';
	const appUrl = wantsApp ? httpsUrl(appAnswer, 'app-host') : '';
	if (appUrl === imageUrl) fail('Use a dashboard path like /dashboard or a separate hostname so Access leaves file links public.');
	if (!workerExists(worker)) fail(`No Worker named ${worker} is deployed in this account. Use --mode new to deploy one.`);
	const email = wantsApp ? await askEmail() : '';
	const teamDomain = wantsApp ? readTeamDomain() : undefined;

	await printPlan([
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
	if (teamDomain) await setUpAccess(appUrl, email, teamDomain);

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

	await showResult(imageUrl, appUrl, true);
}
async function showResult(imageUrl: string, appUrl?: string, existingBuild = false) {
	showUrls(imageUrl, appUrl, ENV_FILE_NAME);
	if (!appUrl) return;
	const listCommand = `npm run bb -- list${process.env[ENV_FILE_VARIABLE] ? ` (with the same ${ENV_FILE_VARIABLE})` : ''}`;
	if (!(await verify(appUrl, get('ACCESS_CLIENT_ID')!, get('ACCESS_CLIENT_SECRET')!))) {
		if (existingBuild && new URL(appUrl).pathname !== '/') {
			console.log(`For a dashboard under a path, set BUCKET_BRIGADE_APP_URL=${appUrl} in Settings › Build › Build variables and secrets, then retry the latest build.`);
		}
		fail(`Dashboard verification is pending. After Access is active, recheck with ${listCommand}.`);
	}
	next(`List files with ${listCommand}.`);
}

async function setUpConnect() {
	const imageUrl = httpsUrl(await ask('URL for image links', { flag: 'image-host', fallback: get('URL'), required: true }), 'image-host', true);
	const appUrl = httpsUrl(await ask('URL of the web app', { flag: 'app-host', fallback: get('APP_URL'), required: true }), 'app-host');
	const savedAppUrl = get('APP_URL')?.replace(/\/+$/, '');
	if ((savedAppUrl || get('ACCESS_CLIENT_ID')) && appUrl !== savedAppUrl) fail(`Choose a different ${ENV_FILE_VARIABLE} for another dashboard URL.`);
	const clientId = await ask('Service token client ID', { flag: 'client-id', fallback: get('ACCESS_CLIENT_ID'), required: true });
	await printPlan(
		[
			['Images', imageUrl],
			['Web app', appUrl],
			['Client ID', clientId],
		],
		{ account: false },
	);
	const savedSecret = appUrl === savedAppUrl && clientId === get('ACCESS_CLIENT_ID') ? get('ACCESS_CLIENT_SECRET') : undefined;
	const clientSecret = await readSecret('Service token client secret', savedSecret);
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

async function guardEnvFile(mode: Mode) {
	const savedMode = get('MODE');
	const newStyle = mode !== 'new' && (get('DATABASE_ID') || (mode === 'connect' && get('ACCESS_TOKEN_ID')));
	if (!(savedMode && savedMode !== mode) && !newStyle) return;
	const owner = `${savedMode ?? 'new'} deployment${get('WORKER') ? ` of ${get('WORKER')}` : ''}`;
	const warning = `${ENV_FILE_NAME} holds the settings of a ${owner}, which ${mode} would overwrite. To keep them, set ${ENV_FILE_VARIABLE} to another file.`;
	if (!interactive) fail(warning);
	if (!(await confirm(`${warning}\nOverwrite them?`, false))) process.exit(1);
}
try {
	const mode = await chooseMode(get('MODE'));
	await guardEnvFile(mode);
	if (mode === 'new') await setUpNew();
	else if (mode === 'finish') await setUpFinish();
	else await setUpConnect();
} catch (error) {
	fail((error as Error).message);
}
