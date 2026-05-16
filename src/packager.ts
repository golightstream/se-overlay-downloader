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

export const ALERT_TYPES = [
  'follower', 'subscriber', 'tip', 'raid', 'cheer',
  'host', 'merch', 'purchase', 'charityCampaignDonation', 'primeSub',
] as const;

// Suppress unused import warnings — these types are used by Tasks 5 & 6
type _SEOverlay = SEOverlay;
type _SEWidget = SEWidget;
type _SEMediaItem = SEMediaItem;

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
