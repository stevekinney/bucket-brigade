#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { extname } from "node:path";

const BUCKET = process.env.BUCKET_BRIGADE_BUCKET ?? "bucket-brigade";
const BASE_URL = process.env.BUCKET_BRIGADE_URL ?? "https://bucket-brigade.lost-gradient.workers.dev";

const paths = process.argv.slice(2);
if (paths.length === 0) {
	console.error("Usage: bun scripts/upload.ts <file> [file...]");
	process.exit(1);
}

for (const path of paths) {
	const file = Bun.file(path);
	if (!(await file.exists())) {
		console.error(`No such file: ${path}`);
		process.exit(1);
	}

	const hash = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex").slice(0, 16);
	const key = `${hash}${extname(path).toLowerCase()}`;
	const contentType = file.type.split(";")[0] || "application/octet-stream";

	const put = Bun.spawnSync(
		["cf", "r2", "objects", "put", key, "--bucket-name", BUCKET, "--file", path, "--content-type", contentType, "--quiet"],
		{ stdout: "ignore", stderr: "pipe" },
	);
	if (put.exitCode !== 0) {
		console.error(`Upload failed for ${path}:\n${put.stderr.toString()}`);
		process.exit(put.exitCode ?? 1);
	}

	console.log(`${BASE_URL}/${key}`);
}
