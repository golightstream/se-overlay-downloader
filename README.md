# se-overlay-downloader

A TypeScript npm package and CLI for downloading [StreamElements](https://streamelements.com) overlays and media library files. Reverse-engineers the SE Overlay Downloader v5 browser bookmarklet into a Node.js library, so you can download your overlays and media programmatically without a browser.

## Features

- Download individual overlays or all overlays at once as structured ZIPs
- Download your entire SE media library (images, audio, video) as a single ZIP
- Filter media downloads by type (`image`, `audio`, `video`)
- Alert box widgets are packaged per-event-type with variation support
- Media URLs inside widget code are rewritten to local paths in the ZIP
- Programmatic API for integration into your own tooling

## Requirements

- Node.js 18 or later (uses native `fetch`)

## Installation

```sh
npm install se-overlay-downloader
# or
bun add se-overlay-downloader
```

Run once without installing:

```sh
npx se-overlay-downloader overlays list
```

## Authentication

Every command requires a StreamElements JWT. The CLI resolves it in this order:

1. `--jwt <token>` flag
2. `SE_JWT` environment variable
3. `.se-overlay-downloader.json` file in the current directory

**Config file format** (`.se-overlay-downloader.json`):

```json
{ "jwt": "eyJ..." }
```

> The `.se-overlay-downloader.json` file is gitignored by default. Do not commit your JWT.

To obtain your JWT: open the StreamElements dashboard in a browser, open DevTools, go to Application > Local Storage, and copy the value of `se_token`.

## CLI Usage

### List overlays

```sh
se-overlay-downloader overlays list [--jwt <token>] [--json]
```

Prints each overlay name and ID. `--json` emits the raw API array.

### Download a single overlay

```sh
se-overlay-downloader overlays download --id <overlayId> [--out <dir>] [--jwt <token>] [--json]
```

### Download all overlays

```sh
se-overlay-downloader overlays download --all [--out <dir>] [--jwt <token>] [--json]
```

`--out` sets the output directory (default: `./se-downloads`). `--json` prints a summary array of `{ id, name, file }` objects when done.

### Download the media library

```sh
se-overlay-downloader media download [--type image|audio|video] [--out <dir>] [--jwt <token>]
```

Downloads all files from your SE media library into a single ZIP named `se-media-library-<ISO-timestamp>.zip`. `--type` restricts the download to one MIME category.

### Global auth flags

All commands accept:

| Flag | Description |
|---|---|
| `--jwt <token>` | JWT (highest precedence, overrides env and config file) |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Auth error (missing or expired JWT, HTTP 401) |
| `2` | API error or write error |

## ZIP Output Structure

### Overlay ZIP

Single-widget overlays write files at the root of the ZIP. Multi-widget overlays nest each widget under `widgets/{widgetName}/`.

```
{overlayName}.zip
├── overlay_info.json          # id, name, type, settings, channel, preview, timestamps
├── overlay_raw.json           # full API response
├── widget_info.json           # (single-widget: at root)
├── widget.html
├── widget.css
├── widget.js
├── fields.json
├── fieldData.json             # media URLs rewritten to media/{filename}
├── media_index.json           # mapping of original URL → local media/ path
└── media/
    └── {filename}

# Multi-widget:
widgets/
└── {widgetName}/
    ├── widget_info.json
    ├── widget.html / widget.css / widget.js
    ├── fields.json / fieldData.json
    └── media/

# Alert box widget (se-widget-alert-box):
{follower|subscriber|tip|raid|cheer|host|merch|purchase|charityCampaignDonation|primeSub}/
    ├── widget.html / widget.css / widget.js
    ├── fields.json / fieldData.json
    ├── media/
    └── variations/
        └── {varName}_{index}/
            ├── widget.html / widget.css / widget.js
            ├── fields.json / fieldData.json
            ├── media/
            └── variation_info.json
```

### Media Library ZIP

```
se-media-library-{ISO-timestamp}.zip
└── media_library/
    ├── manifest.json    # { count, fetched, failed, files: [{original, saved, uuid, size, type, url}] }
    ├── {filename}.png
    ├── {filename}.mp3
    └── ...
```

Failed downloads are non-fatal: they appear in `manifest.json` with an `error` field instead of a `saved` path.

## Library API

### `SEClient`

```ts
import { SEClient } from 'se-overlay-downloader';

const client = new SEClient(process.env.SE_JWT);

// client.channelId is auto-extracted from the JWT
console.log(client.channelId);

// List all overlays
const overlays = await client.listOverlays();
// => SEOverlaySummary[]  — { _id, name, type, createdAt, updatedAt }

// Fetch a single overlay with full widget data
const overlay = await client.getOverlay(overlays[0]._id);
// => SEOverlay  — extends SEOverlaySummary with { channel, widgets, settings, preview }

// Stream media library items (auto-paginates 100 per page)
for await (const item of client.listMedia({ type: 'image' })) {
  console.log(item.name, item.uuid);
}
// type filter is optional: 'image' | 'audio' | 'video'
```

`SEClient` throws `SEApiError` (with a `.status` number) on non-2xx responses.

### `packageOverlay`

```ts
import { SEClient, packageOverlay } from 'se-overlay-downloader';
import { writeFileSync } from 'node:fs';

const client = new SEClient(process.env.SE_JWT);
const overlay = await client.getOverlay('<overlayId>');

const zip = await packageOverlay(overlay, fetch);
writeFileSync('my-overlay.zip', zip);
```

`packageOverlay(overlay: SEOverlay, fetchFn: typeof fetch): Promise<Buffer>`

### `packageMediaLibrary`

```ts
import { SEClient, packageMediaLibrary } from 'se-overlay-downloader';
import { writeFileSync } from 'node:fs';

const client = new SEClient(process.env.SE_JWT);
const items: SEMediaItem[] = [];
for await (const item of client.listMedia()) items.push(item);

const zip = await packageMediaLibrary(items, fetch, (pct) => {
  process.stdout.write(`\r${pct}%`);
});
writeFileSync('media-library.zip', zip);
```

`packageMediaLibrary(items: SEMediaItem[], fetchFn: typeof fetch, onProgress?: (pct: number) => void): Promise<Buffer>`

### Auth utilities

```ts
import { cleanToken, decodeJwt, validateJwt } from 'se-overlay-downloader';

// Strip "Bearer " prefix and quotes, return clean token
const token = cleanToken('Bearer eyJ...');

// Decode payload without validation (returns null on failure)
const payload = decodeJwt(token);
// => { channel: string; role: string; exp: number; ... } | null

// Validate and extract channel ID (throws on expired or missing claims)
const info = validateJwt(token);
// => { jwt: string; channelId: string; role: string; exp: number }
```

### Exported types

```ts
import type {
  SEOverlaySummary,
  SEOverlay,
  SEWidget,
  SEMediaItem,
  JwtPayload,
  AuthInfo,
} from 'se-overlay-downloader';
```

## Development

```sh
bun install
bun test src/         # run all tests
bun run build         # compile to dist/ (tsc + chmod +x dist/cli.js)
bun run dev           # run CLI directly from source (no build needed)
```

**Test watch mode:**

```sh
bun test --watch src/
```

The test suite uses `bun:test` and covers auth, API client, and all packager logic with mocked `fetch`. There are no integration tests — the CLI is a thin orchestration layer that can be smoke-tested manually with `bun run dev` after providing a valid JWT.

## Project Structure

```
src/
├── index.ts       # public library re-exports
├── auth.ts        # JWT decode and validation
├── client.ts      # StreamElements API client + type definitions
├── packager.ts    # ZIP assembly logic
└── cli.ts         # CLI entry point
```

## License

MIT
