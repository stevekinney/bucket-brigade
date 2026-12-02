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

Clone the repository, install, and run setup:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun run setup
```

It signs you in to Wrangler if needed and asks for:

- the Worker name
- a hostname for image links, or blank to use `workers.dev`
- a hostname for the web app, blank to use `/dashboard` on `workers.dev`, or `none` to skip the app
- the email address allowed to sign in

Then it does the rest:

- creates the R2 bucket and D1 database
- creates an Access application for the app's URL that allows only that email address
- writes everything to `.env`, applies the database migrations, and deploys

Run it again at any time. It reuses whatever already exists. Creating the Access application uses the `cf` CLI, so sign it in first with `bunx cf auth login`.

### With the Deploy to Cloudflare button

The button copies the repository into your GitHub account, creates the bucket and database, and deploys on every push. Afterward:

- Create a self-hosted Access application for the app's URL with an allow policy. With no domain, that's `<worker>.<subdomain>.workers.dev/dashboard`.
- Set the Worker variables in the next section.
- When the app lives under a path, also set `BUCKET_BRIGADE_APP_URL` to the same URL as a build variable under the Worker's **Settings › Build**, since SvelteKit bakes the base path into the build. Then retry the latest build.
- To use your own domains instead, add them under the Worker's **Domains & Routes**.

Until `APP_URL` and both Access values are set, the Worker serves files and refuses every request to the app.

### Worker variables

The Worker reads four values. They aren't in `wrangler.jsonc`, so redeploys never overwrite them. Set them as variables or secrets in the dashboard, or in `.env` when you deploy with `bun run deploy`.

| Worker variable | `.env` name | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `BUCKET_BRIGADE_URL` | Origin for image links. Without it, the app links to its own hostname, which serves files too |
| `APP_URL` | `BUCKET_BRIGADE_APP_URL` | URL of the web app: a hostname of its own, or a hostname plus a path such as `/dashboard`. Only this URL serves the app |
| `ACCESS_TEAM_DOMAIN` | `BUCKET_BRIGADE_ACCESS_TEAM_DOMAIN` | Zero Trust team domain, such as `example.cloudflareaccess.com` |
| `ACCESS_AUD` | `BUCKET_BRIGADE_ACCESS_AUD` | The Access application's audience tag |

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

`bb` reaches R2 and D1 through the `cf` CLI, so access to the files is exactly access to the Cloudflare account. Outside the Access-protected app, the Worker has no upload endpoint. After `bb` deletes an original from R2, the Worker's `DELETE /<key>` route removes its resized copies and D1 rows.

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
- **Deleting:** `DELETE /<key>` needs no credentials. It returns `409` while the original still exists in R2, so it can only clean up after an original that someone with account access already deleted. `bb` calls it over HTTPS, and the app calls the same cleanup function directly.

## Configuration

`bb`, `bun run deploy`, and `bun run setup` read these from the environment, falling back to the project's `.env` file wherever `bb` is run from. `bun run setup` writes the file.

| Variable | Used by | Default |
| --- | --- | --- |
| `BUCKET_BRIGADE_URL` | `bb`; deploy adds its hostname as a custom domain unless it's `workers.dev` | required by `bb` |
| `BUCKET_BRIGADE_APP_URL` | `bb ui`; the build takes the app's base path from it, and deploy adds its hostname as a custom domain unless it's `workers.dev` | none; no app |
| `BUCKET_BRIGADE_ACCOUNT_ID` | `bb`, deploy | required by `bb` |
| `BUCKET_BRIGADE_BUCKET` | `bb`, deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_DATABASE_ID` | `bb`, deploy | required by `bb` |
| `BUCKET_BRIGADE_DATABASE` | deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_WORKER` | deploy | `bucket-brigade` |
| `BUCKET_BRIGADE_ACCESS_TEAM_DOMAIN` | deploy | none; app refuses requests |
| `BUCKET_BRIGADE_ACCESS_AUD` | deploy | none; app refuses requests |
| `BUCKET_BRIGADE_PROFILE` | `bb` | `cf`'s active profile |
| `CLOUDFLARE_API_TOKEN` | `bb` | none; uses the `cf` login |

`wrangler.jsonc` is the generic config the Deploy button uses. When any `BUCKET_BRIGADE_*` value is set, the build writes `wrangler.local.json`, which is that config plus the values above: account, names, IDs, custom domains, and Worker variables. The build deploys from that file. Without a `.env`, a deploy uses `wrangler.jsonc` as is, and Wrangler creates a new bucket and database.

`bun run deploy` builds, applies D1 migrations, and deploys. Wrangler needs its own `wrangler login`, separate from `cf`'s.

### Using `bb` on another machine

`bb` only needs the CLI and a `.env` with the account, bucket, database, and URLs:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun link
```

Copy `.env` from the machine you set up on. `bun link` points `bb` at this clone, so run it again if you move the directory.

`bb` uses the `cf` CLI that `bun install` puts in `node_modules`, and always targets the account in `BUCKET_BRIGADE_ACCOUNT_ID`. Pick one way to give it access:

- **Sign in:** run `bunx cf auth login` with the account that owns the bucket. If this machine already has a `cf` login for a different account, create a separate profile with `cf auth create <name>` and set `BUCKET_BRIGADE_PROFILE=<name>`.
- **API token:** create an account API token with the *Workers R2 Storage: Edit* and *D1: Edit* permissions, scoped to this account, and set `CLOUDFLARE_API_TOKEN`.

`bb open` and `bb ui` open a browser with `open` on macOS, `xdg-open` on Linux, and `start` on Windows.

## Development

```sh
bun run dev         # the Worker at http://localhost:5173, with local R2 and D1; Access is skipped
bun run check       # regenerate binding types, typecheck the app, and typecheck the CLI
bun run bb -- list  # run the CLI from source without linking it
```

In development, key-shaped paths such as `/ac116eaace465637.png` serve files from the local bucket and everything else is the app. To put a file in the local bucket, run `bunx wrangler r2 object put <bucket>/<key> --local --file <path> --content-type <type>`.
