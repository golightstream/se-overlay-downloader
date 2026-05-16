# SE Downloader — Design Spec

**Date:** 2026-05-16  
**Status:** Approved

## Overview

A standalone TypeScript npm package that reverse-engineers the SE Overlay Downloader v5 bookmarklet into a Node.js library + CLI. Allows downloading StreamElements overlays and media library files programmatically, without a browser.

---

## Architecture

Three clean units with a thin CLI shell:

```
se-downloader/
├── package.json          # name: "se-downloader", bin: "./dist/cli.js"
├── tsconfig.json
├── src/
│   ├── index.ts          # public library API (re-exports)
│   ├── auth.ts           # JWT decode + validation
│   ├── client.ts         # StreamElements API client
│   ├── packager.ts       # ZIP assembly logic
│   └── cli.ts            # CLI entry point
└── dist/                 # compiled output (gitignored)
```

---

## Unit 1: Auth (`auth.ts`)

Pure functions, no external deps.

```ts
decodeJwt(jwt: string): JwtPayload | null
// base64-decodes the payload segment, returns { channel, role, exp, ... }

cleanToken(raw: string): string
// strips "Bearer " prefix, quotes, non-JWT characters

validateJwt(jwt: string): { channelId: string; role: string; exp: number }
// throws if expired or missing channel claim
```

JWT resolution order (checked in `cli.ts`):
1. `--jwt` CLI flag
2. `SE_JWT` environment variable
3. `.se-downloader.json` config file in cwd

---

## Unit 2: API Client (`client.ts`)

All network I/O. Base URL: `https://api.streamelements.com/kappa/v2`. Auth header: `Authorization: Bearer {jwt}`. Uses Node 18+ native `fetch`.

```ts
class SEClient {
  constructor(jwt: string)
  // channelId auto-extracted from JWT payload

  listOverlays(): Promise<SEOverlaySummary[]>
  // GET /overlays/{channelId}  →  response.docs

  getOverlay(overlayId: string): Promise<SEOverlay>
  // GET /overlays/{channelId}/{overlayId}

  listMedia(opts?: { type?: 'image' | 'audio' | 'video' }): AsyncGenerator<SEMediaItem>
  // GET /uploads/{channelId}?limit=100&offset=N&type={type}
  // paginates automatically until exhausted
}
```

**Response shapes (typed):**

```ts
interface SEOverlaySummary {
  _id: string;
  name: string;
  type: string;
  createdAt: string;
  updatedAt: string;
}

interface SEOverlay extends SEOverlaySummary {
  channel: string;
  widgets: SEWidget[];
  settings: Record<string, unknown>;
  preview: string;
}

interface SEWidget {
  id: string;
  type: string;
  name: string;
  group: string;
  variables: Record<string, unknown>;
}

interface SEMediaItem {
  _id: string;
  uuid: string;
  name: string;
  type: string;   // MIME type
  size: number;
  url?: string;
}
```

Error handling: throws `SEApiError` (with `.status` and `.message`) on non-2xx responses. Callers distinguish 401 (auth failure) from other errors.

---

## Unit 3: Packager (`packager.ts`)

All ZIP assembly logic. Uses `jszip` npm package. No network calls — receives pre-fetched data and a `fetch`-compatible function for downloading media assets.

### Overlay ZIP structure

```
{overlayName}.zip
├── overlay_info.json       # id, name, type, settings, createdAt, updatedAt, channel, preview
├── overlay_raw.json        # full API response
└── widget_info.json        # (flat, single widget)
    widget.html / .css / .js
    fields.json
    fieldData.json          # media URLs rewritten to media/{filename}
    media/
        {filename}
    [OR if multiple widgets:]
widgets/
    {widgetName}/
        widget_info.json
        widget.html / .css / .js
        fields.json
        fieldData.json
        media/
        [if alert box widget (se-widget-alert-box):]
        follower/
            widget.html / .css / .js / fields.json / fieldData.json
            media/
            variations/
                {varName}_0/
                    widget.html / .css / .js / fields.json / fieldData.json
                    media/
                    variation_info.json
        subscriber/ tip/ raid/ cheer/ host/ merch/ ...  (same structure)
```

### Media library ZIP structure

```
se-media-library-{ISO-timestamp}.zip
└── media_library/
    ├── manifest.json   # { count, fetched, failed, files: [{original, saved, uuid, size, type, url}] }
    ├── {filename}.png
    ├── {filename}.mp3
    └── ...
```

**Key helpers:**

```ts
collectMediaUrls(obj: unknown): Set<string>
// recursively walks any object/array and collects https:// URLs that look like media
// criteria: known extension (.png .jpg .gif .webp .svg .mp4 .webm .mov .mp3 .wav .ogg .flac .aac .ttf .woff .woff2 .otf)
//   OR matches cdn.streamelements.com/uploads/

rewriteMediaUrls(obj: unknown, mediaMap: Record<string, string>): unknown
// deep-clones obj, replacing any URL key in mediaMap with "media/{localFilename}"

sanitize(s: string): string
// replaces non-word chars with _, collapses whitespace, falls back to "unnamed"

fetchMedia(url: string, zip: JSZip, mediaMap: Record<string, string>, folder: string): Promise<void>
// fetches asset, infers extension from Content-Type if URL has none, deduplicates filenames
```

**Public API:**

```ts
packageOverlay(overlay: SEOverlay, fetchFn: typeof fetch): Promise<Buffer>
// returns ZIP buffer

packageMediaLibrary(items: SEMediaItem[], fetchFn: typeof fetch, onProgress?: (pct: number) => void): Promise<Buffer>
// returns ZIP buffer
```

---

## Unit 4: CLI (`cli.ts`)

Thin orchestration layer. Wires JWT resolution → `SEClient` → `packager` → writes `.zip` to disk.

**Commands:**

```
se-downloader overlays list
  --jwt <token>          JWT (overrides env/config)
  --json                 output as JSON array

se-downloader overlays download
  --id <overlayId>       download single overlay
  --all                  download all overlays
  --out <dir>            output directory (default: ./se-downloads)
  --json                 output download summary as JSON

se-downloader media download
  --type image|audio|video   filter by type (default: all)
  --out <dir>                output directory (default: ./se-downloads)
```

**JWT resolution (in order):**
1. `--jwt` flag
2. `SE_JWT` env var
3. `.se-downloader.json` → `{ "jwt": "eyJ..." }` in cwd

If no JWT found, prints a clear error with instructions to set `SE_JWT` or use `--jwt`.

**Exit codes:** 0 = success, 1 = auth error, 2 = API error, 3 = write error.

---

## Dependencies

| Package | Purpose |
|---------|---------|
| `jszip` | ZIP file creation |
| `typescript` | build-time only |

No runtime framework. Node 18+ native `fetch` used for HTTP. No arg-parsing library — a minimal hand-rolled parser suffices for 3 commands.

---

## Public Library API (`index.ts` re-exports)

```ts
export { SEClient } from './client'
export { packageOverlay, packageMediaLibrary } from './packager'
export { decodeJwt, validateJwt, cleanToken } from './auth'
export type { SEOverlay, SEOverlaySummary, SEMediaItem, SEWidget }
```

Consumers (e.g. studio-next-client) can:

```ts
import { SEClient, packageOverlay } from 'se-downloader'

const client = new SEClient(process.env.SE_JWT)
const overlays = await client.listOverlays()
const zip = await packageOverlay(await client.getOverlay(overlays[0]._id), fetch)
await fs.writeFile('overlay.zip', zip)
```

---

## Error Handling

- `SEApiError` thrown by client on non-2xx; includes `.status`
- 401 → auth failure message + instructions
- Media fetch failures are non-fatal (logged as warnings, included in manifest as `error` entries)
- All errors surfaced at CLI boundary with human-readable messages and appropriate exit codes

---

## Out of Scope

- Browser extension version
- OAuth / SE API key auth (JWT manual/env only)
- Re-upload / restore overlays back to SE
- GUI / web UI
- Overlay preview rendering
