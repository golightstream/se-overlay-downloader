# SE Downloader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a TypeScript npm package with a programmatic API and CLI that downloads StreamElements overlays and media library files by reverse-engineering the SE Overlay Downloader v5 bookmarklet.

**Architecture:** Four focused modules — `auth.ts` (JWT decode/validate), `client.ts` (SE API HTTP calls + type definitions), `packager.ts` (ZIP assembly), `cli.ts` (command routing + JWT resolution) — with `index.ts` re-exporting the public surface. Dependency chain is linear: auth ← client ← packager ← cli ← index.

**Tech Stack:** TypeScript 5, Bun (runtime + package manager + test runner via `bun:test`), jszip 3.x (ZIP creation), Node 18+ native `fetch`.

---

## File Map

| File | Responsibility |
|------|---------------|
| `package.json` | package metadata, bin entry, scripts |
| `tsconfig.json` | TypeScript compiler config (NodeNext modules) |
| `src/auth.ts` | `cleanToken`, `decodeJwt`, `validateJwt` |
| `src/auth.test.ts` | auth unit tests |
| `src/client.ts` | `SEClient` class, all SE API type definitions, `SEApiError` |
| `src/client.test.ts` | client unit tests with mocked fetch |
| `src/packager.ts` | `collectMediaUrls`, `rewriteMediaUrls`, `sanitize`, `fetchMedia`, `packageOverlay`, `packageMediaLibrary` |
| `src/packager.test.ts` | packager unit tests |
| `src/cli.ts` | arg parsing, JWT resolution, command dispatch, disk writes |
| `src/index.ts` | re-exports public API |

---

## Task 1: Project Scaffold

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "se-downloader",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "bin": {
    "se-downloader": "./dist/cli.js"
  },
  "scripts": {
    "build": "tsc && node -e \"const fs=require('fs');const f='dist/cli.js';fs.writeFileSync(f,'#!/usr/bin/env node\\n'+fs.readFileSync(f,'utf8'))\" && chmod +x dist/cli.js",
    "dev": "bun run src/cli.ts",
    "test": "bun test",
    "test:watch": "bun test --watch"
  },
  "dependencies": {
    "jszip": "^3.10.1"
  },
  "devDependencies": {
    "@types/bun": "latest",
    "@types/node": "^22.0.0",
    "typescript": "^5.0.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src"],
  "exclude": ["src/**/*.test.ts", "dist"]
}
```

- [ ] **Step 3: Create `.gitignore`**

```
node_modules/
dist/
.se-downloader.json
*.zip
```

- [ ] **Step 4: Install dependencies**

```bash
bun install
```

Expected: `node_modules/` created, `bun.lockb` written.

- [ ] **Step 5: Commit**

```bash
git add package.json tsconfig.json .gitignore bun.lockb
git commit -m "chore: project scaffold"
```

---

## Task 2: Auth Module

**Files:**
- Create: `src/auth.ts`
- Create: `src/auth.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// src/auth.test.ts
import { describe, test, expect } from 'bun:test';
import { cleanToken, decodeJwt, validateJwt } from './auth.js';

// Build a valid non-expired test JWT manually
// Header: {"alg":"HS256"} → eyJhbGciOiJIUzI1NiJ9
// Payload: {"channel":"12345","role":"owner","exp":9999999999}
const PAYLOAD_B64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 9999999999 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const TEST_JWT = `eyJhbGciOiJIUzI1NiJ9.${PAYLOAD_B64}.fakesig`;

describe('cleanToken', () => {
  test('strips Bearer prefix', () => {
    expect(cleanToken(`Bearer ${TEST_JWT}`)).toBe(TEST_JWT);
  });
  test('strips surrounding quotes', () => {
    expect(cleanToken(`"${TEST_JWT}"`)).toBe(TEST_JWT);
  });
  test('strips whitespace and non-JWT chars', () => {
    expect(cleanToken(`  ${TEST_JWT}  `)).toBe(TEST_JWT);
  });
  test('returns empty string for empty input', () => {
    expect(cleanToken('')).toBe('');
  });
});

describe('decodeJwt', () => {
  test('decodes valid JWT and returns payload', () => {
    const payload = decodeJwt(TEST_JWT);
    expect(payload?.channel).toBe('12345');
    expect(payload?.role).toBe('owner');
    expect(payload?.exp).toBe(9999999999);
  });
  test('returns null for token with fewer than 2 segments', () => {
    expect(decodeJwt('onlyone')).toBeNull();
  });
  test('returns null when payload is not valid JSON', () => {
    expect(decodeJwt('eyJ.!!!.sig')).toBeNull();
  });
});

describe('validateJwt', () => {
  test('returns AuthInfo for a valid JWT', () => {
    const info = validateJwt(TEST_JWT);
    expect(info.channelId).toBe('12345');
    expect(info.role).toBe('owner');
    expect(info.jwt).toBe(TEST_JWT);
  });
  test('strips Bearer prefix before validating', () => {
    const info = validateJwt(`Bearer ${TEST_JWT}`);
    expect(info.channelId).toBe('12345');
  });
  test('throws for an expired JWT', () => {
    const expiredB64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 1 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const expiredJwt = `eyJhbGciOiJIUzI1NiJ9.${expiredB64}.sig`;
    expect(() => validateJwt(expiredJwt)).toThrow('expired');
  });
  test('throws when channel claim is missing', () => {
    const noChannelB64 = btoa(JSON.stringify({ role: 'owner', exp: 9999999999 }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
    const noChannelJwt = `eyJhbGciOiJIUzI1NiJ9.${noChannelB64}.sig`;
    expect(() => validateJwt(noChannelJwt)).toThrow('channel');
  });
  test('throws for an empty string', () => {
    expect(() => validateJwt('')).toThrow();
  });
});
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
bun test src/auth.test.ts
```

Expected: `Cannot find module './auth.js'` or similar import error.

- [ ] **Step 3: Implement `src/auth.ts`**

```typescript
// src/auth.ts
export interface JwtPayload {
  channel: string;
  role: string;
  exp: number;
  [key: string]: unknown;
}

export interface AuthInfo {
  jwt: string;        // cleaned token, ready to use as Bearer value
  channelId: string;
  role: string;
  exp: number;        // Unix timestamp, 0 if not present in payload
}

export function cleanToken(raw: string): string {
  if (!raw) return '';
  let s = String(raw);
  s = s.replace(/^\s*Bearer\s+/i, '');
  s = s.replace(/^["']|["']$/g, '');
  s = s.replace(/[^A-Za-z0-9._-]/g, '');
  return s;
}

export function decodeJwt(jwt: string): JwtPayload | null {
  try {
    const parts = jwt.split('.');
    if (parts.length < 2) return null;
    let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return JSON.parse(atob(b64)) as JwtPayload;
  } catch {
    return null;
  }
}

export function validateJwt(raw: string): AuthInfo {
  const jwt = cleanToken(raw);
  if (!jwt.startsWith('eyJ')) throw new Error('Invalid JWT: must start with eyJ');
  const payload = decodeJwt(jwt);
  if (!payload) throw new Error('Invalid JWT: could not decode payload');
  if (!payload.channel) throw new Error('Invalid JWT: missing channel claim');
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) throw new Error('JWT is expired');
  return {
    jwt,
    channelId: payload.channel,
    role: payload.role || '',
    exp: payload.exp || 0,
  };
}
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
bun test src/auth.test.ts
```

Expected: all 9 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/auth.ts src/auth.test.ts
git commit -m "feat: auth module — JWT decode and validation"
```

---

## Task 3: API Client

**Files:**
- Create: `src/client.ts`
- Create: `src/client.test.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
// src/client.test.ts
import { describe, test, expect, beforeEach } from 'bun:test';
import { SEClient, SEApiError } from './client.js';

// Valid non-expired JWT for channelId '12345'
const PAYLOAD_B64 = btoa(JSON.stringify({ channel: '12345', role: 'owner', exp: 9999999999 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const TEST_JWT = `eyJhbGciOiJIUzI1NiJ9.${PAYLOAD_B64}.fakesig`;

function makeFetch(body: unknown, status = 200): typeof fetch {
  return async (url: string | URL | Request, init?: RequestInit) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: new Headers(),
  } as unknown as Response);
}

let capturedUrl: string;
let capturedInit: RequestInit | undefined;

beforeEach(() => {
  capturedUrl = '';
  capturedInit = undefined;
});

describe('SEClient constructor', () => {
  test('extracts channelId from JWT', () => {
    const client = new SEClient(TEST_JWT);
    expect(client.channelId).toBe('12345');
  });
  test('throws for invalid JWT', () => {
    expect(() => new SEClient('bad')).toThrow();
  });
});

describe('listOverlays', () => {
  test('calls correct URL with Authorization header', async () => {
    global.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedInit = init;
      return { ok: true, status: 200, json: async () => ({ docs: [] }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    await client.listOverlays();
    expect(capturedUrl).toBe('https://api.streamelements.com/kappa/v2/overlays/12345');
    expect((capturedInit?.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${TEST_JWT}`);
  });
  test('returns the docs array from the response', async () => {
    const docs = [{ _id: 'o1', name: 'Overlay 1', type: 'overlay', createdAt: '', updatedAt: '' }];
    global.fetch = makeFetch({ docs });
    const client = new SEClient(TEST_JWT);
    const result = await client.listOverlays();
    expect(result).toEqual(docs);
  });
  test('throws SEApiError on 401', async () => {
    global.fetch = makeFetch({ message: 'Unauthorized' }, 401);
    const client = new SEClient(TEST_JWT);
    await expect(client.listOverlays()).rejects.toBeInstanceOf(SEApiError);
    await expect(client.listOverlays()).rejects.toMatchObject({ status: 401 });
  });
});

describe('getOverlay', () => {
  test('calls correct URL with overlay ID', async () => {
    global.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ _id: 'o1', widgets: [] }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    await client.getOverlay('o1');
    expect(capturedUrl).toBe('https://api.streamelements.com/kappa/v2/overlays/12345/o1');
  });
  test('returns the full overlay object', async () => {
    const overlay = { _id: 'o1', name: 'My Overlay', widgets: [] };
    global.fetch = makeFetch(overlay);
    const client = new SEClient(TEST_JWT);
    const result = await client.getOverlay('o1');
    expect(result._id).toBe('o1');
  });
});

describe('listMedia', () => {
  test('paginates until uploads array is smaller than page size', async () => {
    let callCount = 0;
    global.fetch = async () => {
      callCount++;
      // First call: full page of 100; second call: partial page of 2 → stop
      const uploads = callCount === 1
        ? Array.from({ length: 100 }, (_, i) => ({ _id: `m${i}`, uuid: `u${i}`, name: `f${i}`, type: 'image/png', size: 100 }))
        : [{ _id: 'm100', uuid: 'u100', name: 'f100', type: 'image/png', size: 100 },
           { _id: 'm101', uuid: 'u101', name: 'f101', type: 'image/png', size: 100 }];
      return { ok: true, status: 200, json: async () => ({ uploads, total: 102 }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    const items = [];
    for await (const item of client.listMedia()) items.push(item);
    expect(items).toHaveLength(102);
    expect(callCount).toBe(2);
  });
  test('passes type filter as query param', async () => {
    global.fetch = async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ uploads: [], total: 0 }), headers: new Headers() } as unknown as Response;
    };
    const client = new SEClient(TEST_JWT);
    for await (const _ of client.listMedia({ type: 'image' })) { /* drain */ }
    expect(capturedUrl).toContain('type=image');
  });
});
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
bun test src/client.test.ts
```

Expected: `Cannot find module './client.js'`.

- [ ] **Step 3: Implement `src/client.ts`**

```typescript
// src/client.ts
import { validateJwt } from './auth.js';

export class SEApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'SEApiError';
  }
}

export interface SEOverlaySummary {
  _id: string;
  name: string;
  type: string;
  createdAt: string;
  updatedAt: string;
}

export interface SEWidget {
  id: string;
  type: string;
  name: string;
  group: string;
  variables: Record<string, unknown>;
}

export interface SEOverlay extends SEOverlaySummary {
  channel: string;
  widgets: SEWidget[];
  settings: Record<string, unknown>;
  preview: string;
}

export interface SEMediaItem {
  _id: string;
  uuid: string;
  name: string;
  type: string;   // MIME type e.g. "image/png"
  size: number;
  url?: string;
}

const BASE_URL = 'https://api.streamelements.com/kappa/v2';

export class SEClient {
  private readonly _jwt: string;
  readonly channelId: string;

  constructor(jwt: string) {
    const info = validateJwt(jwt);
    this._jwt = info.jwt;
    this.channelId = info.channelId;
  }

  private get authHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this._jwt}` };
  }

  private async request<T>(path: string): Promise<T> {
    const resp = await fetch(`${BASE_URL}${path}`, { headers: this.authHeaders });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({})) as { message?: string; error?: string };
      throw new SEApiError(resp.status, body.message || body.error || resp.statusText);
    }
    return resp.json() as Promise<T>;
  }

  async listOverlays(): Promise<SEOverlaySummary[]> {
    const data = await this.request<{ docs: SEOverlaySummary[] }>(`/overlays/${this.channelId}`);
    return data.docs;
  }

  async getOverlay(overlayId: string): Promise<SEOverlay> {
    return this.request<SEOverlay>(`/overlays/${this.channelId}/${overlayId}`);
  }

  async *listMedia(opts: { type?: 'image' | 'audio' | 'video' } = {}): AsyncGenerator<SEMediaItem> {
    const PAGE_SIZE = 100;
    let offset = 0;
    let total: number | null = null;
    while (true) {
      const typeParam = opts.type ? `&type=${opts.type}` : '';
      const data = await this.request<{ uploads: SEMediaItem[]; total: number }>(
        `/uploads/${this.channelId}?limit=${PAGE_SIZE}&offset=${offset}${typeParam}`
      );
      if (total === null) total = data.total ?? 0;
      const uploads = data.uploads ?? [];
      for (const item of uploads) yield item;
      offset += uploads.length;
      if (!uploads.length || uploads.length < PAGE_SIZE || offset >= (total ?? 0)) break;
    }
  }
}
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
bun test src/client.test.ts
```

Expected: all 9 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/client.ts src/client.test.ts
git commit -m "feat: StreamElements API client with typed response shapes"
```

---

## Task 4: Packager Helpers

**Files:**
- Create: `src/packager.ts` (helpers only — `packageOverlay` and `packageMediaLibrary` added in Tasks 5 & 6)
- Create: `src/packager.test.ts`

- [ ] **Step 1: Write the failing tests for helpers**

```typescript
// src/packager.test.ts
import { describe, test, expect } from 'bun:test';
import JSZip from 'jszip';
import {
  sanitize,
  getFilename,
  looksLikeMediaUrl,
  collectMediaUrls,
  rewriteMediaUrls,
  fetchMedia,
} from './packager.js';

describe('sanitize', () => {
  test('replaces special chars with underscores', () => {
    expect(sanitize('My Widget! (v2)')).toBe('My Widget_ _v2_');
  });
  test('collapses multiple spaces', () => {
    expect(sanitize('a   b')).toBe('a b');
  });
  test('returns "unnamed" for empty string', () => {
    expect(sanitize('')).toBe('unnamed');
  });
  test('leaves safe characters unchanged', () => {
    expect(sanitize('hello-world.zip')).toBe('hello-world.zip');
  });
});

describe('getFilename', () => {
  test('extracts last path segment before query string', () => {
    expect(getFilename('https://cdn.example.com/uploads/abc.png?v=1')).toBe('abc.png');
  });
  test('returns "media_file" when path has no filename', () => {
    expect(getFilename('https://cdn.example.com/')).toBe('media_file');
  });
});

describe('looksLikeMediaUrl', () => {
  test('returns true for known media extension', () => {
    expect(looksLikeMediaUrl('https://example.com/image.png')).toBe(true);
    expect(looksLikeMediaUrl('https://example.com/sound.mp3')).toBe(true);
    expect(looksLikeMediaUrl('https://example.com/font.woff2')).toBe(true);
  });
  test('returns true for SE CDN uploads URL regardless of extension', () => {
    expect(looksLikeMediaUrl('https://cdn.streamelements.com/uploads/abc123')).toBe(true);
  });
  test('returns false for non-http URLs', () => {
    expect(looksLikeMediaUrl('ftp://example.com/file.png')).toBe(false);
  });
  test('returns false for non-media URLs', () => {
    expect(looksLikeMediaUrl('https://example.com/page.html')).toBe(false);
  });
  test('returns false for non-string values', () => {
    expect(looksLikeMediaUrl(42 as unknown as string)).toBe(false);
  });
});

describe('collectMediaUrls', () => {
  test('collects media URLs from a nested object', () => {
    const obj = {
      a: 'https://cdn.streamelements.com/uploads/abc',
      b: { c: 'https://example.com/image.png' },
      d: ['https://example.com/sound.mp3', 'not-a-url'],
    };
    const urls = collectMediaUrls(obj);
    expect(urls.size).toBe(3);
    expect(urls.has('https://cdn.streamelements.com/uploads/abc')).toBe(true);
    expect(urls.has('https://example.com/image.png')).toBe(true);
    expect(urls.has('https://example.com/sound.mp3')).toBe(true);
  });
  test('does not collect non-media strings', () => {
    const urls = collectMediaUrls({ a: 'hello', b: 'https://example.com/page.html' });
    expect(urls.size).toBe(0);
  });
  test('handles circular references without infinite loop', () => {
    const obj: Record<string, unknown> = { a: 'https://example.com/img.png' };
    obj.self = obj;
    expect(() => collectMediaUrls(obj)).not.toThrow();
    expect(collectMediaUrls(obj).size).toBe(1);
  });
});

describe('rewriteMediaUrls', () => {
  test('replaces matching URL string values with media/ path', () => {
    const obj = { src: 'https://example.com/img.png', label: 'hello' };
    const mediaMap = new Map([['https://example.com/img.png', 'img.png']]);
    const result = rewriteMediaUrls(obj, mediaMap) as typeof obj;
    expect(result.src).toBe('media/img.png');
    expect(result.label).toBe('hello');
  });
  test('leaves URLs not in the map unchanged', () => {
    const obj = { src: 'https://example.com/other.png' };
    const mediaMap = new Map<string, string>();
    const result = rewriteMediaUrls(obj, mediaMap) as typeof obj;
    expect(result.src).toBe('https://example.com/other.png');
  });
  test('deep-clones — original object is not mutated', () => {
    const obj = { src: 'https://example.com/img.png' };
    const mediaMap = new Map([['https://example.com/img.png', 'img.png']]);
    rewriteMediaUrls(obj, mediaMap);
    expect(obj.src).toBe('https://example.com/img.png');
  });
  test('rewrites URLs inside arrays', () => {
    const obj = { srcs: ['https://example.com/a.png', 'https://example.com/b.mp3'] };
    const mediaMap = new Map([
      ['https://example.com/a.png', 'a.png'],
      ['https://example.com/b.mp3', 'b.mp3'],
    ]);
    const result = rewriteMediaUrls(obj, mediaMap) as typeof obj;
    expect(result.srcs[0]).toBe('media/a.png');
    expect(result.srcs[1]).toBe('media/b.mp3');
  });
});

describe('fetchMedia', () => {
  test('downloads file and adds it to the zip under media/', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response);

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://example.com/image.png')).toBe('image.png');
    expect(zip.files['media/image.png']).toBeDefined();
  });
  test('infers extension from Content-Type when URL has no extension', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'audio/mpeg' }),
    } as unknown as Response);

    await fetchMedia('https://cdn.streamelements.com/uploads/abc123', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://cdn.streamelements.com/uploads/abc123')).toBe('abc123.mp3');
  });
  test('deduplicates filenames when the same name already exists', async () => {
    const zip = new JSZip();
    const mediaMap = new Map([['https://example.com/other.png', 'image.png']]);
    global.fetch = async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response);

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://example.com/image.png')).toBe('image_1.png');
  });
  test('skips already-fetched URL (idempotent)', async () => {
    const zip = new JSZip();
    const mediaMap = new Map([['https://example.com/image.png', 'image.png']]);
    let fetchCallCount = 0;
    global.fetch = async () => { fetchCallCount++; return { ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response; };

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);
    expect(fetchCallCount).toBe(0);
  });
  test('is non-fatal — does not throw when fetch fails', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response);

    await expect(fetchMedia('https://example.com/missing.png', zip, mediaMap, '', fetch)).resolves.toBeUndefined();
    expect(mediaMap.size).toBe(0);
  });
  test('adds file under a folder prefix', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response);

    await fetchMedia('https://example.com/img.png', zip, mediaMap, 'widgets/myWidget/', fetch);
    expect(zip.files['widgets/myWidget/media/img.png']).toBeDefined();
  });
});
```

- [ ] **Step 2: Run tests — verify they fail**

```bash
bun test src/packager.test.ts
```

Expected: `Cannot find module './packager.js'`.

- [ ] **Step 3: Implement helper functions in `src/packager.ts`**

```typescript
// src/packager.ts
import JSZip from 'jszip';
import type { SEOverlay, SEWidget, SEMediaItem } from './client.js';

// ----- constants -----

const MEDIA_EXT = /\.(png|jpg|jpeg|gif|webp|svg|mp4|webm|mov|m4v|ogv|ogg|mp3|wav|flac|aac|m4a|ttf|woff|woff2|otf)$/i;
const SE_CDN = /cdn\.streamelements\.com\/uploads\//;

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.weba',
  'font/ttf': '.ttf',
  'font/woff': '.woff',
  'font/woff2': '.woff2',
};

const ALERT_TYPES = [
  'follower', 'subscriber', 'tip', 'raid', 'cheer',
  'host', 'merch', 'purchase', 'charityCampaignDonation', 'primeSub',
] as const;

// ----- helpers -----

export function sanitize(s: string): string {
  return String(s == null ? '' : s)
    .replace(/[^\w\s.-]/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'unnamed';
}

export function getFilename(url: string): string {
  const parts = url.split('?')[0].split('/');
  return parts[parts.length - 1] || 'media_file';
}

export function looksLikeMediaUrl(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  if (!/^https?:\/\//.test(s)) return false;
  const base = s.split('?')[0].split('#')[0];
  return MEDIA_EXT.test(base) || SE_CDN.test(s);
}

export function collectMediaUrls(
  obj: unknown,
  urls: Set<string> = new Set(),
  seen: Set<unknown> = new Set(),
): Set<string> {
  if (obj == null) return urls;
  if (typeof obj === 'string') {
    if (looksLikeMediaUrl(obj)) urls.add(obj);
    return urls;
  }
  if (typeof obj !== 'object') return urls;
  if (seen.has(obj)) return urls;
  seen.add(obj);
  if (Array.isArray(obj)) {
    for (const v of obj) collectMediaUrls(v, urls, seen);
  } else {
    for (const v of Object.values(obj as Record<string, unknown>)) collectMediaUrls(v, urls, seen);
  }
  return urls;
}

export function rewriteMediaUrls(
  obj: unknown,
  mediaMap: Map<string, string>,
  seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
  if (obj == null) return obj;
  if (typeof obj === 'string') {
    const local = mediaMap.get(obj);
    return local ? `media/${local}` : obj;
  }
  if (typeof obj !== 'object') return obj;
  if (seen.has(obj as object)) return seen.get(obj as object);
  if (Array.isArray(obj)) {
    const arr: unknown[] = [];
    seen.set(obj, arr);
    for (const v of obj) arr.push(rewriteMediaUrls(v, mediaMap, seen));
    return arr;
  }
  const out: Record<string, unknown> = {};
  seen.set(obj as object, out);
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    out[k] = rewriteMediaUrls(v, mediaMap, seen);
  }
  return out;
}

export async function fetchMedia(
  url: string,
  zip: JSZip,
  mediaMap: Map<string, string>,
  folder: string,
  fetchFn: typeof fetch,
): Promise<void> {
  if (mediaMap.has(url)) return;
  try {
    const resp = await fetchFn(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = await resp.arrayBuffer();
    let fname = getFilename(url);
    if (!/\.[^.]+$/.test(fname)) {
      const ct = (resp.headers.get('content-type') || '').split(';')[0].trim();
      const ext = CONTENT_TYPE_TO_EXT[ct];
      if (ext) fname += ext;
    }
    const base = fname.replace(/\.[^.]+$/, '');
    const ext = (fname.match(/\.[^.]+$/) || [''])[0];
    const used = [...mediaMap.values()];
    let cand = fname;
    let n = 1;
    while (used.includes(cand)) cand = `${base}_${n++}${ext}`;
    mediaMap.set(url, cand);
    zip.file(`${folder}media/${cand}`, buf);
  } catch (e) {
    console.warn(`SE-DL: failed to fetch ${url}: ${(e as Error).message}`);
  }
}
```

- [ ] **Step 4: Run tests — verify they pass**

```bash
bun test src/packager.test.ts
```

Expected: all 16 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/packager.ts src/packager.test.ts
git commit -m "feat: packager helpers — media URL collection, rewriting, and download"
```

---

## Task 5: Package Overlay ZIP

**Files:**
- Modify: `src/packager.ts` — add `packageOverlay`, `packageAlert`, `packageRegularWidget`
- Modify: `src/packager.test.ts` — add overlay packaging tests

- [ ] **Step 1: Add failing tests for `packageOverlay` to the bottom of `src/packager.test.ts`**

```typescript
// append to src/packager.test.ts
import { packageOverlay } from './packager.js';
import type { SEOverlay } from './client.js';

const WIDGET_VARS = {
  html: '<div>hello</div>',
  css: '.x { color: red; }',
  js: 'console.log("hi");',
  fields: { myField: { type: 'text', label: 'My Field' } },
  fieldData: { myField: 'value' },
};

const SINGLE_WIDGET_OVERLAY: SEOverlay = {
  _id: 'ovl1',
  name: 'Test Overlay',
  type: 'overlay',
  channel: '12345',
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
  settings: { size: { width: 1920, height: 1080 } },
  preview: 'https://preview.example.com/img.png',
  widgets: [{
    id: 'wgt1',
    type: 'staticimage',
    name: 'Test Widget',
    group: 'default',
    variables: WIDGET_VARS,
  }],
};

const MULTI_WIDGET_OVERLAY: SEOverlay = {
  ...SINGLE_WIDGET_OVERLAY,
  _id: 'ovl2',
  name: 'Multi Widget',
  widgets: [
    { id: 'w1', type: 'staticimage', name: 'Widget A', group: 'g', variables: WIDGET_VARS },
    { id: 'w2', type: 'staticimage', name: 'Widget B', group: 'g', variables: WIDGET_VARS },
  ],
};

const ALERT_OVERLAY: SEOverlay = {
  ...SINGLE_WIDGET_OVERLAY,
  _id: 'ovl3',
  name: 'Alert Box',
  widgets: [{
    id: 'ab1',
    type: 'se-widget-alert-box',
    name: 'Alert Box',
    group: 'alerts',
    variables: {
      follower: {
        html: '<div>follow</div>',
        css: '',
        js: '',
        fields: {},
        fieldData: {},
        variations: [],
      },
      subscriber: {
        html: '<div>sub</div>',
        css: '',
        js: '',
        fields: {},
        fieldData: {},
        variations: [{
          name: 'Tier 2',
          settings: { html: '<div>tier2</div>', css: '', js: '', fields: {}, fieldData: {} },
        }],
      },
    },
  }],
};

describe('packageOverlay', () => {
  beforeEach(() => {
    global.fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response);
  });

  test('produces a valid ZIP buffer', async () => {
    const buf = await packageOverlay(SINGLE_WIDGET_OVERLAY, fetch);
    expect(buf).toBeInstanceOf(Buffer);
    const zip = await JSZip.loadAsync(buf);
    expect(Object.keys(zip.files).length).toBeGreaterThan(0);
  });

  test('single-widget overlay: files are at root (no widgets/ prefix)', async () => {
    const buf = await packageOverlay(SINGLE_WIDGET_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.files['overlay_info.json']).toBeDefined();
    expect(zip.files['overlay_raw.json']).toBeDefined();
    expect(zip.files['widget_info.json']).toBeDefined();
    expect(zip.files['widget.html']).toBeDefined();
    expect(zip.files['widget.css']).toBeDefined();
    expect(zip.files['widget.js']).toBeDefined();
    expect(zip.files['fields.json']).toBeDefined();
    expect(zip.files['fieldData.json']).toBeDefined();
  });

  test('overlay_info.json contains expected fields', async () => {
    const buf = await packageOverlay(SINGLE_WIDGET_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    const info = JSON.parse(await zip.files['overlay_info.json'].async('string'));
    expect(info.id).toBe('ovl1');
    expect(info.name).toBe('Test Overlay');
    expect(info.channel).toBe('12345');
  });

  test('multi-widget overlay: files are under widgets/{name}/', async () => {
    const buf = await packageOverlay(MULTI_WIDGET_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.files['widgets/Widget A/widget_info.json']).toBeDefined();
    expect(zip.files['widgets/Widget A/widget.html']).toBeDefined();
    expect(zip.files['widgets/Widget B/widget_info.json']).toBeDefined();
  });

  test('alert box widget: per-type subfolders are created', async () => {
    const buf = await packageOverlay(ALERT_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.files['follower/widget.html']).toBeDefined();
    expect(zip.files['subscriber/widget.html']).toBeDefined();
  });

  test('alert box widget: variation subfolders are created', async () => {
    const buf = await packageOverlay(ALERT_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.files['subscriber/variations/Tier 2_0/widget.html']).toBeDefined();
    expect(zip.files['subscriber/variations/Tier 2_0/variation_info.json']).toBeDefined();
  });

  test('widget.html content matches variables.html', async () => {
    const buf = await packageOverlay(SINGLE_WIDGET_OVERLAY, fetch);
    const zip = await JSZip.loadAsync(buf);
    const html = await zip.files['widget.html'].async('string');
    expect(html).toBe('<div>hello</div>');
  });
});
```

- [ ] **Step 2: Run tests — verify the new tests fail**

```bash
bun test src/packager.test.ts
```

Expected: existing tests pass, new `packageOverlay` tests fail with import or undefined errors.

- [ ] **Step 3: Add `packageAlert`, `packageRegularWidget`, and `packageOverlay` to `src/packager.ts`**

Append these functions after the existing helpers:

```typescript
// append to src/packager.ts (after fetchMedia)

// ----- overlay packaging -----

async function packageAlert(
  zip: JSZip,
  vars: Record<string, unknown>,
  folderBase: string,
  fetchFn: typeof fetch,
): Promise<void> {
  for (const alertType of ALERT_TYPES) {
    const av = vars[alertType] as Record<string, unknown> | undefined;
    if (!av) continue;
    const folder = `${folderBase}${alertType}/`;
    const mediaMap = new Map<string, string>();
    if (av.html !== undefined) zip.file(`${folder}widget.html`, String(av.html));
    if (av.css !== undefined) zip.file(`${folder}widget.css`, String(av.css));
    if (av.js !== undefined) zip.file(`${folder}widget.js`, String(av.js));
    if (av.fields !== undefined) zip.file(`${folder}fields.json`, JSON.stringify(av.fields, null, 2));
    const fdUrls = collectMediaUrls(av.fieldData);
    if (av.graphics && typeof av.graphics === 'object' && (av.graphics as Record<string, unknown>).src) {
      fdUrls.add(String((av.graphics as Record<string, unknown>).src));
    }
    if (av.audio && typeof av.audio === 'object' && (av.audio as Record<string, unknown>).src) {
      fdUrls.add(String((av.audio as Record<string, unknown>).src));
    }
    for (const u of fdUrls) await fetchMedia(u, zip, mediaMap, folder, fetchFn);
    if (av.fieldData !== undefined) {
      zip.file(`${folder}fieldData.json`, JSON.stringify(rewriteMediaUrls(av.fieldData, mediaMap), null, 2));
    }
    const variations = (av.variations as Record<string, unknown>[] | undefined) ?? [];
    for (let vi = 0; vi < variations.length; vi++) {
      const vr = variations[vi];
      const vs = (vr.settings ?? {}) as Record<string, unknown>;
      const vname = `${sanitize(String(vr.name ?? `var${vi}`))}_${vi}`;
      const vf = `${folder}variations/${vname}/`;
      const vm = new Map<string, string>();
      if (vs.html !== undefined) zip.file(`${vf}widget.html`, String(vs.html));
      if (vs.css !== undefined) zip.file(`${vf}widget.css`, String(vs.css));
      if (vs.js !== undefined) zip.file(`${vf}widget.js`, String(vs.js));
      if (vs.fields !== undefined) zip.file(`${vf}fields.json`, JSON.stringify(vs.fields, null, 2));
      const vfUrls = collectMediaUrls(vs.fieldData);
      for (const u of vfUrls) await fetchMedia(u, zip, vm, vf, fetchFn);
      if (vs.fieldData !== undefined) {
        zip.file(`${vf}fieldData.json`, JSON.stringify(rewriteMediaUrls(vs.fieldData, vm), null, 2));
      }
      zip.file(`${vf}variation_info.json`, JSON.stringify({ name: vr.name, index: vi }, null, 2));
    }
  }
}

async function packageRegularWidget(
  zip: JSZip,
  widget: SEWidget,
  folderBase: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const mediaMap = new Map<string, string>();
  const urls = collectMediaUrls(widget);
  for (const u of urls) await fetchMedia(u, zip, mediaMap, folderBase, fetchFn);
  const rewritten = rewriteMediaUrls(widget, mediaMap) as SEWidget;
  zip.file(`${folderBase}widget_data.json`, JSON.stringify(rewritten, null, 2));
  const wvars = (widget.variables ?? {}) as Record<string, unknown>;
  if (wvars.html !== undefined) zip.file(`${folderBase}widget.html`, String(wvars.html));
  if (wvars.css !== undefined) zip.file(`${folderBase}widget.css`, String(wvars.css));
  if (wvars.js !== undefined) zip.file(`${folderBase}widget.js`, String(wvars.js));
  if (wvars.fields !== undefined) zip.file(`${folderBase}fields.json`, JSON.stringify(wvars.fields, null, 2));
  if (wvars.fieldData !== undefined) {
    zip.file(`${folderBase}fieldData.json`, JSON.stringify(rewriteMediaUrls(wvars.fieldData, mediaMap), null, 2));
  }
  if (mediaMap.size > 0) {
    const idx: Record<string, string> = {};
    for (const [orig, local] of mediaMap) idx[orig] = `media/${local}`;
    zip.file(`${folderBase}media_index.json`, JSON.stringify(idx, null, 2));
  }
}

export async function packageOverlay(overlay: SEOverlay, fetchFn: typeof fetch): Promise<Buffer> {
  const zip = new JSZip();
  const safeName = sanitize(overlay.name ?? overlay._id ?? 'overlay');
  zip.file('overlay_info.json', JSON.stringify({
    id: overlay._id,
    name: overlay.name,
    type: overlay.type,
    settings: overlay.settings,
    createdAt: overlay.createdAt,
    updatedAt: overlay.updatedAt,
    channel: overlay.channel,
    preview: overlay.preview,
  }, null, 2));
  zip.file('overlay_raw.json', JSON.stringify(overlay, null, 2));
  const widgets = overlay.widgets ?? [];
  const usedNames: Record<string, boolean> = {};
  for (let wi = 0; wi < widgets.length; wi++) {
    const w = widgets[wi];
    const rawName = w.name ?? w.type ?? `widget${wi}`;
    let key = sanitize(rawName);
    let n = 1;
    while (usedNames[key]) key = `${sanitize(rawName)}_${n++}`;
    usedNames[key] = true;
    const prefix = widgets.length > 1 ? `widgets/${key}/` : '';
    zip.file(`${prefix}widget_info.json`, JSON.stringify({ id: w.id, type: w.type, name: w.name, group: w.group, index: wi }, null, 2));
    if (w.type === 'se-widget-alert-box') {
      await packageAlert(zip, w.variables ?? {}, prefix, fetchFn);
    } else {
      await packageRegularWidget(zip, w, prefix, fetchFn);
    }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
```

- [ ] **Step 4: Run tests — verify all pass**

```bash
bun test src/packager.test.ts
```

Expected: all tests pass (helpers + overlay packaging).

- [ ] **Step 5: Commit**

```bash
git add src/packager.ts src/packager.test.ts
git commit -m "feat: packageOverlay — ZIP assembly with alert box and regular widget support"
```

---

## Task 6: Package Media Library ZIP

**Files:**
- Modify: `src/packager.ts` — add `packageMediaLibrary`
- Modify: `src/packager.test.ts` — add media library tests

- [ ] **Step 1: Add failing tests to `src/packager.test.ts`**

```typescript
// append to src/packager.test.ts
import { packageMediaLibrary } from './packager.js';
import type { SEMediaItem } from './client.js';

const MEDIA_ITEMS: SEMediaItem[] = [
  { _id: 'm1', uuid: 'uuid-1', name: 'logo.png', type: 'image/png', size: 1024 },
  { _id: 'm2', uuid: 'uuid-2', name: 'alert.mp3', type: 'audio/mpeg', size: 2048 },
];

describe('packageMediaLibrary', () => {
  beforeEach(() => {
    global.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array([0, 1, 2]).buffer,
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response);
  });

  test('produces a valid ZIP buffer', async () => {
    const buf = await packageMediaLibrary(MEDIA_ITEMS, fetch);
    expect(buf).toBeInstanceOf(Buffer);
    const zip = await JSZip.loadAsync(buf);
    expect(Object.keys(zip.files).length).toBeGreaterThan(0);
  });

  test('all files placed under media_library/ folder', async () => {
    const buf = await packageMediaLibrary(MEDIA_ITEMS, fetch);
    const zip = await JSZip.loadAsync(buf);
    const paths = Object.keys(zip.files);
    for (const p of paths) {
      if (!zip.files[p].dir) expect(p).toMatch(/^media_library\//);
    }
  });

  test('manifest.json contains count, fetched, failed, and files array', async () => {
    const buf = await packageMediaLibrary(MEDIA_ITEMS, fetch);
    const zip = await JSZip.loadAsync(buf);
    const manifest = JSON.parse(await zip.files['media_library/manifest.json'].async('string'));
    expect(manifest.count).toBe(2);
    expect(manifest.fetched).toBe(2);
    expect(manifest.failed).toBe(0);
    expect(manifest.files).toHaveLength(2);
    expect(manifest.files[0].original).toBe('logo.png');
    expect(manifest.files[0].uuid).toBe('uuid-1');
  });

  test('failed downloads appear in manifest with error field', async () => {
    global.fetch = async () => ({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers(),
    } as unknown as Response);
    const buf = await packageMediaLibrary(MEDIA_ITEMS, fetch);
    const zip = await JSZip.loadAsync(buf);
    const manifest = JSON.parse(await zip.files['media_library/manifest.json'].async('string'));
    expect(manifest.fetched).toBe(0);
    expect(manifest.failed).toBe(2);
    expect(manifest.files[0].error).toBeDefined();
  });

  test('calls onProgress with 0 at start and 100 at end', async () => {
    const calls: number[] = [];
    await packageMediaLibrary(MEDIA_ITEMS, fetch, (pct) => calls.push(pct));
    expect(calls[0]).toBe(0);
    expect(calls[calls.length - 1]).toBe(100);
  });

  test('deduplicates files with the same name', async () => {
    const dupes: SEMediaItem[] = [
      { _id: 'm1', uuid: 'u1', name: 'image.png', type: 'image/png', size: 100 },
      { _id: 'm2', uuid: 'u2', name: 'image.png', type: 'image/png', size: 100 },
    ];
    const buf = await packageMediaLibrary(dupes, fetch);
    const zip = await JSZip.loadAsync(buf);
    expect(zip.files['media_library/image.png']).toBeDefined();
    expect(zip.files['media_library/image_1.png']).toBeDefined();
  });
});
```

- [ ] **Step 2: Run tests — verify new tests fail**

```bash
bun test src/packager.test.ts
```

Expected: existing tests pass, new `packageMediaLibrary` tests fail.

- [ ] **Step 3: Add `packageMediaLibrary` to `src/packager.ts`**

Append after `packageOverlay`:

```typescript
// append to src/packager.ts

export async function packageMediaLibrary(
  items: SEMediaItem[],
  fetchFn: typeof fetch,
  onProgress?: (pct: number) => void,
): Promise<Buffer> {
  const zip = new JSZip();
  const folder = zip.folder('media_library')!;
  const usedNames: Record<string, boolean> = {};
  const manifest: Array<Record<string, unknown>> = [];
  let fetched = 0;
  let failed = 0;
  onProgress?.(0);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const displayName = it.name ?? it.uuid ?? `file_${i}`;
    const url = it.url ?? `https://cdn.streamelements.com/uploads/${it.uuid}`;
    try {
      const resp = await fetchFn(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      let nm = sanitize(displayName);
      if (!/\.[^.]+$/.test(nm)) {
        const ct = (it.type || (resp.headers.get('content-type') ?? '')).split(';')[0].trim();
        const ext = CONTENT_TYPE_TO_EXT[ct];
        if (ext && !nm.endsWith(ext)) nm += ext;
      }
      const base = nm.replace(/\.[^.]+$/, '');
      const ext = (nm.match(/\.[^.]+$/) || [''])[0];
      let cand = nm;
      let n = 1;
      while (usedNames[cand]) cand = `${base}_${n++}${ext}`;
      usedNames[cand] = true;
      folder.file(cand, buf);
      manifest.push({ original: displayName, saved: cand, uuid: it.uuid, size: it.size, type: it.type, url });
      fetched++;
    } catch (e) {
      failed++;
      manifest.push({ original: displayName, uuid: it.uuid, error: (e as Error).message, url });
    }
    onProgress?.(Math.round(((i + 1) / items.length) * 100));
  }
  folder.file('manifest.json', JSON.stringify({ count: items.length, fetched, failed, files: manifest }, null, 2));
  return zip.generateAsync(
    { type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } },
    (meta) => onProgress?.(Math.round(meta.percent)),
  );
}
```

- [ ] **Step 4: Run all tests — verify everything passes**

```bash
bun test
```

Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/packager.ts src/packager.test.ts
git commit -m "feat: packageMediaLibrary — bulk ZIP with manifest and progress callback"
```

---

## Task 7: CLI

**Files:**
- Create: `src/cli.ts`

No unit tests for the CLI — it's a thin orchestration layer best verified by manual smoke test in Task 8.

- [ ] **Step 1: Create `src/cli.ts`**

```typescript
#!/usr/bin/env node
// src/cli.ts
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEClient, SEApiError } from './client.js';
import { packageOverlay, packageMediaLibrary } from './packager.js';

// ----- arg helpers -----

const argv = process.argv.slice(2);

function getFlag(flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : undefined;
}

function hasFlag(flag: string): boolean {
  return argv.includes(flag);
}

function outDir(): string {
  return getFlag('--out') ?? './se-downloads';
}

// ----- JWT resolution -----

function resolveJwt(): string {
  const fromFlag = getFlag('--jwt');
  if (fromFlag) return fromFlag;
  if (process.env.SE_JWT) return process.env.SE_JWT;
  try {
    const cfg = JSON.parse(readFileSync('.se-downloader.json', 'utf8')) as { jwt?: string };
    if (cfg.jwt) return cfg.jwt;
  } catch { /* config file is optional */ }
  console.error(
    'Error: no JWT found.\n' +
    'Provide it via:\n' +
    '  --jwt <token>\n' +
    '  SE_JWT environment variable\n' +
    '  .se-downloader.json → { "jwt": "eyJ..." }'
  );
  process.exit(1);
}

// ----- commands -----

async function cmdOverlaysList(): Promise<void> {
  const client = new SEClient(resolveJwt());
  const overlays = await client.listOverlays();
  if (hasFlag('--json')) {
    console.log(JSON.stringify(overlays, null, 2));
    return;
  }
  console.log(`Found ${overlays.length} overlay(s):`);
  for (const ov of overlays) console.log(`  - ${ov.name} (id: ${ov._id})`);
}

async function cmdOverlaysDownload(): Promise<void> {
  const client = new SEClient(resolveJwt());
  const dir = outDir();
  mkdirSync(dir, { recursive: true });

  let targets;
  if (hasFlag('--all')) {
    targets = await client.listOverlays();
  } else {
    const id = getFlag('--id');
    if (!id) {
      console.error('Error: provide --id <overlayId> or --all');
      process.exit(2);
    }
    const ov = await client.getOverlay(id);
    targets = [ov];
  }

  const summaries: Array<{ id: string; name: string; file: string }> = [];
  for (let i = 0; i < targets.length; i++) {
    const summary = targets[i];
    process.stdout.write(`Downloading (${i + 1}/${targets.length}): ${summary.name ?? summary._id}...`);
    const full = await client.getOverlay(summary._id);
    const buf = await packageOverlay(full, fetch);
    const safeName = summary.name?.replace(/[^\w\s.-]/g, '_').trim() ?? summary._id;
    const outPath = join(dir, `${safeName}.zip`);
    writeFileSync(outPath, buf);
    console.log(` ✓ ${outPath}`);
    summaries.push({ id: summary._id, name: summary.name, file: outPath });
    if (i < targets.length - 1) await new Promise((r) => setTimeout(r, 400));
  }

  if (hasFlag('--json')) console.log(JSON.stringify(summaries, null, 2));
  else console.log(`\nDone! ${summaries.length} overlay(s) saved to ${dir}/`);
}

async function cmdMediaDownload(): Promise<void> {
  const client = new SEClient(resolveJwt());
  const dir = outDir();
  mkdirSync(dir, { recursive: true });

  const typeFlag = getFlag('--type') as 'image' | 'audio' | 'video' | undefined;
  process.stdout.write('Listing media files...');
  const items = [];
  for await (const item of client.listMedia({ type: typeFlag })) items.push(item);
  console.log(` ${items.length} file(s)`);

  const ts = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
  const zipName = `se-media-library-${ts}.zip`;
  const outPath = join(dir, zipName);

  const buf = await packageMediaLibrary(items, fetch, (pct) => {
    process.stdout.write(`\rDownloading... ${pct}%`);
  });
  writeFileSync(outPath, buf);
  console.log(`\nSaved: ${outPath}`);
}

// ----- dispatch -----

async function main(): Promise<void> {
  const cmd = argv[0];
  const sub = argv[1];

  if (cmd === 'overlays' && sub === 'list') return cmdOverlaysList();
  if (cmd === 'overlays' && sub === 'download') return cmdOverlaysDownload();
  if (cmd === 'media' && sub === 'download') return cmdMediaDownload();

  console.error(
    'Usage:\n' +
    '  se-downloader overlays list [--json]\n' +
    '  se-downloader overlays download (--id <id> | --all) [--out <dir>] [--json]\n' +
    '  se-downloader media download [--type image|audio|video] [--out <dir>]\n' +
    '\nAuth (in order of precedence):\n' +
    '  --jwt <token>  |  SE_JWT env var  |  .se-downloader.json { "jwt": "..." }'
  );
  process.exit(1);
}

main().catch((err: unknown) => {
  if (err instanceof SEApiError) {
    console.error(`API error ${err.status}: ${err.message}`);
    process.exit(err.status === 401 ? 1 : 2);
  }
  console.error('Error:', err instanceof Error ? err.message : String(err));
  process.exit(2);
});
```

- [ ] **Step 2: Run all tests to confirm nothing broken**

```bash
bun test
```

Expected: all tests still pass.

- [ ] **Step 3: Commit**

```bash
git add src/cli.ts
git commit -m "feat: CLI — overlays list/download and media download commands"
```

---

## Task 8: Public Index + Build

**Files:**
- Create: `src/index.ts`

- [ ] **Step 1: Create `src/index.ts`**

```typescript
// src/index.ts
export { SEClient, SEApiError } from './client.js';
export type { SEOverlaySummary, SEOverlay, SEWidget, SEMediaItem } from './client.js';
export { packageOverlay, packageMediaLibrary } from './packager.js';
export { decodeJwt, validateJwt, cleanToken } from './auth.js';
export type { JwtPayload, AuthInfo } from './auth.js';
```

- [ ] **Step 2: Run all tests one final time**

```bash
bun test
```

Expected: all tests pass. Note: no test imports from `index.ts` since it's purely re-exports.

- [ ] **Step 3: Build the project**

```bash
bun run build
```

Expected: `dist/` created with `index.js`, `index.d.ts`, `cli.js` (executable), `auth.js`, `client.js`, `packager.js` and their `.d.ts` files.

- [ ] **Step 4: Smoke test the CLI via bun dev (no JWT needed for help)**

```bash
bun run dev
```

Expected output:
```
Usage:
  se-downloader overlays list [--json]
  se-downloader overlays download (--id <id> | --all) [--out <dir>] [--json]
  se-downloader media download [--type image|audio|video] [--out <dir>]

Auth (in order of precedence):
  --jwt <token>  |  SE_JWT env var  |  .se-downloader.json { "jwt": "..." }
```

- [ ] **Step 5: Smoke test the built CLI**

```bash
node dist/cli.js
```

Expected: same help output.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts dist/
git commit -m "feat: public index re-exports and initial build"
```

---

## Self-Review

**Spec coverage check:**
- ✅ `cleanToken`, `decodeJwt`, `validateJwt` — Task 2
- ✅ `SEClient` with `listOverlays`, `getOverlay`, `listMedia` (paginated generator) — Task 3
- ✅ All SE type definitions (`SEOverlaySummary`, `SEOverlay`, `SEWidget`, `SEMediaItem`) — Task 3
- ✅ `SEApiError` with `.status` — Task 3
- ✅ `collectMediaUrls`, `rewriteMediaUrls`, `sanitize`, `fetchMedia` — Task 4
- ✅ `packageOverlay` with alert box + regular widget + variations — Task 5
- ✅ `packageMediaLibrary` with manifest + progress + deduplication — Task 6
- ✅ CLI: `overlays list`, `overlays download --id/--all`, `media download --type` — Task 7
- ✅ JWT from `--jwt` / `SE_JWT` / `.se-downloader.json` — Task 7
- ✅ Exit codes (1 = auth, 2 = API/other) — Task 7
- ✅ Public library API re-exports — Task 8

**Type consistency check:**
- `AuthInfo.jwt` returned by `validateJwt` → used as `this._jwt` in `SEClient` ✅
- `SEClient.channelId` set from `AuthInfo.channelId` ✅
- `packageOverlay(overlay: SEOverlay, fetchFn: typeof fetch)` — `SEOverlay` defined in Task 3 ✅
- `packageMediaLibrary(items: SEMediaItem[], fetchFn: typeof fetch, onProgress?)` — `SEMediaItem` defined in Task 3 ✅
- `fetchMedia(..., fetchFn: typeof fetch)` — same `fetch` type throughout ✅
- `rewriteMediaUrls(obj, mediaMap: Map<string, string>)` used consistently ✅
