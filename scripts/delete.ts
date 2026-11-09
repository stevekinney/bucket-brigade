#!/usr/bin/env bun
const BASE_URL = process.env.BUCKET_BRIGADE_URL ?? "https://bucket-brigade.lost-gradient.workers.dev";
const TOKEN = process.env.BUCKET_BRIGADE_DELETE_TOKEN;

const targets = process.argv.slice(2);
if (targets.length === 0 || !TOKEN) {
	console.error("Usage: bun scripts/delete.ts <url-or-key> [url-or-key...] (needs BUCKET_BRIGADE_DELETE_TOKEN in .env)");
	process.exit(1);
}

for (const target of targets) {
	const key = new URL(target, `${BASE_URL}/`).pathname.slice(1);
	const response = await fetch(`${BASE_URL}/${key}`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${TOKEN}` },
	});
	console.log(`${response.status} ${key}: ${await response.text()}`);
	if (!response.ok) process.exitCode = 1;
}
