# Bucket Brigade

Bucket Brigade gives screenshots and screen recordings a permanent, shareable URL on `bucketbrigade.net`, and counts every time someone opens one. Files live in a Cloudflare R2 bucket, and a D1 database records each file and each view. A Worker serves the files, and images can be resized with query parameters. Each resized copy is saved back to R2 the first time someone asks for it, so it's never computed twice.

There are three pieces:

- **Image Worker:** in `src/`. It serves `bucketbrigade.net/<key>` and records views.
- **Web app:** in `app/`. It's a SvelteKit app at `app.bucketbrigade.net`, behind Cloudflare Access, for browsing, uploading, deleting, and reading view stats.
- **`bb` CLI:** in `cli/`. It does the same jobs from the terminal.

## The `bb` CLI

Install it once from the project directory. `bun link` puts `bb` on your `PATH`, and you can then run it from anywhere:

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
| `bb delete <key\|url...>` | Deletes assets, every resized copy, and their view history, and purges the edge cache |
| `bb ui` | Opens the web app |
| `bb sync` | Adds D1 rows for files in R2 that lack one, and reports rows whose file is gone |

```sh
bb upload screenshot.png recording.mp4
# https://bucketbrigade.net/ac116eaace465637.png
# https://bucketbrigade.net/2b6429c9e34e912f.mp4

bb url ac116eaace465637.png --width 1000
# width 1000 snaps to 1280
# https://bucketbrigade.net/ac116eaace465637.png?w=1280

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

`bb` reaches R2 and D1 through the `cf` CLI, so access to the files is exactly access to the Cloudflare account. The Worker has no upload endpoint and no secrets. After an original is deleted from R2, the Worker's `DELETE` route removes its resized copies and D1 rows and purges the edge cache.

## The web app

`app.bucketbrigade.net` is gated by a Cloudflare Access application named "Bucket Brigade", which allows only `hello@stevekinney.net`. The app also verifies the Access token (`Cf-Access-Jwt-Assertion`) against the team's signing keys, so a request that somehow skipped Access still gets a 403. Its `workers.dev` and preview URLs are turned off, so the custom domain is the only way in.

- **Gallery:** every asset appears newest first, 48 at a time, with view counts. Images show as 640px thumbnails, and videos play on hover. The buttons at the top filter by images or videos.
- **Copying:** each card has buttons that copy the link or a Markdown embed, at the width chosen in the link-width menu. The app remembers that width between visits.
- **Uploading:** use the Upload button, drop files anywhere on the page, or paste a screenshot with Cmd+V. New uploads are highlighted.
- **Deleting:** use a card's trash button, or check several cards and use the bar at the bottom. Every delete asks for confirmation, and removes the file from R2 and its rows from D1.
- **Detail page:** click a card to see its metadata, total views, views per day for the last 30 days, top referrers, top countries, and the 100 most recent views with location, network, and user agent.

The app's own thumbnails don't count as views. The image Worker skips any request whose referrer is the app.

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
[![Alt text](https://bucketbrigade.net/ac116eaace465637.png?w=1280)](https://bucketbrigade.net/ac116eaace465637.png)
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

- **Originals:** stored in R2 at `<hash>.<ext>`. They're served with their ETag and with support for Range requests.
- **Resized copies:** stored at `variants/<key>/<params>.<format>`, for example `variants/ac116eaace465637.png/w256-q85.webp`.
  - On a miss, the Worker resizes the original with the [Images binding](https://developers.cloudflare.com/images/optimization/binding/) and returns the result. It writes the result to R2 in the background.
  - The parameters are put in a fixed order with defaults filled in, so `?q=80&w=800` and `?w=800&q=80` resolve to the same object.
- **Database:** D1 has an `assets` table, with one row per original and a running `view_count`, and a `views` table with one row per view. The schema is in `migrations/`. The Worker writes views in the background, after the response has gone out.
- **Deleting:** `DELETE /<key>` on the image Worker needs no credentials. It returns `409` while the original still exists in R2, so it can only clean up after an original that someone with account access already deleted. The app reaches it through a service binding, and `bb` calls it over HTTPS.
- **Old links:** the Worker still answers on `bucket-brigade.lostgradient.workers.dev`, so links shared before the custom domain keep working.

## Setup

### Using `bb` on a new machine

The bucket, database, and Workers already exist, so another machine only needs the CLI:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun link
cp .env.example .env   # then edit it for your deployment
```

`bun link` points `bb` at this clone. If you move the directory, run it again.

`bb` uses the `cf` CLI that `bun install` puts in `node_modules`, and always targets the account in `BUCKET_BRIGADE_ACCOUNT_ID`, whichever account `cf` would otherwise use. Pick one way to give it access:

- **Sign in:** run `cf auth login` with the account that owns the bucket. If this machine already has a `cf` login for a different account, create a separate profile with `cf auth create <name>` and set `BUCKET_BRIGADE_PROFILE=<name>`.
- **API token:** create an account API token with the *Workers R2 Storage: Edit* and *D1: Edit* permissions, scoped to this account, and set `CLOUDFLARE_API_TOKEN`. This is the narrower option for a machine that shouldn't hold a full login.

If `cf` can't reach the account, `bb` says which account it tried and how to fix it.

`bb open` and `bb ui` open a browser with `open` on macOS, `xdg-open` on Linux, and `start` on Windows.

### Deploying

Apply new migrations before deploying code that depends on them:

```sh
cf d1 migrations apply <database-id>
```

The image Worker is configured in `cloudflare.config.ts` and deployed from the project root with the [`cf` CLI](https://developers.cloudflare.com/cf/). It reads `.env` for the bucket, database, custom domain, and app origin:

```sh
cf deploy
```

The web app is configured in `app/wrangler.jsonc` and deployed with Wrangler, which needs its own `wrangler login`:

```sh
cd app
bun run build
bunx wrangler deploy
```

`app/wrangler.jsonc` holds the Access team domain and the application's audience tag, `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. If the Access application is recreated, update the audience tag and redeploy. With either value empty, the app refuses every request.

### Configuration

`bb` and `cf deploy` read these environment variables. Anything not set in the environment comes from the project's `.env` file, wherever `bb` is run from. Start from the committed example:

```sh
cp .env.example .env
```

`url` and `open` only need `BUCKET_BRIGADE_URL`, and `ui` only needs `BUCKET_BRIGADE_APP_URL`. The other commands reach Cloudflare through `cf`.

| Variable | Used by | Default |
| --- | --- | --- |
| `BUCKET_BRIGADE_URL` | all commands | required |
| `BUCKET_BRIGADE_BUCKET` | `cf`-backed commands, `cf deploy` | required |
| `BUCKET_BRIGADE_ACCOUNT_ID` | `cf`-backed commands | required |
| `BUCKET_BRIGADE_DATABASE_ID` | `cf`-backed commands | required |
| `BUCKET_BRIGADE_APP_URL` | `bb ui`, `cf deploy` | required |
| `BUCKET_BRIGADE_DOMAIN` | `cf deploy` | none; `workers.dev` only |
| `BUCKET_BRIGADE_WORKER` | `cf deploy` | `bucket-brigade` |
| `BUCKET_BRIGADE_DATABASE` | `cf deploy` | `bucket-brigade` |
| `BUCKET_BRIGADE_PROFILE` | `cf`-backed commands | `cf`'s active profile |
| `CLOUDFLARE_API_TOKEN` | `cf`-backed commands | none; uses the `cf` login |

## Development

```sh
bun run dev         # local image Worker with simulated R2 and D1 at http://localhost:5173
bun run typecheck   # regenerate binding types and typecheck the Worker and the CLI
bun run bb -- list  # run the CLI from source without linking it

cd app
bun run dev         # local web app; Access is skipped in development
bun run check       # typecheck the app
```

To put a test file in the local bucket, run `cf r2 objects put <key> --bucket-name bucket-brigade --file <path> --content-type <type> --local --persist-to .cloudflare/state`.
