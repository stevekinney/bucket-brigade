import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const setupScript = join(import.meta.dirname, 'setup.ts');

test('the setup wizard rejects an insecure app URL before asking for credentials', () => {
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
	try {
		const settingsFile = join(directory, 'settings');
		const result = spawnSync(process.execPath, [
			setupScript, '--mode', 'connect',
			'--image-host', 'files.example.com', '--app-host', 'http://dashboard.example.com',
		], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			stdio: ['ignore', 'pipe', 'pipe'],
			encoding: 'utf8',
		});

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Pass --app-host with an HTTPS URL/);
		assert.doesNotMatch(result.stderr, /\x1b/);
		assert.equal(existsSync(settingsFile), false);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('setup keeps one settings file tied to its Cloudflare account', () => {
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
	try {
		const settingsFile = join(directory, 'settings');
		const settings = 'BUCKET_BRIGADE_MODE=new\nBUCKET_BRIGADE_ACCOUNT_ID=original-account\n';
		writeFileSync(settingsFile, settings);

		const result = spawnSync(process.execPath, [setupScript, '--mode', 'new', '--account-id', 'another-account'], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			stdio: ['ignore', 'pipe', 'pipe'],
			encoding: 'utf8',
		});

		assert.equal(result.status, 1);
		assert.match(result.stderr, /Choose a different BUCKET_BRIGADE_ENV_FILE/);
		assert.equal(readFileSync(settingsFile, 'utf8'), settings);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

for (const { description, settings, flags, message } of [
	{
		description: 'a different dashboard in connect mode',
		settings: 'BUCKET_BRIGADE_MODE=connect\nBUCKET_BRIGADE_APP_URL=https://old.example.com/dashboard\n',
		flags: ['--mode', 'connect', '--image-host', 'files.example.com', '--app-host', 'new.example.com/dashboard'],
		message: 'for another dashboard URL',
	},
	{
		description: 'a dashboard when a saved client ID has no associated URL',
		settings: 'BUCKET_BRIGADE_MODE=connect\nBUCKET_BRIGADE_ACCESS_CLIENT_ID=old-client\n',
		flags: ['--mode', 'connect', '--image-host', 'files.example.com', '--app-host', 'new.example.com/dashboard'],
		message: 'for another dashboard URL',
	},
	{
		description: 'a different Worker in finish mode',
		settings: 'BUCKET_BRIGADE_MODE=finish\nBUCKET_BRIGADE_WORKER=original-worker\n',
		flags: ['--mode', 'finish', '--worker', 'another-worker', '--yes'],
		message: 'for another Worker',
	},
]) {
	test(`setup requires a separate settings file for ${description}`, () => {
		const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
		try {
			const settingsFile = join(directory, 'settings');
			writeFileSync(settingsFile, settings);
			const result = spawnSync(process.execPath, [setupScript, ...flags], {
				env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
				stdio: ['ignore', 'pipe', 'pipe'],
				encoding: 'utf8',
			});

			assert.equal(result.status, 1);
			assert.ok(result.stderr.includes(`Choose a different BUCKET_BRIGADE_ENV_FILE ${message}`));
			assert.equal(readFileSync(settingsFile, 'utf8'), settings);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
}

test('connect reads the first line of piped input without printing it', () => {
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
	try {
		const settingsFile = join(directory, 'settings');
		const appUrl = 'https://dashboard.example.test';
		const clientId = 'test-client';
		const credential = 'test-piped-value';
		const fetchStub = `
			globalThis.fetch = async (url, options) => {
				const headers = new Headers(options.headers);
				if (url !== ${JSON.stringify(`${appUrl}/api/assets`)}
					|| headers.get('CF-Access-Client-Id') !== ${JSON.stringify(clientId)}
					|| headers.get('CF-Access-Client-Secret') !== ${JSON.stringify(credential)}) {
					throw new Error('Unexpected verification request');
				}
				return Response.json([]);
			};
		`;
		const result = spawnSync(process.execPath, [
			'--import', `data:text/javascript,${encodeURIComponent(fetchStub)}`,
			setupScript, '--mode', 'connect', '--image-host', 'files.example.test', '--app-host', appUrl, '--client-id', clientId,
		], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			encoding: 'utf8',
			input: `${credential}\r\nignored second line\n`,
		});

		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /bb is connected/);
		assert.equal(result.stdout.includes(credential), false);
		assert.equal(result.stderr.includes(credential), false);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
