import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const setupScript = join(import.meta.dirname, 'setup.ts');

test('the setup wizard rejects an insecure app URL before asking for credentials', () => {
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
	try {
		const settingsFile = join(directory, 'settings');
		const result = Bun.spawnSync([
			process.execPath, setupScript, '--mode', 'connect',
			'--image-host', 'files.example.com', '--app-host', 'http://dashboard.example.com',
		], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			stdin: 'ignore',
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr.toString()).toContain('Pass --app-host with an HTTPS URL');
		expect(result.stderr.toString()).not.toContain('\x1b');
		expect(existsSync(settingsFile)).toBe(false);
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

		const result = Bun.spawnSync([process.execPath, setupScript, '--mode', 'new', '--account-id', 'another-account'], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			stdin: 'ignore',
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr.toString()).toContain('Choose a different BUCKET_BRIGADE_ENV_FILE');
		expect(readFileSync(settingsFile, 'utf8')).toBe(settings);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test.each([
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
])('setup requires a separate settings file for $description', ({ settings, flags, message }) => {
	const directory = mkdtempSync(join(tmpdir(), 'bucket-brigade-test-'));
	try {
		const settingsFile = join(directory, 'settings');
		writeFileSync(settingsFile, settings);
		const result = Bun.spawnSync([process.execPath, setupScript, ...flags], {
			env: { ...process.env, BUCKET_BRIGADE_ENV_FILE: settingsFile },
			stdin: 'ignore',
		});

		expect(result.exitCode).toBe(1);
		expect(result.stderr.toString()).toContain(`Choose a different BUCKET_BRIGADE_ENV_FILE ${message}`);
		expect(readFileSync(settingsFile, 'utf8')).toBe(settings);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
