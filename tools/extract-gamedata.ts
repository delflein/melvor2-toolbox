/**
 * Extracts the game's data package and English strings from the Godot pack embedded in Melvor2.exe.
 * Run after every game update:
 *   npm run extract-gamedata                      (auto-detects the Steam install)
 *   npm run extract-gamedata -- "D:/.../Melvor2.exe"
 *
 * Writes gamedata/raw/{MelvorBase.json, en_GB.po, meta.json}. Raw files are git-ignored;
 * the compact data the app ships is built from them in a later step.
 */
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findExe, openPack } from './lib/godot-pack.ts';

const OUT_DIR = 'gamedata/raw';
const WANTED = new Map([
  ['Data/Packages/MelvorBase.json', 'MelvorBase.json'],
  ['Locale/en_GB.po', 'en_GB.po'],
  ['project.binary', null], // read for version info only
]);

function readProjectString(project: Buffer, key: string): string | null {
  const i = project.indexOf(key);
  if (i < 0) return null;
  // Variant: u32 total len, u32 type (4 = String), u32 strlen, bytes
  let p = i + key.length + 4;
  if (project.readUInt32LE(p) !== 4) return null;
  const len = project.readUInt32LE(p + 4);
  p += 8;
  return project.subarray(p, p + len).toString('utf8');
}

const exe = findExe(process.argv[2]);
const pack = openPack(exe);
try {
  const size = pack.exeSize;
  const packVersion = pack.packFormat;
  const godot = pack.godotVersion;
  const found = new Map<string, Buffer>();
  for (const path of WANTED.keys()) found.set(path, pack.read(path));

  mkdirSync(OUT_DIR, { recursive: true });
  for (const [path, outName] of WANTED) {
    const data = found.get(path);
    if (!data) throw new Error(`${path} not found in pack`);
    if (outName) writeFileSync(join(OUT_DIR, outName), data);
  }
  const project = found.get('project.binary')!;
  const meta = {
    gameVersion: readProjectString(project, 'application/config/version'),
    gameSubversion: readProjectString(project, 'application/config/subversion'),
    godotVersion: godot,
    packFormat: packVersion,
    exeSize: size,
    exeModified: statSync(exe).mtime.toISOString(),
    extractedAt: new Date().toISOString(),
  };
  writeFileSync(join(OUT_DIR, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  console.log(`Extracted from ${exe}`);
  console.log(meta);
  for (const [path, outName] of WANTED) if (outName) console.log(`  ${path} -> ${OUT_DIR}/${outName} (${found.get(path)!.length} bytes)`);
} finally {
  pack.close();
}
