---
name: setup
description: Set up a Bucket Brigade deployment with `npm run setup`—deploy a new one (`new`), finish one that's already deployed such as a Deploy-button copy (`finish`), or point `bb` at someone else's (`connect`)—then verify it. Use when someone asks to set up, install, stand up, or configure Bucket Brigade, connect `bb` to a deployment, or pick between a custom domain and `workers.dev`. Not for redeploying an existing deployment (that's the `deploy` skill) or day-two changes like adding a user or moving domains (that's the `operate` skill).
---

# Setting up Bucket Brigade

Bucket Brigade is one Cloudflare Worker that serves files from R2 at `/<key>`, counts views in D1, and serves a web app behind Cloudflare Access at `APP_URL`. The `bb` CLI talks only to the app's `/api` routes with an Access service token. `npm run setup` (`scripts/setup.ts`) creates and wires all of it.

## Secrets and logins stay with the person

You never ask for, receive, read, or handle a secret: no service-token client secret, no API token, no pasted credential. Never `cat`, `source`, or print an env file; to learn a non-secret value, grep for that key by name (for example `grep -E '^BUCKET_BRIGADE_(WORKER|URL|APP_URL)=' .env`).

Hand these to the person to run in their own terminal, or in Claude Code with the `!` prefix, because they open a browser or prompt for a secret:

- `npx --no-install wrangler login`
- `npx --no-install cf auth login`
- `npm run setup` in any mode that might prompt, and always `--mode connect`, which reads the client secret

Never run setup yourself, in any mode: `new` and `finish` create a service token and write its secret, and `connect` reads one. Your job is to work out the exact command, with every flag spelled out, and hand it over.

## Protect existing deployments

The repo-root `.env` is whatever deployment this checkout already belongs to, and every default name (`bucket-brigade` for the Worker, bucket and database) is the one in `wrangler.jsonc`. Before running anything:

- Ask which env file is in play. For a second deployment from the same checkout, set `BUCKET_BRIGADE_ENV_FILE` (relative to the repo root) so the run reads and writes only that file. When it's set, `BUCKET_BRIGADE_*` values come only from that file, even if the same names are exported in your shell.
- Spell out `--worker`, `--bucket` and `--database` in every mode. `finish` also falls back to `bucket-brigade` for the Worker.
- A setup run in a shared checkout rewrites `wrangler.local.json` and the build output. Tell the person to rebuild (`npm run deploy` does) before deploying the other deployment from that checkout.

## Prerequisites

- A Cloudflare account with [Images](https://developers.cloudflare.com/images/) turned on, which resizing needs.
- [Zero Trust](https://developers.cloudflare.com/cloudflare-one/) turned on (the free plan is enough) unless the app is skipped with `--app-host none`. Setup reads the team domain from it and fails with instructions when it's off.
- Node.js 24.12 or later in the 24.x line and `npm ci` run in the clone.
- Wrangler signed in (`npx --no-install wrangler login`) and `cf` signed in (`npx --no-install cf auth login`). They're separate logins, and the person runs both.
- For `connect`: the image URL, the app URL and a service token's client ID and secret from whoever runs the deployment. The secret goes straight from them to the person, never through you.

## Custom domains or `workers.dev`

- **`workers.dev`:** no domain needed. Images come from `https://<worker>.<subdomain>.workers.dev`, and the app from `/dashboard` on the same hostname. Pass `--image-host workers.dev --app-host workers.dev`, or leave them blank at the prompts. The build bakes `/dashboard` in as SvelteKit's base path.
- **Custom domains:** pass hostnames on a zone in the same Cloudflare account, such as `--image-host images.example.com --app-host app.example.com`. The deploy adds them to the Worker as custom domains, and the app lives at the root of its hostname.
- **No app:** `--app-host none` serves files only. `bb` needs the app, so it won't work.

You can mix them, for example a custom image host with the app on `workers.dev/dashboard`. Moving later is covered in the `operate` skill.

## Pick a mode

- **`new`:** a deployment of their own. It creates the R2 bucket and D1 database, builds, applies migrations, and deploys. Then it creates the Access application named `<worker>` with an allow policy for `--email`, plus a service token named `<worker>-cli`, and redeploys with the final URLs and Access values. It asks before deploying over an existing Worker, binding to an existing bucket or database, or moving a hostname that's a custom domain of another Worker, when the env file isn't set up for them. Each question defaults to no, and without a terminal or with `--yes` setup refuses instead.
- **`finish`:** a Worker that's already deployed, usually from the Deploy to Cloudflare button. It checks the Worker exists, sets up the Access application and service token, and sets `PUBLIC_URL`, `APP_URL`, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` on the Worker as secrets. It never redeploys. If the app lives under a path the Worker wasn't built with, it prints how to fix that. The person adds `BUCKET_BRIGADE_APP_URL` under the Worker's Settings › Build › Build variables and secrets, then retries the latest build.
- **`connect`:** `bb` on a deployment someone else runs. It saves the two URLs and the token, then checks them with an authenticated `GET <APP_URL>/api/assets`. It exits 1 if that fails. It touches nothing in Cloudflare.

Setup records the mode as `BUCKET_BRIGADE_MODE`. The build, `npm run migrate` and so `npm run deploy` refuse to run from a `finish` or `connect` env file. When the env file holds another mode's settings, or a `new` deployment's database or token ID, setup asks before overwriting it and refuses without a terminal; point `BUCKET_BRIGADE_ENV_FILE` at a separate file instead.

## Flags

| Flag | Answers |
| --- | --- |
| `--mode` | `new`, `finish` or `connect` |
| `--account-id` | the account, required without a terminal when Wrangler can use several |
| `--worker`, `--bucket`, `--database` | resource names |
| `--image-host` | image hostname, or `workers.dev`, in `new`; the image URL in `finish` and `connect` |
| `--app-host` | app hostname, `workers.dev`, or `none` in `new`; the app URL in `finish` and `connect` |
| `--email` | the address the Access application allows, used only when it creates the application |
| `--client-id` | the service token's client ID, in `connect` |
| `-y`, `--yes` | accept defaults for anything not given, without prompting |

Without a terminal, setup never prompts. A missing required answer exits with a message naming the flag. Setup never takes a secret as a flag.

A new deployment on `workers.dev`, with every name spelled out, run by the person after both logins:

```sh
BUCKET_BRIGADE_ENV_FILE=.env.<name> npm run setup -- --mode new --yes --account-id <account-id> --worker <name> --bucket <name> --database <name> --image-host workers.dev --app-host workers.dev --email <address>
```

Finishing a Deploy-button Worker:

```sh
npm run setup -- --mode finish --worker <name> --image-host https://<name>.<subdomain>.workers.dev --app-host https://<name>.<subdomain>.workers.dev/dashboard --email <address>
```

Connecting `bb` to someone else's deployment, in the person's terminal so the secret prompt has echo off:

```sh
npm run setup -- --mode connect --image-host <image-url> --app-host <app-url> --client-id <client-id>
```

## What setup changes

- **Env file:** written with mode 0600. It holds the account, names, database ID, URLs, team domain, audience tag, token ID, and the token's client ID and secret.
- **Cloudflare, in `new`:** the bucket, the database, the Worker and its custom domains, the Access application and the service token.
- **Cloudflare, in `finish`:** the Access application and service token, plus four Worker secrets.
- **Existing Access application:** setup turns its app-only policies into reusable ones, which keeps their IDs, then adds a reusable `bb CLI` policy for the token, reusing one from an earlier run. It backs the application up to `.wrangler/access-application-<id>.json` first, and if the update drops a policy, it restores the previous policies and exits.
- **Existing token without a saved secret:** in a terminal, setup asks for the secret or offers to rotate the token. Rotating stops the old secret working. Under `--yes`, setup stops instead.

## Verify afterward

Setup ends by calling `/api/assets` with the token and printing `bb is connected` or the HTTP status it got. A new Access application can take a minute to apply. After that:

- Run `npm run bb -- list` (or `bb list` after `npm link`). An empty list is fine; an error naming status 302, 401 or 403 is the Access troubleshooting row in the `operate` skill.
- Run the post-deploy checks in the `deploy` skill: an original and `?w=640` on the image host, a 404 at `/` off the app URL, the Access login redirect on the app URL, and a `bb` upload, info and delete round trip.
- Ask the person to open the app URL in a browser and sign in with the allowed email.
