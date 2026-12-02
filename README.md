# Bucket Brigade

Bucket Brigade gives screenshots and screen recordings a permanent, shareable URL, and counts every time someone opens one. Files live in a Cloudflare R2 bucket, and a D1 database records each file and each view. Images can be resized with query parameters, and each resized copy is saved back to R2 the first time someone asks for it, so it's never computed twice.

It's one Cloudflare Worker and a CLI:

- **Worker:** a SvelteKit app in `src/`. At the web app's URL it serves the app, behind Cloudflare Access, for browsing, uploading, deleting, and reading view stats. Everywhere else it serves files at `/<key>` and records views.
- **`bb` CLI:** in `cli/`. It uploads, lists, and deletes from the terminal.

## Deploy your own

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/stevekinney/bucket-brigade)

You need a Cloudflare account with [Images](https://developers.cloudflare.com/images/) turned on for resizing. The web app also needs [Zero Trust](https://developers.cloudflare.com/cloudflare-one/) turned on, so Cloudflare Access can protect it. No domain is needed: without one, images are served from the Worker's `workers.dev` hostname and the app from `/dashboard` on that hostname.

There are two ways to deploy.

### With the setup script

Clone the repository, install, and run setup in your own terminal:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun run setup
```

Setup asks which of three modes to run, or takes `--mode`:

- **`new`:** deploys a Bucket Brigade of your own. It creates the R2 bucket, D1 database, Access application and service token, applies the migrations, and deploys. Without custom domains, images come from the Worker's `workers.dev` hostname and the app from `/dashboard` on it.
- **`finish`:** sets up a Worker that's already deployed, such as one from the Deploy button. It asks for the Worker's name, image URL and app URL, creates or reuses the Access application and service token, and sets the four [Worker variables](#worker-variables) on the Worker as secrets, which no later deploy overwrites. It doesn't redeploy. When the app lives under a path the Worker wasn't built with, it says so and explains how to rebuild.
- **`connect`:** points `bb` at a deployment someone else runs. It asks for the image URL, the app URL, and the service token's client ID and secret they gave you, saves them, and checks them with a request to the app's API.

In `new` mode it signs you in to Wrangler if needed and asks for:

- the Worker name, R2 bucket name and D1 database name
- a hostname for image links, or blank to use `workers.dev`
- a hostname for the web app, blank to use `/dashboard` on `workers.dev`, or `none` to skip the app
- the email address allowed to sign in

Before it changes anything in Cloudflare, setup prints the Worker, bucket, database and hostnames it's about to use, and whether the bucket and database are new or existing. Run it again at any time: it reuses whatever the env file already names. Anything else that already exists belongs to another deployment until you say otherwise, so setup asks before deploying over an existing Worker, binding to an existing bucket or database, or moving a hostname that's already a custom domain of another Worker. Without a terminal, or with `--yes`, it refuses instead. Each of those questions defaults to no.

Setup also guards the env file. When the file holds another mode's settings, such as a `new` deployment's when you run `connect`, setup asks before overwriting them, refuses without a terminal, and points you at `BUCKET_BRIGADE_ENV_FILE` to use a separate file.

Setting up Access uses the `cf` CLI, so sign it in first with `bunx cf auth login`. The Access application is named after the Worker, and the service token is named `<worker>-cli`. When the application already exists, setup turns any of its app-only policies into reusable policies, which keeps their IDs, then adds a reusable `bb CLI` policy for the token, reusing the one from an earlier run if there is one. It backs the application up to `.wrangler/access-application-<id>.json` first, and if the update drops a policy, it puts the previous policies back and stops.

Every question has a flag, and `--yes` accepts the default for anything not given, so setup can run without prompts:

| Flag | Answers |
| --- | --- |
| `--mode` | `new`, `finish` or `connect` |
| `--account-id` | the Cloudflare account, when Wrangler can use several |
| `--worker`, `--bucket`, `--database` | resource names |
| `--image-host` | the hostname for image links, blank or `workers.dev` for `workers.dev`; the image URL in `finish` and `connect` |
| `--app-host` | the app's hostname, blank for `workers.dev/dashboard`, or `none`; the app URL in `finish` and `connect` |
| `--email` | the email address the Access application allows |
| `--client-id` | the service token's client ID, in `connect` |

```sh
bun run setup -- --mode new --yes --account-id <account-id> --worker my-images --bucket my-images --database my-images --email you@example.com
```

Setup never takes a secret as a flag. In `connect` mode it reads the client secret with echo off, or from stdin when stdin isn't a terminal, so you can pipe it in. When stdin isn't a terminal, every other answer has to come from a flag or a default.

### With the Deploy to Cloudflare button

The button copies the repository into your GitHub account, creates the bucket and database, and deploys on every push. Its build runs `bun run build`, then `bun run deploy`, which applies any new D1 migrations before deploying. If you change the build's deploy command and it stops running migrations, run `bunx wrangler d1 migrations apply DB --remote` once, or set the deploy command back to `bun run deploy`.

Afterward, run `bun run setup -- --mode finish` from a clone to set up Access and the Worker variables. To do it by hand instead:

- Create a self-hosted Access application for the app's URL with an allow policy. With no domain, that's `<worker>.<subdomain>.workers.dev/dashboard`.
- Set the Worker variables in the next section.

Either way:

- When the app lives under a path, set `BUCKET_BRIGADE_APP_URL` to the same URL as `APP_URL` under the Worker's **Settings › Build › Build variables and secrets**, since SvelteKit bakes the base path into the build. Then retry the latest build. On Workers Builds, that build variable only sets the base path: the Worker's variables and domains stay as you set them in the dashboard.
- To use your own domains instead, add them under the Worker's **Domains & Routes**.

Until `APP_URL` and both Access values are set, the Worker serves files and refuses every request to the app.

### Worker variables

The Worker reads four values. They aren't in `wrangler.jsonc`, so redeploys never overwrite them. Set them as variables or secrets in the dashboard, or in the env file when you deploy with `bun run deploy`. `bun run setup -- --mode finish` sets them as secrets.

| Worker variable | `.env` name | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `BUCKET_BRIGADE_URL` | Origin for image links. Without it, the app links to its own hostname, which serves files too |
| `APP_URL` | `BUCKET_BRIGADE_APP_URL` | URL of the web app: a hostname of its own, or a hostname plus a path such as `/dashboard`. Only this URL serves the app |
| `ACCESS_TEAM_DOMAIN` | `BUCKET_BRIGADE_ACCESS_TEAM_DOMAIN` | Zero Trust team domain, such as `example.cloudflareaccess.com` |
| `ACCESS_AUD` | `BUCKET_BRIGADE_ACCESS_AUD` | The Access application's audience tag |

## The `bb` CLI

`bb` runs on Node 24 or later, or on Bun. Install it once from the project directory. `bun link` (or `npm link`) puts `bb` on your `PATH`, and you can then run it from anywhere:

```sh
bun install
bun link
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

- **Routing:** `src/hooks.server.ts` sends any request outside `APP_URL` to `src/lib/server/media.ts`, before SvelteKit routing or the Access check runs. Key-shaped paths (`/<16 hex characters>.<ext>`) go there on every hostname. The build sets SvelteKit's base path from `APP_URL`'s path, and the `reroute` hook in `src/hooks.ts` keeps SvelteKit from 404ing file paths outside that base before `handle` sees them. `bun run dev` always serves the app at the root.
- **Originals:** stored in R2 at `<hash>.<ext>`. They're served with their ETag and with support for Range requests.
- **Resized copies:** stored at `variants/<key>/<params>.<format>`, for example `variants/ac116eaace465637.png/w256-q85.webp`.
  - On a miss, the Worker resizes the original with the [Images binding](https://developers.cloudflare.com/images/optimization/binding/) and returns the result. It writes the result to R2 in the background.
  - The parameters are put in a fixed order with defaults filled in, so `?q=80&w=800` and `?w=800&q=80` resolve to the same object.
- **Database:** D1 has an `assets` table, with one row per original and a running `view_count`, and a `views` table with one row per view. The schema is in `migrations/`. The Worker writes views in the background, after the response has gone out.
- **API:** `/api/assets` lists and uploads, `/api/assets/<key>` returns an asset with its resized copies or deletes it, and `/api/sync` adds rows for originals that lack one. The app and `bb` both use it. Deleting removes the original, every resized copy, and the asset's D1 rows.

## Configuration

`bb` and `bun run deploy` read these from the environment, falling back to the project's env file wherever `bb` is run from. `bun run setup` reads and writes only the env file. The env file is `.env` unless `BUCKET_BRIGADE_ENV_FILE` names another one, relative to the project directory. When it does, the `BUCKET_BRIGADE_*` values come only from that file, because `bun run` loads `.env` into the environment on its own, and setup passes the file on to everything it runs.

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
| `BUCKET_BRIGADE_MODE` | setup, which records its last mode; the build, `bun run migrate` and so `bun run deploy` refuse to run from a `finish` or `connect` env file, since that deployment is deployed elsewhere | `new` |

`wrangler.jsonc` is the generic config the Deploy button uses. When any `BUCKET_BRIGADE_*` value is set, the build writes `wrangler.local.json`, which is that config plus the values above: account, names, IDs, custom domains, and Worker variables. The build deploys from that file, and `bun run migrate` applies migrations to the database it names. On Workers Builds, which sets `WORKERS_CI`, the generated file leaves out the Worker variables and custom domains. Without any values, a deploy uses `wrangler.jsonc` as is: a Worker, bucket and database named `bucket-brigade`, reused if they already exist in the account (Wrangler creates them otherwise).

Outside Workers Builds, the build refuses to run when the env file's `BUCKET_BRIGADE_MODE` is `finish` or `connect`, and when `BUCKET_BRIGADE_ENV_FILE` names a file that doesn't set `BUCKET_BRIGADE_WORKER`, `BUCKET_BRIGADE_BUCKET` and `BUCKET_BRIGADE_DATABASE`. A named env file therefore never falls back to the `bucket-brigade` names, which may be another deployment's. `bun run migrate` makes the same checks. `bun run dev` and `bun run check` skip them, since neither touches a deployment.

`bun run deploy` builds, applies D1 migrations, and deploys. On Workers Builds it skips the build, since the build command already ran. Wrangler needs its own `wrangler login`, separate from `cf`'s.

### Using `bb` on another machine

`bb` needs Node 24 or Bun, the CLI, and an env file with the two URLs and the service token:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun link
bun run setup -- --mode connect
```

`connect` asks for the image URL, the app URL, and the service token's client ID and secret, then checks them against the app's API. You can also copy the env file from the machine you set up on, or set `BUCKET_BRIGADE_URL`, `BUCKET_BRIGADE_APP_URL`, `BUCKET_BRIGADE_ACCESS_CLIENT_ID` and `BUCKET_BRIGADE_ACCESS_CLIENT_SECRET` in your shell. `bun link` points `bb` at this clone, so run it again if you move the directory. To give someone else access without sharing your token, create another service token in the Zero Trust dashboard and add it to the app's Access policy.

`bb open` and `bb ui` open a browser with `open` on macOS, `xdg-open` on Linux, and `start` on Windows.

## Development

```sh
bun run dev         # the Worker at http://localhost:5173, with local R2 and D1; Access is skipped
bun run check       # regenerate binding types, typecheck the app, and typecheck the CLI
bun run bb -- list  # run the CLI from source without linking it; point BUCKET_BRIGADE_APP_URL at the dev server to use local data
```

In development, key-shaped paths such as `/ac116eaace465637.png` serve files from the local bucket and everything else is the app. To put a file in the local bucket, run `bunx wrangler r2 object put <bucket>/<key> --local --file <path> --content-type <type>`.

Guidance for coding agents is in `AGENTS.md`, with skills for setting up, deploying and operating a deployment in `.claude/skills/`.

The `Check` workflow in `.github/workflows/check.yml` runs `bun run check` and `bun run build` on every push and pull request. Neither needs Cloudflare credentials.

## License

MIT. See `LICENSE`.
