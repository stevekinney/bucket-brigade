# Bucket Brigade

One Cloudflare Worker (SvelteKit with `adapter-cloudflare`) that serves files from R2 at `/<key>`, counts views in D1, and serves a web app behind Cloudflare Access at `APP_URL`. `APP_URL` is a hostname of its own or a path such as `https://<worker>.<subdomain>.workers.dev/dashboard`, and the build turns its path into SvelteKit's base path. The `bb` CLI (`cli/`) runs on Node.js 24 and talks only to the app's `/api` routes with an Access service token. `README.md` has the full picture.

## Skills

- `.claude/skills/setup/SKILL.md`: `npm run setup` and its `new`, `finish` and `connect` modes, custom domains versus `workers.dev`, and verifying a new deployment.
- `.claude/skills/deploy/SKILL.md`: `npm run deploy`, post-deploy checks, rollback, and how Deploy-button deployments migrate.
- `.claude/skills/operate/SKILL.md`: sign-in policy, per-person service tokens, moving domains, `bb sync`, `wrangler tail`, and troubleshooting.

## Secrets

Never ask for, receive, read, or print a secret, and never `cat` or `source` an env file. Read a non-secret setting by grepping for its key. Anything that needs a secret or a browser login, such as `npx --no-install wrangler login`, `npx --no-install cf auth login`, `npm run setup`, or creating or rotating a service token, is the person's to run in their terminal or with Claude Code's `!` prefix.

## Deployments and env files

Each deployment's settings live in an env file: the repo-root `.env`, or the file `BUCKET_BRIGADE_ENV_FILE` names. The build layers its `BUCKET_BRIGADE_*` values over `wrangler.jsonc` into the gitignored `wrangler.local.json`. Default names resolve to `bucket-brigade`, which may be someone's live deployment, so confirm which env file is in play before running anything that touches Cloudflare. Pass `--name <worker>` to `wrangler` commands that take one, and never run a bare `wrangler deploy`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | The Worker at `http://localhost:5173` with local R2 and D1; Access is skipped |
| `npm run check` | Regenerates binding types and typechecks the app and the CLI |
| `npm test` | Runs the setup tests with the Node.js test runner |
| `npm run build` | Builds and writes `wrangler.local.json`; local files only |
| `npm run deploy` | Builds, applies D1 migrations, and deploys |
| `npm run migrate` | Applies D1 migrations to the env file's database |
| `npm run setup` | Interactive setup; the person runs it |
| `npm run bb -- <command>` | Runs `bb` from source |

Use Node.js 24 and npm. `npm run check`, `npm test`, and `npm run build` run in CI (`.github/workflows/check.yml`) and need no Cloudflare credentials.
