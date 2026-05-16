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
    const variations = Array.isArray(av.variations) ? (av.variations as Record<string, unknown>[]) : [];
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
