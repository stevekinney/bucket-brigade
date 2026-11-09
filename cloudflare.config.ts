import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "bucket-brigade",
		compatibilityDate: "2026-11-04",
		entrypoint,
		workersDev: true,
		// Every key is content-addressed, so cached responses never go stale across deploys.
		cache: { enabled: true, crossVersionCache: true },
		env: {
			BUCKET: bindings.r2({ name: "bucket-brigade" }),
			IMAGES: bindings.images(),
			DELETE_TOKEN: bindings.secret(),
		},
	},
});
