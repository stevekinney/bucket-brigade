import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// This file runs in Node, but the root tsconfig only carries Workers types.
declare const process: { env: Record<string, string | undefined>; loadEnvFile(path?: string): void };

try {
	process.loadEnvFile();
} catch {}

const domain = process.env.BUCKET_BRIGADE_DOMAIN;

export default defineConfig({
	worker: {
		name: process.env.BUCKET_BRIGADE_WORKER ?? "bucket-brigade",
		compatibilityDate: "2026-11-04",
		entrypoint,
		// Links already shared on workers.dev keep working alongside the custom domain.
		workersDev: true,
		previewUrls: false,
		domains: domain ? [domain] : [],
		// Off so every view runs the Worker and gets counted.
		cache: { enabled: false },
		env: {
			BUCKET: bindings.r2({ name: process.env.BUCKET_BRIGADE_BUCKET ?? "bucket-brigade" }),
			DB: bindings.d1({ name: process.env.BUCKET_BRIGADE_DATABASE ?? "bucket-brigade" }),
			IMAGES: bindings.images(),
			APP_ORIGIN: bindings.text(process.env.BUCKET_BRIGADE_APP_URL ?? ""),
		},
	},
});
