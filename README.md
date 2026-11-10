# Bucket Brigade

Bucket Brigade gives screenshots and screen recordings a permanent, shareable URL. Files live in a Cloudflare R2 bucket, a Worker serves them from `workers.dev`, and images can be resized with query parameters. Each resized copy is saved back to R2 the first time someone asks for it, so it's never computed twice.

## The `bb` CLI

Install it once from the project directory. `bun link` puts `bb` on your `PATH`, and you can then run it from anywhere:

```sh
bun install
bun link
```

| Command | What it does |
| --- | --- |
| `bb upload <file...>` | Uploads files and prints a URL for each |
| `bb list` | Lists assets, newest first, with clickable URLs |
| `bb info <key\|url>` | Shows an asset's type, size, upload time, and saved resized copies |
| `bb url <key\|url>` | Prints an asset's URL, optionally resized |
| `bb open <key\|url>` | Opens an asset in the browser |
| `bb delete <key\|url...>` | Deletes assets and every resized copy, and purges them from the edge cache |
| `bb ui` | Opens a local gallery |

```sh
bb upload screenshot.png recording.mp4
# https://bucket-brigade.example.workers.dev/ac116eaace465637.png
# https://bucket-brigade.example.workers.dev/2b6429c9e34e912f.mp4

bb url ac116eaace465637.png --width 1000
# width 1000 snaps to 1280
# https://bucket-brigade.example.workers.dev/ac116eaace465637.png?w=1280

bb upload screenshot.png --width 1280 --markdown
# [![screenshot](…/ac116eaace465637.png?w=1280)](…/ac116eaace465637.png)
```

The resize flags, `--width`, `--height`, `--fit`, `--quality`, and `--format`, work with `upload`, `url`, and `open`. They map onto the query parameters described below.

- `list` takes `--limit`, `--type image|video`, and `--json`.
- `info` and `upload` also take `--json`.
- `upload` and `url` take `--markdown`, which prints an image embed that links to the full-size original.
- `delete` asks for confirmation. Without a terminal it refuses to run unless you pass `--yes`.

Run `bb --help` for the full list.

Each file's key is the first 16 hex characters of its SHA-256 hash, plus its extension. Uploading the same file twice returns the same URL. A URL can only ever point to one set of bytes, so every response is sent with `Cache-Control: public, max-age=31536000, immutable`, and there's no update command: upload the new file to get a new URL.

Uploading, listing, and deleting all run the `cf` CLI, so access to the bucket is exactly access to the Cloudflare account. The Worker has no upload endpoint and no secrets. After `cf` deletes an original, `bb` calls the Worker's `DELETE` route to remove its resized copies and purge the edge cache, because only the Worker can purge its own cache. Browsers that already downloaded a file keep their copy until it expires, which can take up to a year.

### Gallery

`bb ui` starts a local server with `Bun.serve` at `http://127.0.0.1:9182` and opens it (`--port` to change the port, `--no-open` to skip opening it).

- **Thumbnails:** every asset appears newest first, 48 at a time, with more loading as you scroll. Images show as 640px thumbnails, and videos play on hover.
- **Loading:** the gallery remembers the last listing in your browser and shows it immediately while it checks R2 for new uploads, then highlights anything added since.
- **Copying:** each image has a width dropdown, a link button that copies the URL, and a Markdown button that copies an embed.
- **Default width:** this setting sets every dropdown at once, and is remembered between visits.
- **Filtering:** the buttons at the top filter by images or videos.
- **Uploading:** use the Upload button, drop files anywhere on the page, or paste a screenshot with Cmd+V. New uploads are highlighted, and when you upload a single file its URL goes straight to your clipboard.
- **Deleting:** hover a card and use the trash button in its corner. To delete several at once, check the box in a card's corner, then use the bar at the bottom ("Select all" selects everything the current filter shows). Every delete asks for confirmation first.

The gallery server uploads and deletes with your `cf` login. It only accepts those requests from the gallery page itself, so other websites can't trigger them through `localhost`. It runs at most four `cf` operations at once.

The first time the gallery shows an image, the Worker has to create its 640px thumbnail. After that, the thumbnail comes from R2 or the edge cache.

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
[![Alt text](https://bucket-brigade.example.workers.dev/ac116eaace465637.png?w=1280)](https://bucket-brigade.example.workers.dev/ac116eaace465637.png)
```

Videos and other files ignore these parameters and return the original. They support HTTP Range requests, so browsers can seek in a video.

## How it works

- **Originals:** stored at `<hash>.<ext>`. They're served with their ETag (so a browser that already has the file gets a 304) and with support for Range requests.
- **Resized copies:** stored at `variants/<key>/<params>.<format>`, for example `variants/ac116eaace465637.png/w256-q85.webp`.
  - On a miss, the Worker resizes the original with the [Images binding](https://developers.cloudflare.com/images/optimization/binding/) and returns the result. It writes the result to R2 in the background.
  - The parameters are put in a fixed order with defaults filled in, so `?q=80&w=800` and `?w=800&q=80` resolve to the same object.
- **Caching:** the Worker has [Workers Cache](https://developers.cloudflare.com/workers/cache/) turned on, so repeat requests are served from the edge without running the Worker.
  - Every response carries a `Cache-Tag` of `asset-<key>`, and `DELETE` purges by that tag and by path prefix.
  - Cached copies are reused across deploys, which is safe because content never changes under a key.
- **Deleting:** `DELETE /<key>` needs no credentials. It returns `409` while the original still exists in R2, so it can only clean up after an original that someone with `cf` access already deleted.

## Setup

### Using `bb` on a new machine

The bucket and Worker already exist, so another machine only needs the CLI:

```sh
git clone https://github.com/stevekinney/bucket-brigade.git
cd bucket-brigade
bun install
bun link
cp .env.example .env   # then edit it for your deployment
```

`bun link` points `bb` at this clone. If you move the directory, run it again.

`bb` uploads, lists, and deletes through the `cf` CLI that `bun install` puts in `node_modules`, and always targets the account in `BUCKET_BRIGADE_ACCOUNT_ID`, whichever account `cf` would otherwise use. Pick one way to give it access:

- **Sign in:** run `cf auth login` with the account that owns the bucket. If this machine already has a `cf` login for a different account, create a separate profile with `cf auth create <name>` and set `BUCKET_BRIGADE_PROFILE=<name>`.
- **API token:** create an account API token with the *Workers R2 Storage: Edit* permission, scoped to this account, and set `CLOUDFLARE_API_TOKEN`. This is the narrower option for a machine that shouldn't hold a full login.

If `cf` can't reach the account, `bb` says which account it tried and how to fix it.

`bb open` and `bb ui` open a browser with `open` on macOS, `xdg-open` on Linux, and `start` on Windows.

### Deploying the Worker

You only need this to change the Worker itself. It's configured in `cloudflare.config.ts` and deployed with the [`cf` CLI](https://developers.cloudflare.com/cf/):

```sh
cf r2 buckets create --name bucket-brigade   # once per account
cf deploy
```

`cf deploy` reads `BUCKET_BRIGADE_BUCKET` and the optional `BUCKET_BRIGADE_WORKER` from `.env` to name the R2 binding and the Worker.

### Configuration

`bb` reads these environment variables. Anything not set in the environment comes from the project's `.env` file, wherever `bb` is run from. Start from the committed example:

```sh
cp .env.example .env
```

The `cf`-backed commands are `upload`, `list`, `info`, `delete`, and `ui`. `url` and `open` only need `BUCKET_BRIGADE_URL`.

| Variable | Used by | Default |
| --- | --- | --- |
| `BUCKET_BRIGADE_URL` | all commands | required |
| `BUCKET_BRIGADE_BUCKET` | `cf`-backed commands, `cf deploy` | required |
| `BUCKET_BRIGADE_ACCOUNT_ID` | `cf`-backed commands | required |
| `BUCKET_BRIGADE_WORKER` | `cf deploy` | `bucket-brigade` |
| `BUCKET_BRIGADE_PROFILE` | `cf`-backed commands | `cf`'s active profile |
| `CLOUDFLARE_API_TOKEN` | `cf`-backed commands | none; uses the `cf` login |

## Development

```sh
bun run dev         # local Worker with simulated R2 at http://localhost:5173
bun run typecheck   # regenerate binding types and typecheck the Worker and the CLI
bun run bb -- list  # run the CLI from source without linking it
```

To put a test file in the local bucket, run `cf r2 objects put <key> --bucket-name bucket-brigade --file <path> --content-type <type> --local --persist-to .cloudflare/state`.
