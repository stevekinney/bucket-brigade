---
name: operate
description: Run a Bucket Brigade deployment day to day—change who can sign in to the web app, issue or revoke a service token so another person can use `bb`, move from `workers.dev` to a custom domain, reconcile R2 and D1 with `bb sync`, watch live requests with `wrangler tail`, and troubleshoot (Access 302/401/403 to `bb`, audience-mismatch 403, SvelteKit CSRF 403, "module is not defined" from Cinder in dev, the 100 MB upload limit). Use when someone asks to add or remove a user, share `bb` with a teammate, revoke access, change domains, fix missing or orphaned rows, read logs, or debug a failing `bb` command or app request. Not for first-time setup (that's the `setup` skill) or shipping new code (that's the `deploy` skill).
---

# Operating Bucket Brigade

## Secrets and logins stay with the person

You never ask for, receive, read, or handle a secret: no service-token client secret, no API token. Never `cat`, `source`, or print an env file; read one non-secret value by grepping for its key, for example `grep -E '^BUCKET_BRIGADE_(WORKER|URL|APP_URL|ACCESS_AUD|MODE)=' .env`. Running `bb` is fine, because it reads the token itself and never prints it.

The person runs these themselves, in their terminal or in Claude Code with the `!` prefix:

- `npx --no-install wrangler login` and `npx --no-install cf auth login`
- `npm run setup`, and always `--mode connect`, which reads a client secret
- creating or rotating a service token, in the dashboard or with `cf zero-trust access service-tokens create` or `rotate`, because the secret is printed then and only then

Read-only `cf` and `wrangler` commands, such as `cf zero-trust access applications list` or `wrangler secret list`, are fine to run. Anything that changes Cloudflare needs the person's go-ahead, and always pass the Worker's name explicitly (`--name <worker>`). Without it, Wrangler falls back to the name in `wrangler.jsonc`, which may be a different deployment. Those commands don't read the env file's account either, so when Wrangler can use several accounts, prefix them with `CLOUDFLARE_ACCOUNT_ID=<id>` from `BUCKET_BRIGADE_ACCOUNT_ID`.

## Change who can sign in

Rerunning setup doesn't change this: `--email` is used only when setup creates the Access application. The person edits the policy in the Zero Trust dashboard under Access › Applications › `<worker>` › Policies:

- **Add someone:** add their email to the include rule of the `Allow <email>` policy, or switch the rule to an email domain or an identity-provider group.
- **Remove someone:** take them out of that include rule. Their existing session lasts until it expires (setup sets 720 hours), so also revoke their session under the Access application or the user's entry in Zero Trust.

Leave the `bb CLI` Service Auth policy alone; it's what lets `bb` in. Don't hand-roll an `applications update` call: it's a full replace, and a policy left out of the body is deleted.

## Issue or revoke a service token for another person

Each person gets their own token, so one can be revoked without breaking the others. Never share or rotate `<worker>-cli`, which is the owner's.

To issue one, the person does all of this in the Zero Trust dashboard:

- Under Access › Service auth › Service Tokens, create a token named `<worker>-<who>` and copy the client ID and secret, which are shown only once.
- Under Access › Applications › `<worker>` › Policies, add the token to the `bb CLI` policy's include rule, or add a policy with the Service Auth action that includes it.
- Send the image URL, the app URL, the client ID and the secret to the other person directly, never through you.

Then the other person, on their machine, runs `npm ci`, `npm link`, and `npm run setup -- --mode connect` in a clone. Connect saves the values and checks them against `/api/assets`. To revoke a token, the person deletes it under Service Tokens and removes it from the policy. `npx --no-install cf zero-trust access service-tokens list` shows names and client IDs, never secrets, if you need to find which token is which.

## Move from `workers.dev` to a custom domain

The hostnames must be on a zone in the same Cloudflare account. Old image links on `workers.dev` keep working after the move, because key paths are served on every hostname and `workers_dev` stays on. New links use the new origin, and the old `/dashboard` path stops serving the app.

For a deployment made with `--mode new`, have the person rerun setup with the same names and the new hosts:

```sh
npm run setup -- --mode new --worker <worker> --bucket <bucket> --database <database> --image-host images.example.com --app-host app.example.com --email <address>
```

It reuses the bucket and database and adds both hostnames as custom domains on deploy. Because no Access application covers the new app hostname, it creates one named `<worker>` for it, so `--email` is required. It saves the new audience tag and redeploys with an empty base path. Pass `--image-host workers.dev` to move only the app. The old Access application for `<worker>.<subdomain>.workers.dev/dashboard` stays in place until the person deletes it in Zero Trust. If a hostname is already a custom domain of another Worker, setup asks before moving it, and refuses without a terminal or with `--yes`, so run it in the person's terminal when a hostname is moving between Workers.

For a deployment made with `--mode finish`, which ships through Workers Builds, the person does these in order:

- Add the hostnames under the Worker's Settings › Domains & Routes. Workers Builds never adds them, because the generated config leaves out custom domains there.
- Change the `BUCKET_BRIGADE_APP_URL` build variable to the new app URL, or delete it when the app is at the root of its hostname, then retry the latest build. The old build still has `/dashboard` baked in as its base path.
- Rerun `npm run setup -- --mode finish --worker <worker> --image-host https://images.example.com --app-host https://app.example.com --email <address>`. It creates the Access application for the new hostname and sets the four Worker secrets to the new values.
- Delete the old `workers.dev/dashboard` Access application.

Either way, anyone using `connect` reruns it with the new URLs. Their token keeps working once it's in the new application's policy, which setup handles only for the owner's `<worker>-cli` token.

## Reconcile R2 and D1 with `bb sync`

```sh
npm run bb -- sync
```

It calls `POST /api/sync`, which adds an `assets` row for every top-level object in R2 that lacks one, skipping `variants/`. It also reports rows whose file is gone, without deleting them. Use it after files land in R2 without going through the app or `bb`, such as an upload from the dashboard or `wrangler r2 object put`. Synced rows have no original filename and take their content type from R2's metadata. To clear an orphaned row, run `npm run bb -- delete <key> --yes`, which removes the rows even when the file is already gone.

## Watch live requests with `wrangler tail`

```sh
npx --no-install wrangler tail --name <worker> --format json | jq -c '{status: .event.response.status, method: .event.request.method, url: .event.request.url, outcome, logs: [.logs[].message], exceptions}'
```

Add `--status error`, `--method POST` or `--search <text>` to narrow it. Filter through `jq` as above instead of reading raw output, because a tailed event can carry request headers, including the ones `bb` sends its token in. Never paste raw tail output anywhere. The Worker also has observability turned on, so recent logs are in the dashboard under the Worker's Logs.

## Troubleshooting

`bb` reports any 301, 302, 401 or 403 as "The web app refused the request (<status>)" without the body. The status tells you where the refusal came from.

| Symptom | Cause | Fix |
| --- | --- | --- |
| `bb` refused with 302 | Access redirected to its login page: the env file has no token, or the token isn't in the application's policy, or it was deleted. Applications that setup created answer 401 instead | Check the keys exist with `grep -c '^BUCKET_BRIGADE_ACCESS_CLIENT_' <env file>` (expect 2). Have the person confirm the token is in the `bb CLI` policy, or rerun `--mode connect` with a token that is |
| `bb` refused with 401 | Access refused the service token on an application with `service_auth_401_redirect` | Same as 302 |
| `bb` refused with 403, or the browser shows a plain "Sign in through Cloudflare Access" page after a successful login | Access let the request in, but the Worker's own check of `Cf-Access-Jwt-Assertion` failed: `ACCESS_AUD` doesn't match the application (often after it was recreated or a new one was made for a new domain), `ACCESS_TEAM_DOMAIN` is wrong, or either is unset | Compare the application's `aud` from `npx --no-install cf zero-trust access applications list` with `BUCKET_BRIGADE_ACCESS_AUD`, then check the Worker's copy: on a `new` deployment the four values are plain variables taken from the env file (`BUCKET_BRIGADE_ACCESS_*`), and on a `finish` deployment they're secrets, whose names `npx --no-install wrangler secret list --name <worker>` lists. For a `new` deployment, update the env file through setup and run `npm run deploy`. For a `finish` deployment, rerun `--mode finish` |
| 403 "Cross-site POST form submissions are forbidden" (or DELETE) | SvelteKit's CSRF check: a form or multipart POST, or a bodyless DELETE, whose `Origin` isn't the app's own origin. `curl` and scripts send no `Origin` | Send `Origin: <APP_URL's origin>`, as `cli/store.ts` does. Don't turn off the check. It never fires under `npm run dev` |
| "module is not defined" in the browser under `npm run dev` | Cinder ships `.svelte.ts` source, so it's excluded from Vite's dependency optimizer, and its CommonJS dependencies must be pre-bundled through the `include` list that `vite.config.ts` builds from Cinder's `package.json` | Restart with `npm run dev -- --force` to rebuild the optimizer cache, usually needed after upgrading Cinder. If a dependency is still unbundled, check whether `vite.config.ts` filters it out or misses it because it's nested deeper |
| `bb upload` fails with 413 on a large file | Uploads pass through the Worker, and Workers Free and Pro cap a request body at 100 MB | Make the file smaller (trim or re-encode the video). Otherwise the person uploads it straight to R2 with `npx --no-install wrangler r2 object put <bucket>/<key> --remote --file <path> --content-type <type>`, where `<key>` is the first 16 hex characters of its SHA-256 plus its lowercase extension, and then runs `bb sync` |
| `npm run deploy` or `npm run migrate` exits saying the env file is "deployed elsewhere" | The env file came from `--mode finish` or `connect` | That deployment ships from its own repository through Workers Builds; push there |
