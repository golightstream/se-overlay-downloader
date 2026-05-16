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

    await expect(fetchMedia('https://example.com/missing.png', zip, mediaMap, '', fetch)).resolves.toBeUndefined();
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
