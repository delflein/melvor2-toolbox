/** Reader for the Godot 4 pack (format v3/v4) embedded in Melvor2.exe. No native deps. */
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface PackEntry {
  path: string;
  offset: number;
  size: number;
  flags: number;
}

export interface GodotPack {
  exe: string;
  exeSize: number;
  packFormat: number;
  godotVersion: string;
  entries: Map<string, PackEntry>;
  read(path: string): Buffer;
  close(): void;
}

export function findExe(arg?: string): string {
  if (arg) return arg;
  const steamRoots = ['C:/Program Files (x86)/Steam', 'C:/Program Files/Steam'];
  const libraries = new Set<string>(steamRoots);
  for (const root of steamRoots) {
    const vdf = join(root, 'steamapps/libraryfolders.vdf');
    if (!existsSync(vdf)) continue;
    for (const m of readFileSync(vdf, 'utf8').matchAll(/"path"\s+"([^"]+)"/g)) {
      libraries.add(m[1]!.replace(/\\/g, '/'));
    }
  }
  for (const lib of libraries) {
    const exe = join(lib, 'steamapps/common/Melvor Idle 2/Melvor2.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error('Melvor2.exe not found. Pass its path as an argument.');
}

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, position + done);
    if (n === 0) throw new Error(`Unexpected EOF at ${position + done}`);
    done += n;
  }
  return buf;
}

/** Finds the embedded pack: search backwards for "GDPC" followed by pack format version 2..4. */
function findPackStart(fd: number, size: number): number {
  const chunk = 16 * 1024 * 1024;
  for (let end = size; end > 0; end -= chunk - 16) {
    const start = Math.max(0, end - chunk);
    const buf = readAt(fd, start, end - start);
    let i = buf.lastIndexOf('GDPC');
    while (i >= 0) {
      if (i + 8 <= buf.length) {
        const ver = buf.readUInt32LE(i + 4);
        const major = buf.readUInt32LE(i + 8);
        if (ver >= 2 && ver <= 4 && major === 4) return start + i;
      }
      i = i > 0 ? buf.lastIndexOf('GDPC', i - 1) : -1;
    }
  }
  throw new Error('Godot pack not found in executable');
}

export function openPack(exe: string): GodotPack {
  const fd = openSync(exe, 'r');
  try {
    const size = statSync(exe).size;
    const base = findPackStart(fd, size);
    const head = readAt(fd, base, 40);
    const packFormat = head.readUInt32LE(4);
    const godotVersion = `${head.readUInt32LE(8)}.${head.readUInt32LE(12)}.${head.readUInt32LE(16)}`;
    const flags = head.readUInt32LE(20);
    const fileBase = Number(head.readBigUInt64LE(24));
    if (packFormat < 3) throw new Error(`Unsupported pack format ${packFormat}`);
    if (flags & 1) throw new Error('Pack directory is encrypted');
    const dirOffset = Number(head.readBigUInt64LE(32));
    const relativeFiles = (flags & 2) !== 0;

    // Read the whole directory in one go (stream-parse from a big buffer).
    const dirStart = base + dirOffset;
    const dir = readAt(fd, dirStart, size - dirStart);
    let p = 0;
    const count = dir.readUInt32LE(p);
    p += 4;
    const entries = new Map<string, PackEntry>();
    for (let i = 0; i < count; i++) {
      const pathLen = dir.readUInt32LE(p);
      const path = dir.toString('utf8', p + 4, p + 4 + pathLen).replace(/\0+$/, '');
      p += 4 + pathLen;
      const offset = Number(dir.readBigUInt64LE(p));
      const length = Number(dir.readBigUInt64LE(p + 8));
      const fileFlags = dir.readUInt32LE(p + 32);
      p += 36;
      entries.set(path, { path, offset: (relativeFiles ? base + fileBase : 0) + offset, size: length, flags: fileFlags });
    }
    return {
      exe,
      exeSize: size,
      packFormat,
      godotVersion,
      entries,
      read(path: string): Buffer {
        const e = entries.get(path);
        if (!e) throw new Error(`${path} not found in pack`);
        if (e.flags & 1) throw new Error(`${path} is encrypted`);
        return readAt(fd, e.offset, e.size);
      },
      close() {
        closeSync(fd);
      },
    };
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}
