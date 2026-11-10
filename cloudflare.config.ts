import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// This file runs in Node, but the root tsconfig only carries Workers types.
declare const process: { env: Record<string, string | undefined>; loadEnvFile(path?: string): void };

try {
	process.loadEnvFile();
} catch {}

export default defineConfig({
	worker: {
		name: process.env.BUCKET_BRIGADE_WORKER ?? "bucket-brigade",
		compatibilityDate: "2026-11-04",
		entrypoint,
		workersDev: true,
		// Every key is content-addressed, so cached responses never go stale across deploys.
		cache: { enabled: true, crossVersionCache: true },
		env: {
			BUCKET: bindings.r2({ name: process.env.BUCKET_BRIGADE_BUCKET ?? "bucket-brigade" }),
			IMAGES: bindings.images(),
		},
	},
});
