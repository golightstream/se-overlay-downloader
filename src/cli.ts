#!/usr/bin/env node
// src/cli.ts
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEClient, SEApiError, type SEOverlay } from './client.js';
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
    const cfg = JSON.parse(readFileSync('.se-overlay-downloader.json', 'utf8')) as { jwt?: string };
    if (cfg.jwt) return cfg.jwt;
  } catch { /* config file is optional */ }
  console.error(
    'Error: no JWT found.\n' +
    'Provide it via:\n' +
    '  --jwt <token>\n' +
    '  SE_JWT environment variable\n' +
    '  .se-overlay-downloader.json → { "jwt": "eyJ..." }'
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

  let targets: Array<{ _id: string; name: string }>;
  let prefetched: SEOverlay | null = null;
  if (hasFlag('--all')) {
    targets = await client.listOverlays();
  } else {
    const id = getFlag('--id');
    if (!id) {
      console.error('Error: provide --id <overlayId> or --all');
      process.exit(2);
    }
    prefetched = await client.getOverlay(id);
    targets = [prefetched];
  }

  const summaries: Array<{ id: string; name: string; file: string }> = [];
  for (let i = 0; i < targets.length; i++) {
    const summary = targets[i];
    process.stdout.write(`Downloading (${i + 1}/${targets.length}): ${summary.name ?? summary._id}...`);
    try {
      const full = prefetched ?? await client.getOverlay(summary._id);
      prefetched = null;
      const buf = await packageOverlay(full, fetch);
      const safeName = summary.name?.replace(/[^\w\s.-]/g, '_').trim() ?? summary._id;
      const outPath = join(dir, `${safeName}.zip`);
      writeFileSync(outPath, buf);
      console.log(` ✓ ${outPath}`);
      summaries.push({ id: summary._id, name: summary.name, file: outPath });
    } catch (e) {
      prefetched = null;
      console.error(` ✗ ${(e as Error).message}`);
    }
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

  const buf = await packageMediaLibrary(items, fetch, (pct: number) => {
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
    '  se-overlay-downloader overlays list [--json]\n' +
    '  se-overlay-downloader overlays download (--id <id> | --all) [--out <dir>] [--json]\n' +
    '  se-overlay-downloader media download [--type image|audio|video] [--out <dir>]\n' +
    '\nAuth (in order of precedence):\n' +
    '  --jwt <token>  |  SE_JWT env var  |  .se-overlay-downloader.json { "jwt": "..." }'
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
