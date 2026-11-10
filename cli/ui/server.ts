import { SIZES } from "../../src/shared.ts";
import { config, deleteAsset, listAssets, toKey, uploadBlob } from "../store.ts";
import index from "./index.html";

// Requests run with your cf login, so only accept them from the gallery page itself.
// Checking Host blocks DNS rebinding; checking Origin blocks other sites posting to localhost.
function isFromGallery(request: Request, port: number) {
	const allowed = [`127.0.0.1:${port}`, `localhost:${port}`];
	const origin = request.headers.get("Origin");
	return allowed.includes(request.headers.get("Host") ?? "") && !!origin && allowed.includes(new URL(origin).host);
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs `task` over `items` with at most `limit` in flight, so a bulk action doesn't spawn dozens of `cf` processes at once. */
async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await task(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

export function serve(port: number) {
	return Bun.serve({
		port,
		hostname: "127.0.0.1",
		development: false,
		maxRequestBodySize: 1024 * 1024 * 1024,
		routes: {
			"/": index,
			"/api/assets": {
				GET: async () => Response.json({ baseUrl: config.baseUrl, sizes: SIZES, assets: await listAssets() }),

				POST: async (request) => {
					if (!isFromGallery(request, port)) return new Response("Forbidden", { status: 403 });
					const files = (await request.formData()).getAll("files").filter((file) => file instanceof File);
					const results = await pool(files, 4, async (file) => {
						try {
							return { name: file.name, ...(await uploadBlob(file, file.name || "upload")) };
						} catch (error) {
							return { name: file.name, error: errorMessage(error) };
						}
					});
					return Response.json({ results });
				},

				DELETE: async (request) => {
					if (!isFromGallery(request, port) || request.headers.get("Content-Type") !== "application/json") {
						return new Response("Forbidden", { status: 403 });
					}
					const { keys } = (await request.json()) as { keys: string[] };
					const results = await pool(keys, 4, async (input) => {
						try {
							const key = toKey(input);
							await deleteAsset(key);
							return { key };
						} catch (error) {
							return { key: input, error: errorMessage(error) };
						}
					});
					return Response.json({ results });
				},
			},
		},
		fetch: () => new Response("Not found", { status: 404 }),
	});
}
