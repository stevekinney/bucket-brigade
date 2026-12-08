---
name: deploy
description: Deploy Bucket Brigade with `npm run deploy`, run the post-deploy checks (image host, app URL, Access redirect, and a `bb` upload/info/delete round trip), roll back with `wrangler rollback`, and explain how Deploy-button (Workers Builds) deployments apply D1 migrations. Use when someone asks to deploy, ship, release, redeploy, smoke-test, verify, or roll back a Bucket Brigade deployment. Not for a first-time deployment (that's the `setup` skill) or ongoing changes to Access, tokens, or domains (that's the `operate` skill).
---

# Deploying Bucket Brigade

## Secrets and logins stay with the person

You never ask for, receive, read, or handle a secret. Never `cat`, `source`, or print an env file; read a non-secret value by grepping for its key, for example `grep -E '^BUCKET_BRIGADE_(WORKER|URL|APP_URL|MODE)=' .env`. Running `bb` is fine, because it reads the token from the env file itself and never prints it.

If Wrangler isn't signed in, hand `npx --no-install wrangler login` to the person to run in their terminal, or in Claude Code as `! npx --no-install wrangler login`. Don't work around a missing login with a token.

## Before deploying

- Confirm which deployment and env file this is. `npm run deploy` reads the repo-root `.env`, or the file `BUCKET_BRIGADE_ENV_FILE` names. Deploy only when the person asked for this deployment.
- Check `BUCKET_BRIGADE_MODE` in that file. The build, `npm run migrate` and so `npm run deploy` refuse to run from a `finish` or `connect` env file, or from a `BUCKET_BRIGADE_ENV_FILE` that doesn't set the Worker, bucket and database names. Those deployments ship from their own repository through Workers Builds, so push there instead.
- Never run a bare `wrangler deploy`. It deploys whatever `wrangler.local.json` the last build wrote, which may belong to a different env file.

## Deploy

```sh
npm run deploy
```

It builds, applies D1 migrations with `npm run migrate`, and runs `wrangler deploy`. A failed build or migration stops the chain before anything deploys. The build layers the env file's `BUCKET_BRIGADE_*` values over `wrangler.jsonc` into the gitignored `wrangler.local.json`. That file sets the account, names, database ID, custom domains, and Worker variables, and it gives the build `APP_URL`'s path as SvelteKit's base path. `npm run migrate` points `wrangler d1 migrations apply DB --remote` at that same file, because `wrangler d1` doesn't follow the deploy config redirect.

## Post-deploy checks

Read `BUCKET_BRIGADE_URL` and `BUCKET_BRIGADE_APP_URL` from the env file by key, as above. Below, `$IMAGE_URL` stands for the first and `$APP_URL` for the second; substitute the literal values if shell variables don't persist between your commands. Then create a throwaway image that no one else could have uploaded. Keys are content hashes, so `bb delete` removes whatever file has those bytes; the random colour and UUID make sure that's only this one:

```sh
SMOKE="$(mktemp -d)/bb-smoke.png"
echo "$SMOKE"
SMOKE="$SMOKE" node --input-type=module -e '
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
const size = 1024, rgb = crypto.getRandomValues(new Uint8Array(3)), row = Buffer.alloc(size * 3 + 1);
for (let x = 0; x < size; x++) row.set(rgb, 1 + x * 3);
const chunk = (type, data) => {
	const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
	out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
	return out;
};
const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
writeFileSync(process.env.SMOKE, Buffer.concat([
	Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
	chunk("tEXt", Buffer.from(`Comment\0bb-smoke ${crypto.randomUUID()}`)),
	chunk("IDAT", deflateSync(Buffer.concat(Array(size).fill(row)))), chunk("IEND", Buffer.alloc(0)),
]));
'
```

Use the printed path in place of `$SMOKE` if shell state doesn't carry over to the next command. `file "$SMOKE"` should report a 1024 × 1024 PNG.

Next, upload it and note the key:

```sh
npm run bb -- upload "$SMOKE" --json
```

Then check the image host, where `<key>` is the key from the upload:

```sh
curl -s -o /dev/null -w '%{http_code}\n' "$IMAGE_URL/<key>"          # 200
curl -s -o /dev/null -w '%{http_code}\n' "$IMAGE_URL/<key>?w=640"    # 200, resized through the Images binding
curl -s -o /dev/null -w '%{http_code}\n' "$IMAGE_URL/"               # 404: everything off the app URL serves files
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "$APP_URL"  # 302 to <team>.cloudflareaccess.com
```

The `/` check holds whether the app has its own hostname or lives at `/dashboard` on `workers.dev`. The resized request also writes a copy to R2 in the background.

After that, read the asset back through the API and delete it:

```sh
npm run bb -- info <key>          # type, size, views (the two GETs above count), and the w640 copy once its background write lands
npm run bb -- delete <key> --yes  # removes the original, every resized copy and its view rows
npm run bb -- info <key>          # fails with "No asset named <key>"
```

A failure in the `bb` steps with status 302, 401 or 403 is an Access problem; see the troubleshooting table in the `operate` skill. If the original returns 200 but `?w=640` doesn't, the Images binding is the suspect: check that Images is turned on for the account, and watch the request with `wrangler tail` (see the `operate` skill).

## Roll back

Wrangler commands that take `--name` don't read the env file's account. When Wrangler can use several accounts, prefix them with `CLOUDFLARE_ACCOUNT_ID=<id>`, using `BUCKET_BRIGADE_ACCOUNT_ID` from the env file.

Rolling back changes the live Worker, so confirm with the person first. Always pass `--name`. Without it, Wrangler falls back to the name in `wrangler.jsonc`, which may be a different deployment's Worker:

```sh
npx --no-install wrangler versions list --name <worker>
npx --no-install wrangler rollback <version-id> --name <worker> --message "<reason>"
```

A rollback restores code, not data. D1 migrations already applied stay applied, so the older version has to work with the newer schema. If it can't, fix forward with a new deploy instead.

## Deploy-button deployments and migrations

The Deploy to Cloudflare button doesn't apply D1 migrations itself. It creates the bucket and database, and Workers Builds runs the build and deploy commands on every push to the person's copy of the repository. Those commands are pre-filled from `package.json`:

- **Build command, `npm run build`:** builds once.
- **Deploy command, `npm run deploy`:** sees `WORKERS_CI`, skips the build, runs `npm run migrate`, then `wrangler deploy`. Each push applies new migrations before new code goes live.

To deploy one of these, push to its repository and watch the build in the dashboard. If someone changed the deploy command and migrations stopped running, the person can set it back to `npm run deploy`, or apply them once with `npx --no-install wrangler d1 migrations apply DB --remote` from a clone of that repository.

When the app lives under a path such as `/dashboard`, the build needs `BUCKET_BRIGADE_APP_URL` as a build variable (Settings › Build › Build variables and secrets), set to the same URL as the Worker's `APP_URL`. Without it, the build has an empty base path. On Workers Builds, that variable sets only the base path: the generated config leaves out Worker variables and custom domains, so the dashboard values stay.
