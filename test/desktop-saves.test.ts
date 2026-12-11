import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { findSavesFolders, newestSave, readSave, createSaveWatcher } = require('../desktop/src/saves.cjs');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'melvor-saves-'))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (rel: string, content: string, mtimeSec?: number) => {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content);
  if (mtimeSec !== undefined) utimesSync(p, mtimeSec, mtimeSec);
  return p;
};

describe('findSavesFolders', () => {
  it('finds saves folders up to 4 levels deep and ignores look-alikes', () => {
    mkdirSync(join(root, 'steam', '123', 'saves'), { recursive: true });
    mkdirSync(join(root, 'steam', '123', 'save_backups'), { recursive: true });
    mkdirSync(join(root, 'a', 'b', 'c', 'saves'), { recursive: true });
    mkdirSync(join(root, 'a', 'b', 'c', 'd', 'saves'), { recursive: true });
    const found = findSavesFolders(root).sort();
    expect(found).toEqual([join(root, 'a', 'b', 'c', 'saves'), join(root, 'steam', '123', 'saves')].sort());
  });
  it('accepts the saves folder itself, or a folder holding save files', () => {
    const saves = join(root, 'steam', '1', 'saves');
    mkdirSync(saves, { recursive: true });
    expect(findSavesFolders(saves)).toEqual([saves]);
    put('loose/save_x.sav', 'a');
    expect(findSavesFolders(join(root, 'loose'))).toEqual([join(root, 'loose')]);
  });
  it('returns nothing for a missing root', () => {
    expect(findSavesFolders(join(root, 'nope'))).toEqual([]);
  });
});

describe('newestSave', () => {
  it('picks the newest save_*.sav by mtime and skips .bak and .tmp', () => {
    put('s/saves/save_a.sav', 'old', 1000);
    put('s/saves/save_b.sav', 'new', 2000);
    put('s/saves/save_b.bak', 'bak', 3000);
    put('s/saves/save_b.tmp', 'tmp', 4000);
    put('s/saves/other.sav', 'x', 5000);
    const best = newestSave([join(root, 's', 'saves')]);
    expect(best?.name).toBe('save_b.sav');
    expect(best?.size).toBe(3);
  });
  it('spans several folders', () => {
    put('x/saves/save_1.sav', 'a', 1000);
    put('y/saves/save_2.sav', 'b', 2000);
    expect(newestSave([join(root, 'x', 'saves'), join(root, 'y', 'saves')])?.name).toBe('save_2.sav');
  });
  it('returns null when empty', () => {
    expect(newestSave([])).toBeNull();
  });
});

describe('readSave', () => {
  it('reads the bytes', async () => {
    const p = put('s/saves/save_a.sav', 'hello');
    const info = newestSave([join(root, 's', 'saves')])!;
    const msg = await readSave(info, { retryMs: 5 });
    expect(msg.path).toBe(p);
    expect(Buffer.from(msg.bytes).toString()).toBe('hello');
  });
  it('retries once after a failure', async () => {
    put('s/saves/save_a.sav', 'hello');
    const info = newestSave([join(root, 's', 'saves')])!;
    const real = require('node:fs');
    let calls = 0;
    const fs = {
      ...real,
      readFileSync: (...a: unknown[]) => {
        if (calls++ === 0) throw new Error('EBUSY');
        return real.readFileSync(...a);
      },
    };
    const msg = await readSave(info, { fs, retryMs: 5 });
    expect(calls).toBe(2);
    expect(msg.bytes.length).toBe(5);
  });
  it('gives up after the second failure', async () => {
    const info = { name: 'save_x.sav', path: join(root, 'missing.sav'), mtimeMs: 0, size: 0 };
    await expect(readSave(info, { retryMs: 5 })).rejects.toThrow();
  });
});

describe('createSaveWatcher', () => {
  it('emits on start, then only when the file changes', async () => {
    put('steam/1/saves/save_a.sav', 'one', 1000);
    const seen: string[] = [];
    const w = createSaveWatcher({
      getRoot: () => root,
      onSave: (m: { bytes: Uint8Array }) => seen.push(Buffer.from(m.bytes).toString()),
      debounceMs: 20,
      pollMs: 40,
      rescanMs: 1000,
      retryMs: 5,
    });
    w.start();
    try {
      await wait(200);
      expect(seen).toEqual(['one']);
      expect(w.getLatest()?.name).toBe('save_a.sav');
      expect(w.getStatus().folders).toHaveLength(1);
      await wait(150);
      expect(seen).toEqual(['one']);
      put('steam/1/saves/save_a.sav', 'two!', 2000);
      await wait(300);
      expect(seen).toEqual(['one', 'two!']);
      expect(w.getStatus().lastFile).toBe('save_a.sav');
    } finally {
      w.stop();
    }
  });
  it('does not switch to another character while the last file is being swapped', async () => {
    put('steam/1/saves/save_a.sav', 'one', 1000);
    put('steam/1/saves/save_b.sav', 'other', 900);
    const seen: string[] = [];
    const w = createSaveWatcher({
      getRoot: () => root,
      onSave: (m: { name: string }) => seen.push(m.name),
      debounceMs: 10,
      pollMs: 30,
      rescanMs: 5000,
      retryMs: 5,
    });
    w.start();
    try {
      await wait(150);
      expect(seen).toEqual(['save_a.sav']);
      rmSync(join(root, 'steam/1/saves/save_a.sav'));
      await wait(200); // within the grace period: save_b must not be emitted
      expect(seen).toEqual(['save_a.sav']);
      put('steam/1/saves/save_a.sav', 'one again', 2000);
      await wait(200);
      expect(seen).toEqual(['save_a.sav', 'save_a.sav']);
    } finally {
      w.stop();
    }
  });
  it('reports an error when there is no saves folder', () => {
    const w = createSaveWatcher({ getRoot: () => root, onSave: () => {}, pollMs: 1000, rescanMs: 1000 });
    w.start();
    try {
      expect(w.getStatus().error).toMatch(/No "saves" folder/);
    } finally {
      w.stop();
    }
  });
});
