/**
 * Extracts game icons from the Godot pack in Melvor2.exe into public/icons/ (original folder layout, embedded
 * lossless PNG/WebP bytes copied as-is, never re-encoded) and writes public/icons/manifest.json.
 *   npm run extract-icons                 (auto-detects the Steam install)
 *   npm run extract-icons -- "D:/.../Melvor2.exe"
 *   npm run extract-icons -- --all        (also scenery: Backgrounds/, Quests/ and files over 80 KB)
 *
 * By default scenery is skipped to keep the shipped bundle small (lossless WebP backgrounds are 0.5-4 MB each);
 * icons are all well below the limit.
 *
 * Sources: every res:// image referenced in gamedata/raw/MelvorBase.json (run extract-gamedata first), all of
 * Assets/Icons/** (skill/navigation icons) and top-level Assets/*_<size>.png skill icons.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { findExe, openPack } from './lib/godot-pack.ts';

const OUT = 'public/icons';
const PREFIX = 'res://Assets/';
const ALL = process.argv.includes('--all');
const MAX_BYTES = 80 * 1024;
const SCENERY_DIRS = ['Backgrounds/', 'Quests/'];
const IMAGE_EXT = /\.(png|webp|jpe?g|svg)$/i;

// Godot 4 CompressedTexture2D layout: "GST2", version, width, height, flags, mipmap_limit, 3 reserved u32,
// then data_format u32 (0 image/VRAM, 1 PNG, 2 WebP, 3 basis), u16 w, u16 h, u32 mipmaps, u32 image format,
// then (mipmaps + 1) x { u32 size, bytes }. The first blob is the full-resolution image.
function decodeCtex(buf: Buffer): { ext: 'png' | 'webp'; data: Buffer } | { skip: string } {
  if (buf.toString('latin1', 0, 4) !== 'GST2') return { skip: 'not-gst2' };
  const dataFormat = buf.readUInt32LE(36);
  if (dataFormat !== 1 && dataFormat !== 2) return { skip: `data-format-${dataFormat}` };
  const size = buf.readUInt32LE(52);
  const data = buf.subarray(56, 56 + size);
  const magic = data.toString('latin1', 0, 4);
  if (dataFormat === 1 && magic === '\x89PNG') return { ext: 'png', data };
  if (dataFormat === 2 && magic === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', data };
  return { skip: 'bad-magic' };
}

const raw = readFileSync('gamedata/raw/MelvorBase.json', 'utf8').replace(/^\uFEFF/, '');
const wanted = new Set<string>();
for (const m of raw.matchAll(/res:\/\/Assets\/[^"]+/g)) if (IMAGE_EXT.test(m[0])) wanted.add(m[0]);

const pack = openPack(findExe(process.argv.slice(2).find((a) => !a.startsWith('--'))));
try {
  for (const path of pack.entries.keys()) {
    if (!path.endsWith('.import')) continue;
    const src = path.slice(0, -'.import'.length);
    if (!IMAGE_EXT.test(src)) continue;
    if (src.startsWith('Assets/Icons/') || /^Assets\/[^/]+_\d+\.png$/.test(src)) wanted.add('res://' + src);
  }

  rmSync(OUT, { recursive: true, force: true });
  const manifest: Record<string, string> = {};
  const perFolder = new Map<string, { count: number; bytes: number }>();
  const formats = new Map<string, number>();
  const skipped: Record<string, string[]> = {};
  const unresolved: string[] = [];
  let total = 0;

  for (const res of [...wanted].sort()) {
    const rel = res.slice(PREFIX.length);
    if (!res.startsWith(PREFIX)) { unresolved.push(res); continue; }
    const importPath = `Assets/${rel}.import`;
    if (!pack.entries.has(importPath)) { unresolved.push(res); continue; }
    const m = /^path="res:\/\/([^"]+\.ctex)"/m.exec(pack.read(importPath).toString('utf8'));
    if (!m || !pack.entries.has(m[1]!)) { (skipped['no-ctex'] ??= []).push(res); continue; }
    const out = decodeCtex(pack.read(m[1]!));
    if ('skip' in out) { (skipped[out.skip] ??= []).push(res); continue; }
    if (!ALL && (SCENERY_DIRS.some((d) => rel.startsWith(d)) || out.data.length > MAX_BYTES)) { (skipped['scenery/too-large'] ??= []).push(res); continue; }
    const outRel = rel.replace(/\.[^.]+$/, '') + '.' + out.ext;
    const outPath = join(OUT, outRel);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, out.data);
    manifest[res] = 'icons/' + outRel;
    const folder = rel.includes('/') ? rel.split('/')[0]! : '(root)';
    const f = perFolder.get(folder) ?? { count: 0, bytes: 0 };
    f.count++; f.bytes += out.data.length;
    perFolder.set(folder, f);
    formats.set(out.ext, (formats.get(out.ext) ?? 0) + 1);
    total += out.data.length;
  }

  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  console.log(`Wrote ${Object.keys(manifest).length} icons, ${(total / 1048576).toFixed(2)} MB to ${OUT}`);
  console.log('Formats:', Object.fromEntries(formats));
  for (const [f, v] of [...perFolder].sort()) console.log(`  ${f}: ${v.count} files, ${(v.bytes / 1048576).toFixed(2)} MB`);
  for (const [why, list] of Object.entries(skipped)) console.log(`Skipped (${why}): ${list.length}`, list.slice(0, 5));
  if (unresolved.length) console.log(`Unresolved (no .import in pack): ${unresolved.length}`, unresolved.slice(0, 10));
  if (total > 40 * 1048576) console.log('WARNING: over 40 MB');
} finally {
  pack.close();
}
