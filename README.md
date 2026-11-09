# Bucket Brigade

Bucket Brigade gives screenshots and screen recordings a permanent, shareable URL. Files live in a Cloudflare R2 bucket, a Worker serves them at `https://bucket-brigade.lost-gradient.workers.dev`, and images can be resized with query parameters. Each resized copy is saved back to R2 the first time someone asks for it, so it's never computed twice.

## Usage

Upload one or more files and get a URL for each:

```sh
bun run upload screenshot.png recording.mp4
# https://bucket-brigade.lost-gradient.workers.dev/ac116eaace465637.png
# https://bucket-brigade.lost-gradient.workers.dev/2b6429c9e34e912f.mp4
```

Each file's key is the first 16 hex characters of its SHA-256 hash, plus its extension. Uploading the same file twice returns the same URL, and since a URL can only ever point to one set of bytes, every response is sent with `Cache-Control: public, max-age=31536000, immutable`.

Uploading runs `cf r2 objects put`, so it uses whatever account the `cf` CLI is signed into. There's no upload endpoint on the Worker.

Delete a file, along with every resized copy, by URL or key:

```sh
bun run delete https://bucket-brigade.lost-gradient.workers.dev/ac116eaace465637.png
```

This deletes the objects from R2 and clears them from the Worker's edge cache. Browsers that already downloaded the file keep their copy until it expires, which can take up to a year.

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
[![Alt text](https://bucket-brigade.lost-gradient.workers.dev/ac116eaace465637.png?w=1280)](https://bucket-brigade.lost-gradient.workers.dev/ac116eaace465637.png)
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
- **Deleting:** `DELETE /<key>` requires `Authorization: Bearer <DELETE_TOKEN>`.

## Setup

The Worker is configured in `cloudflare.config.ts` and deployed with the [`cf` CLI](https://developers.cloudflare.com/cf/).

```sh
bun install
cf r2 buckets create --name bucket-brigade
cf deploy --secrets-file secrets.json   # {"DELETE_TOKEN": "<random hex>"}
```

The scripts read these environment variables (Bun loads `.env` automatically):

| Variable | Used by | Default |
| --- | --- | --- |
| `BUCKET_BRIGADE_URL` | `upload`, `delete` | `https://bucket-brigade.lost-gradient.workers.dev` |
| `BUCKET_BRIGADE_BUCKET` | `upload` | `bucket-brigade` |
| `BUCKET_BRIGADE_DELETE_TOKEN` | `delete` | none, required |

## Development

```sh
bun run dev         # local Worker with simulated R2 at http://localhost:5173
bun run typecheck   # regenerate binding types and run tsc
```

To put a test file in the local bucket, run `cf r2 objects put <key> --bucket-name bucket-brigade --file <path> --content-type <type> --local --persist-to .cloudflare/state`.
