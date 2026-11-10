import { SIZES } from "../../src/shared.ts";
import { BASE_URL, listAssets } from "../store.ts";
import index from "./index.html";

export function serve(port: number) {
	return Bun.serve({
		port,
		hostname: "127.0.0.1",
		development: false,
		routes: {
			"/": index,
			"/api/assets": async () => Response.json({ baseUrl: BASE_URL, sizes: SIZES, assets: await listAssets() }),
		},
		fetch: () => new Response("Not found", { status: 404 }),
	});
}
