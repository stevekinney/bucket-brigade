# Bucket Brigade

Bucket Brigade gives screenshots and screen recordings a permanent, shareable URL, and counts every time someone opens one. Files live in a Cloudflare R2 bucket, and a D1 database records each file and each view. Images can be resized with query parameters, and each resized copy is saved back to R2 the first time someone asks for it, so it's never computed twice.

It's one Cloudflare Worker and a CLI:

- **Worker:** a SvelteKit app in `src/`. At the web app's URL it serves the app, behind Cloudflare Access, for browsing, uploading, deleting, and reading view stats. Everywhere else it serves files at `/<key>` and records views.
- **`bb` CLI:** in `cli/`. It uploads, lists, and deletes from the terminal.

## Deploy your own

Run the setup wizard to deploy from your terminal. Use the [Deploy to Cloudflare button](#with-the-deploy-to-cloudflare-button) if you want pushes to your own GitHub repository to trigger deployments.

### Before you start

- Install [Git](https://git-scm.com/downloads) and [Node.js 24](https://nodejs.org/en/download) (24.12 or later, with npm) on the machine where you’ll run setup.
- In your Cloudflare account, activate [R2](https://developers.cloudflare.com/r2/get-started/) and register a [`workers.dev` subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). The default setup serves files from the Worker’s hostname and puts the dashboard at `/dashboard`. You can use custom hostnames on a zone in the same Cloudflare account.
- Set up [Cloudflare Zero Trust](https://developers.cloudflare.com/cloudflare-one/) if you want the dashboard and CLI. The wizard can also deploy a files-only Worker. Enable [Cloudflare Images](https://developers.cloudflare.com/images/optimization/binding/) for image resizing.

### With the setup wizard

Run these commands in your terminal. The two login commands open your browser. You can skip `cf auth login` for a files-only deployment.

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
npm ci
npx --no-install wrangler login
npx --no-install cf auth login
npm run setup
```

Press Enter to pick `new`. Choose your Worker name and press Enter to use the same name for R2 and D1. Keep the default hostnames to use `workers.dev`, or enter separate custom hostnames for the public files and dashboard. For a dashboard, enter the email address allowed to sign in. The wizard shows you the resources it will use before it makes changes.

Use `finish` to configure an existing Worker, or `connect` to use the CLI with someone else’s deployment. Run `npm run setup -- --help` for flags and noninteractive usage. For another deployment from the same clone, set `BUCKET_BRIGADE_ENV_FILE=.env.another-deployment` on setup and subsequent commands so each deployment has its own settings.

### With the Deploy to Cloudflare button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/stevekinney/bucket-brigade)

The button copies the repository, provisions R2 and D1, and sets up Workers Builds. Set the build and deploy commands to `npm run build` and `npm run deploy` so changes apply D1 migrations before publishing. For an existing Workers Builds copy, update any saved Bun commands in Settings › Build when adopting this version. [Cloudflare’s Deploy button documentation](https://developers.cloudflare.com/workers/platform/deploy-buttons/) describes what gets provisioned.

After the first build succeeds, clone your copy, install, and sign in with both commands above. Run `npm run setup -- --mode finish` with the actual Worker name and public file origin from the dashboard. Accept the suggested `/dashboard` URL if you’re using `workers.dev`. If you chose custom domains, add them under the Worker’s Domains & Routes first.

For a dashboard URL with a path, set `BUCKET_BRIGADE_APP_URL` to that full URL in Settings › Build › Build variables and secrets, then retry the latest build. The build uses the path for dashboard routes and assets. The wizard configures runtime settings separately. Until the Access setup and path build are in place, you can expect dashboard verification to be pending. To wire Access by hand, create a [self-hosted Access application](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) for the dashboard URL and set the Worker variables below.

### Verify your deployment

For a dashboard deployment, open the dashboard URL printed by setup and sign in with the email you entered. Run `npm run bb -- list` from the clone. An empty list is expected on a new deployment. Upload a disposable screenshot, open its public link while signed out, and add `?w=640` if you enabled Images. Delete the screenshot when you’re done. Use the same `BUCKET_BRIGADE_ENV_FILE` throughout if you picked a separate settings file.

For a files-only deployment, upload a uniquely named test image to your bucket from the Cloudflare R2 dashboard. In a signed-out browser, open the public files URL printed by setup with `/<object-key>` appended. Once the image loads, delete the test object from R2.

### Setup prompt for a coding assistant

Copy this prompt into your assistant from a clone of Bucket Brigade.

```text
Help me deploy this Bucket Brigade repository to my Cloudflare account. Read README.md and .claude/skills/setup/SKILL.md first. Ask whether I’m creating a new Worker, finishing a Deploy to Cloudflare copy, or connecting the CLI to an existing deployment. Use workers.dev by default and ask before choosing custom domains.

Check that I have Node.js 24 and npm, an R2 subscription, and a workers.dev subdomain. For a dashboard, help me check Zero Trust and choose the email allowed to sign in. For image resizing, help me check Cloudflare Images.

Give me the exact commands for my selected mode and identify any dashboard steps I need to do. I will run the login and setup commands in my own terminal. Keep credentials in my terminal and Cloudflare account. Never ask me to share a token, a client secret, or an env file.

For an existing Deploy to Cloudflare copy with a dashboard path, walk me through setting BUCKET_BRIGADE_APP_URL in Workers Builds and retrying the build. Use the README verification steps for the deployment mode I chose. Report which checks passed and any step still pending.
```

### Worker variables

The Worker reads four values. They aren't in `wrangler.jsonc`, so redeploys never overwrite them. Set them as variables or secrets in the dashboard, or in the env file when you deploy with `npm run deploy`. `npm run setup -- --mode finish` sets them as secrets.

| Worker variable | `.env` name | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `BUCKET_BRIGADE_URL` | Origin for image links. Without it, the app links to its own hostname, which serves files too |
| `APP_URL` | `BUCKET_BRIGADE_APP_URL` | URL of the web app: a hostname of its own, or a hostname plus a path such as `/dashboard`. Only this URL serves the app |
| `ACCESS_TEAM_DOMAIN` | `BUCKET_BRIGADE_ACCESS_TEAM_DOMAIN` | Zero Trust team domain, such as `example.cloudflareaccess.com` |
| `ACCESS_AUD` | `BUCKET_BRIGADE_ACCESS_AUD` | The Access application's audience tag |

## The `bb` CLI

`bb` runs on Node.js 24. Install it once from the project directory. `npm link` puts `bb` on your `PATH`, and you can then run it from anywhere:

```sh
npm ci
npm link
```

| Command | What it does |
| --- | --- |
| `bb upload <file...>` | Uploads files, records them in D1, and prints a URL for each |
| `bb list` | Lists assets, newest first, with view counts and clickable URLs |
| `bb info <key\|url>` | Shows an asset's type, size, upload time, views, and saved resized copies |
| `bb url <key\|url>` | Prints an asset's URL, optionally resized |
| `bb open <key\|url>` | Opens an asset in the browser |
| `bb delete <key\|url...>` | Deletes assets, every resized copy, and their view history |
| `bb ui` | Opens the web app |
| `bb sync` | Adds D1 rows for files in R2 that lack one, and reports rows whose file is gone |

```sh
bb upload screenshot.png recording.mp4
# https://images.example.com/ac116eaace465637.png
# https://images.example.com/2b6429c9e34e912f.mp4

bb url ac116eaace465637.png --width 1000
# width 1000 snaps to 1280
# https://images.example.com/ac116eaace465637.png?w=1280

bb upload screenshot.png --width 1280 --markdown
# [![screenshot](…/ac116eaace465637.png?w=1280)](…/ac116eaace465637.png)
```

The resize flags, `--width`, `--height`, `--fit`, `--quality`, and `--format`, work with `upload`, `url`, and `open`. They map onto the query parameters described below.

- `list` takes `--limit`, `--type image|video`, and `--json`.
- `info` and `upload` also take `--json`.
- `upload` and `url` take `--markdown`, which prints an image embed that links to the full-size original.
- `delete` asks for confirmation. Without a terminal it refuses to run unless you pass `--yes`.

Run `bb --help` for the full list.

Each file's key is the first 16 hex characters of its SHA-256 hash, plus its extension. Uploading the same file twice returns the same URL. A URL only ever points to one set of bytes, so there's no update command: upload the new file to get a new URL.

`bb` talks to the web app's API at `APP_URL`, signing in to Access with a service token instead of a browser. It can do exactly what the app can do and nothing else in the Cloudflare account, and you can revoke the token in the Zero Trust dashboard. Outside the Access-protected app, the Worker only serves files: it has no upload or delete endpoint.

Uploads go through the Worker, so a single file can be at most 100 MB on the Workers Free and Pro plans.

## The web app

The app answers only at `APP_URL`, which a Cloudflare Access application protects. The app also verifies the Access token (`Cf-Access-Jwt-Assertion`) against the team's signing keys, so a request that somehow skipped Access still gets a 403. When `APP_URL` has a path, such as `https://bucket-brigade.example.workers.dev/dashboard`, the same hostname serves files everywhere outside that path, and the Access application covers only the path.

- **Gallery:** every asset appears newest first, 48 at a time, with view counts. Images show as 640px thumbnails, and videos play on hover. The buttons at the top filter by images or videos.
- **Copying:** each card has buttons that copy the link or a Markdown embed, at the width chosen in the link-width menu. The app remembers that width between visits.
- **Uploading:** use the Upload button, drop files anywhere on the page, or paste a screenshot with Cmd+V. New uploads are highlighted.
- **Deleting:** use a card's trash button, or check several cards and use the bar at the bottom. Every delete asks for confirmation, and removes the file from R2 and its rows from D1.
- **Detail page:** click a card to see its metadata, total views, views per day for the last 30 days, top referrers, top countries, and the 100 most recent views with location, network, and user agent.

The app's own thumbnails don't count as views, because views with the app as the referrer are skipped.

## Resizing images

Add query parameters to any PNG, JPEG, WebP, AVIF, or GIF URL:

| Parameter | Values | Notes |
| --- | --- | --- |
| `w` / `width` | pixels | Rounded up to the next size in the list below |
| `h` / `height` | pixels | Rounded up the same way |
| `fit` | `scale-down`, `contain`, `cover`, `crop`, `pad` | Unknown values are ignored |
| `q` / `quality` | 10–100 | Rounded to the nearest 5, default 85 |
| `format` / `f` | `webp`, `avif`, `jpeg`, `png` | Default `webp` |

Widths and heights snap up to 64, 128, 256, 320, 480, 640, 800, 960, 1280, 1600, 1920, 2560, 3200, or 3840. The URLs are public, so this list caps how many resized copies anyone can create (each one costs a transform and storage), and URLs that ask for nearly the same size share one copy.

```markdown
[![Alt text](https://images.example.com/ac116eaace465637.png?w=1280)](https://images.example.com/ac116eaace465637.png)
```

Videos and other files ignore these parameters and return the original. They support HTTP Range requests, so browsers can seek in a video.

## View tracking

Every GET counts as a view, whether it's for the original or a resized copy. A Range request counts only when it starts at byte 0, so seeking through a video doesn't inflate the count. Each view records:

- the time, and which size was requested
- the host, referrer, and user agent
- the country, region, city, timezone, and approximate coordinates
- the Cloudflare data center, the network's ASN, and the network operator's name

To make every request reach the Worker, Workers Cache is off and responses carry `Cache-Control: public, no-cache` with an ETag. A browser that already has the file revalidates it and gets a 304, which still counts.

> [!NOTE] GitHub proxies embedded images
> Images embedded in GitHub issues, PRs, and READMEs load through GitHub's Camo proxy. Those views record GitHub's servers as the location and user agent, and Camo caches images itself, so repeated views on GitHub can undercount.

## How it works

- **Routing:** `src/hooks.server.ts` sends any request outside `APP_URL` to `src/lib/server/media.ts`, before SvelteKit routing or the Access check runs. Key-shaped paths (`/<16 hex characters>.<ext>`) go there on every hostname. The build sets SvelteKit's base path from `APP_URL`'s path, and the `reroute` hook in `src/hooks.ts` keeps SvelteKit from 404ing file paths outside that base before `handle` sees them. `npm run dev` always serves the app at the root.
- **Originals:** stored in R2 at `<hash>.<ext>`. They're served with their ETag and with support for Range requests.
- **Resized copies:** stored at `variants/<key>/<params>.<format>`, for example `variants/ac116eaace465637.png/w256-q85.webp`.
  - On a miss, the Worker resizes the original with the [Images binding](https://developers.cloudflare.com/images/optimization/binding/) and returns the result. It writes the result to R2 in the background.
  - The parameters are put in a fixed order with defaults filled in, so `?q=80&w=800` and `?w=800&q=80` resolve to the same object.
- **Database:** D1 has an `assets` table, with one row per original and a running `view_count`, and a `views` table with one row per view. The schema is in `migrations/`. The Worker writes views in the background, after the response has gone out.
- **API:** `/api/assets` lists and uploads, `/api/assets/<key>` returns an asset with its resized copies or deletes it, and `/api/sync` adds rows for originals that lack one. The app and `bb` both use it. Deleting removes the original, every resized copy, and the asset's D1 rows.

## Configuration

`bb` and `npm run deploy` read these from the environment, falling back to the project's env file wherever `bb` is run from. `npm run setup` reads and writes only the env file. The env file is `.env` unless `BUCKET_BRIGADE_ENV_FILE` names another one, relative to the project directory. When it does, the `BUCKET_BRIGADE_*` values come only from that file, and setup passes the selected file on to everything it runs.

| Variable | Used by | Default |
| --- | --- | --- |
| `BUCKET_BRIGADE_ENV_FILE` | everything below, to pick the env file | `.env` |
| `BUCKET_BRIGADE_URL` | `bb`, for file links; deploy adds its hostname as a custom domain unless it's `workers.dev` | required by `bb` |
| `BUCKET_BRIGADE_APP_URL` | `bb`, for the API and `bb ui`; the build takes the app's base path from it, and deploy adds its hostname as a custom domain unless it's `workers.dev` | none; no app |
| `BUCKET_BRIGADE_ACCOUNT_ID` | deploy | Wrangler's account |
| `BUCKET_BRIGADE_BUCKET` | deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_DATABASE_ID` | deploy | created on first deploy |
| `BUCKET_BRIGADE_DATABASE` | deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_WORKER` | deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_ACCESS_TEAM_DOMAIN` | deploy | none; app refuses requests |
| `BUCKET_BRIGADE_ACCESS_AUD` | deploy | none; app refuses requests |
| `BUCKET_BRIGADE_ACCESS_CLIENT_ID` | `bb` | none; `bb` is refused by Access |
| `BUCKET_BRIGADE_ACCESS_CLIENT_SECRET` | `bb` | none; `bb` is refused by Access |
| `BUCKET_BRIGADE_ACCESS_TOKEN_ID` | setup, to find the token on later runs | none |
| `BUCKET_BRIGADE_MODE` | setup, which records its last mode; the build, `npm run migrate` and so `npm run deploy` refuse to run from a `finish` or `connect` env file, since that deployment is deployed elsewhere | `new` |

`wrangler.jsonc` is the generic config the Deploy button uses. When any `BUCKET_BRIGADE_*` value is set, the build writes `wrangler.local.json`, which is that config plus the values above: account, names, IDs, custom domains, and Worker variables. The build deploys from that file, and `npm run migrate` applies migrations to the database it names. On Workers Builds, which sets `WORKERS_CI`, the generated file leaves out the Worker variables and custom domains. Without any values, a deploy uses `wrangler.jsonc` as is: a Worker, bucket and database named `bucket-brigade`, reused if they already exist in the account (Wrangler creates them otherwise).

Outside Workers Builds, the build refuses to run when the env file's `BUCKET_BRIGADE_MODE` is `finish` or `connect`, and when `BUCKET_BRIGADE_ENV_FILE` names a file that doesn't set `BUCKET_BRIGADE_WORKER`, `BUCKET_BRIGADE_BUCKET` and `BUCKET_BRIGADE_DATABASE`. A named env file therefore never falls back to the `bucket-brigade` names, which may be another deployment's. `npm run migrate` makes the same checks. `npm run dev` and `npm run check` skip them, since neither touches a deployment.

`npm run deploy` builds, applies D1 migrations, and deploys. On Workers Builds it skips the build, since the build command already ran. Wrangler needs its own `wrangler login`, separate from `cf`'s.

### Using `bb` on another machine

`bb` needs Node.js 24, the CLI, and an env file with the two URLs and the service token:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
npm ci
npm link
npm run setup -- --mode connect
```

`connect` asks for the image URL, the app URL, and the service token's client ID and secret, then checks them against the app's API. You can also copy the env file from the machine you set up on, or set `BUCKET_BRIGADE_URL`, `BUCKET_BRIGADE_APP_URL`, `BUCKET_BRIGADE_ACCESS_CLIENT_ID` and `BUCKET_BRIGADE_ACCESS_CLIENT_SECRET` in your shell. `npm link` points `bb` at this clone, so run it again if you move the directory. To give someone else access without sharing your token, create another service token in the Zero Trust dashboard and add it to the app's Access policy.

`bb open` and `bb ui` open a browser with `open` on macOS, `xdg-open` on Linux, and `start` on Windows.

## Development

```sh
npm run dev         # the Worker at http://localhost:5173, with local R2 and D1; Access is skipped
npm run check       # regenerate binding types, typecheck the app, and typecheck the CLI
npm run bb -- list  # run the CLI from source without linking it; point BUCKET_BRIGADE_APP_URL at the dev server to use local data
```

In development, key-shaped paths such as `/ac116eaace465637.png` serve files from the local bucket and everything else is the app. To put a file in the local bucket, run `npx --no-install wrangler r2 object put <bucket>/<key> --local --file <path> --content-type <type>`.

Guidance for coding agents is in `AGENTS.md`, with skills for setting up, deploying and operating a deployment in `.claude/skills/`.

The `Check` workflow in `.github/workflows/check.yml` runs `npm run check`, `npm test`, and `npm run build` on every push and pull request. These commands need no Cloudflare credentials.

## License

MIT. See `LICENSE`.
