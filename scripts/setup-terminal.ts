import { createInterface } from 'node:readline/promises';
import { text } from 'node:stream/consumers';
import { parseArgs, styleText } from 'node:util';
import { ENV_FILE_VARIABLE } from './env-file.ts';

export const APP_PATH = '/dashboard';
const MODES = ['new', 'finish', 'connect'] as const;
export type Mode = (typeof MODES)[number];

const HELP = `npm run setup [-- options]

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

const color = Boolean(process.stdout.isTTY) && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';
const paint = (format: Parameters<typeof styleText>[0], value: string) =>
	color ? styleText(format, value, { validateStream: false }) : value;

function parseFlags() {
	try {
		return parseArgs({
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
		}).values;
	} catch (error) {
		fail(`${(error as Error).message} Run npm run setup -- --help for available options.`);
	}
}

export const flags = parseFlags();
type Flag = Exclude<keyof typeof flags, 'yes' | 'help'>;

if (flags.help) {
	console.log(HELP.replace(/^Modes$|^Options$/gm, (label) => paint(['bold', 'cyan'], label)));
	process.exit(0);
}

export const tty = Boolean(process.stdin.isTTY);
export const interactive = tty && !flags.yes;

async function prompt(question: string) {
	const terminal = createInterface({ input: process.stdin, output: process.stdout });
	const cancellation = new AbortController();
	terminal.once('close', () => cancellation.abort());
	terminal.once('SIGINT', () => {
		terminal.close();
		process.exit(130);
	});
	try {
		return await terminal.question(`${question} `, { signal: cancellation.signal });
	} finally {
		terminal.close();
	}
}

export async function ask(question: string, options: { flag?: Flag; fallback?: string; required?: boolean } = {}) {
	const { flag, fallback, required } = options;
	const given = flag ? flags[flag] : undefined;
	let answer: string;
	if (typeof given === 'string') answer = given.trim();
	else if (interactive) answer = (await prompt(`${paint('cyan', question)}${fallback ? ` [${fallback}]` : ''}`)).trim() || fallback || '';
	else answer = fallback ?? '';
	if (!answer && required) {
		fail(`${question}: ${flag ? `pass --${flag}` : 'an answer is required'}${tty ? '' : ", since stdin isn't a terminal"}.`);
	}
	return answer;
}

export async function confirm(question: string, fallback: boolean) {
	if (!interactive) return fallback;
	const answer = (await prompt(`${paint('yellow', question)} [${fallback ? 'Y/n' : 'y/N'}]`)).trim().toLowerCase();
	return answer === '' ? fallback : answer === 'y' || answer === 'yes';
}

// Setup always sends the Access service token over HTTPS.
export function httpsUrl(input: string, flag: Flag, originOnly = false) {
	let url: URL | undefined;
	try {
		url = new URL(input.includes('://') ? input : `https://${input}`);
	} catch {
		// Report malformed URLs the same way as unsupported ones.
	}
	if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || (originOnly && url.pathname !== '/')) {
		fail(`Pass --${flag} with ${originOnly ? 'a hostname or HTTPS origin' : 'an HTTPS URL'} without credentials, a port, a query or a fragment.`);
	}
	return originOnly ? url.origin : `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

// Echo off in a terminal; otherwise the first line of stdin, so a secret can be piped in.
export async function readSecret(question: string, fallback?: string): Promise<string> {
	if (!tty) {
		const input = await text(process.stdin);
		return input.split(/\r?\n/)[0].trim() || fallback || '';
	}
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
		stdin.on('data', onData);
		process.stdout.write(`${paint('cyan', question)}${fallback ? ' [keep saved]' : ''} `);
		stdin.resume();
	});
	return value.trim() || fallback || '';
}

export function heading(title: string) {
	console.log(`\n${paint(['bold', 'cyan'], title)}`);
}

export function next(message: string) {
	console.log(`  ${paint('green', message)}`);
}

export function renderPlan(rows: [string, string][]) {
	heading('Review your setup');
	const width = Math.max(...rows.map(([label]) => label.length));
	for (const [label, value] of rows) {
		console.log(`  ${paint('cyan', label.padEnd(width))}  ${value}`);
	}
}

export function fail(message: string): never {
	console.error(`\n${paint(['bold', 'red'], 'Setup stopped')}  ${message}`);
	process.exit(1);
}

export async function chooseMode(previousMode?: string): Promise<Mode> {
	heading('Bucket Brigade setup');
	if (interactive && !flags.mode) {
		console.log('  new      Deploy to your Cloudflare account');
		console.log('  finish   Configure Access after using the Deploy button');
		console.log('  connect  Use the CLI with an existing deployment');
		console.log('\nPress Enter to accept a default shown in brackets.\n');
	}
	const mode = (await ask('Setup mode', {
		flag: 'mode',
		fallback: interactive || flags.yes ? (previousMode ?? 'new') : undefined,
		required: true,
	})).toLowerCase() as Mode;
	if (!MODES.includes(mode)) fail(`Unknown mode "${mode}". Use new, finish or connect.`);
	return mode;
}

export function showUrls(imageUrl: string, appUrl: string | undefined, settingsFile: string) {
	heading('Your Bucket Brigade URLs');
	next(`Public files  ${imageUrl}`);
	if (appUrl) next(`Dashboard     ${appUrl}`);
	console.log(`  Settings      ${settingsFile}`);
}
