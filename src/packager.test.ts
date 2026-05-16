// src/packager.test.ts
import { describe, test, expect, beforeEach } from 'bun:test';
import JSZip from 'jszip';
import {
  sanitize, getFilename, looksLikeMediaUrl, collectMediaUrls,
  rewriteMediaUrls, fetchMedia, packageOverlay, packageMediaLibrary,
} from './packager.js';
import type { SEOverlay, SEMediaItem } from './client.js';

// Bun's typeof fetch includes a `preconnect` property not present on plain functions.
// Cast through unknown to assign mock functions to global.fetch.
type FetchLike = (_url: string | URL | Request, _init?: RequestInit) => Promise<Response>;
const asFetch = (fn: FetchLike) => fn as unknown as typeof fetch;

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
    global.fetch = asFetch(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response));

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://example.com/image.png')).toBe('image.png');
    expect(zip.files['media/image.png']).toBeDefined();
  });
  test('infers extension from Content-Type when URL has no extension', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = asFetch(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'audio/mpeg' }),
    } as unknown as Response));

    await fetchMedia('https://cdn.streamelements.com/uploads/abc123', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://cdn.streamelements.com/uploads/abc123')).toBe('abc123.mp3');
  });
  test('deduplicates filenames when the same name already exists', async () => {
    const zip = new JSZip();
    const mediaMap = new Map([['https://example.com/other.png', 'image.png']]);
    global.fetch = asFetch(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response));

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);

    expect(mediaMap.get('https://example.com/image.png')).toBe('image_1.png');
  });
  test('skips already-fetched URL (idempotent)', async () => {
    const zip = new JSZip();
    const mediaMap = new Map([['https://example.com/image.png', 'image.png']]);
    let fetchCallCount = 0;
    global.fetch = asFetch(async () => { fetchCallCount++; return { ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response; });

    await fetchMedia('https://example.com/image.png', zip, mediaMap, '', fetch);
    expect(fetchCallCount).toBe(0);
  });
  test('is non-fatal — does not throw when fetch fails', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = asFetch(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response));

    await fetchMedia('https://example.com/missing.png', zip, mediaMap, '', fetch);
    expect(mediaMap.size).toBe(0);
  });
  test('adds file under a folder prefix', async () => {
    const zip = new JSZip();
    const mediaMap = new Map<string, string>();
    global.fetch = asFetch(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response));

    await fetchMedia('https://example.com/img.png', zip, mediaMap, 'widgets/myWidget/', fetch);
    expect(zip.files['widgets/myWidget/media/img.png']).toBeDefined();
  });
});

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
    global.fetch = asFetch(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: new Headers() } as unknown as Response));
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

const MEDIA_ITEMS: SEMediaItem[] = [
  { _id: 'm1', uuid: 'uuid-1', name: 'logo.png', type: 'image/png', size: 1024 },
  { _id: 'm2', uuid: 'uuid-2', name: 'alert.mp3', type: 'audio/mpeg', size: 2048 },
];

describe('packageMediaLibrary', () => {
  beforeEach(() => {
    global.fetch = asFetch(async () => ({
      ok: true,
      arrayBuffer: async () => new Uint8Array([0, 1, 2]).buffer,
      headers: new Headers({ 'content-type': 'image/png' }),
    } as unknown as Response));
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
    global.fetch = asFetch(async () => ({
      ok: false,
      status: 404,
      arrayBuffer: async () => new ArrayBuffer(0),
      headers: new Headers(),
    } as unknown as Response));
    const buf = await packageMediaLibrary(MEDIA_ITEMS, fetch);
    const zip = await JSZip.loadAsync(buf);
    const manifest = JSON.parse(await zip.files['media_library/manifest.json'].async('string'));
    expect(manifest.fetched).toBe(0);
    expect(manifest.failed).toBe(2);
    expect(manifest.files[0].error).toBeDefined();
  });

  test('calls onProgress with 0 at start and 100 at end', async () => {
    const calls: number[] = [];
    await packageMediaLibrary(MEDIA_ITEMS, fetch, (pct: number) => calls.push(pct));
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
