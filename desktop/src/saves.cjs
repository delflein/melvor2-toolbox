'use strict';
const nodeFs = require('node:fs');
const path = require('node:path');

const SAVE_FILE = /^save_.*\.sav$/i;
const MAX_DEPTH = 4;

/**
 * @typedef {{ name: string, path: string, mtimeMs: number, size: number }} SaveInfo
 * @typedef {{ name: string, path: string, mtimeMs: number, bytes: Uint8Array }} SaveMsg
 * @typedef {{ root: string, folders: string[], lastFile?: string, lastMtime?: number, error?: string }} WatchStatus
 */

/** Default location of the game's data folder. */
function defaultRoot(env = process.env) {
  const base = env.APPDATA || path.join(env.USERPROFILE || '', 'AppData', 'Roaming');
  return path.join(base, 'Games By Malcs', 'Melvor Idle 2');
}

/**
 * Every folder named `saves` below `root`, at most `maxDepth` levels deep (root's children are level 1).
 * @param {string} root
 * @param {{ fs?: typeof nodeFs, maxDepth?: number }} [opts]
 * @returns {string[]}
 */
function findSavesFolders(root, opts = {}) {
  const fs = opts.fs ?? nodeFs;
  const maxDepth = opts.maxDepth ?? MAX_DEPTH;
  /** @type {string[]} */
  const out = [];
  // The chosen folder may be a saves folder itself.
  try {
    if (path.basename(root).toLowerCase() === 'saves' || fs.readdirSync(root).some((n) => SAVE_FILE.test(n))) out.push(root);
  } catch {
    return out;
  }
  /** @param {string} dir @param {number} depth */
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase() === 'saves') out.push(full);
      else if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

/**
 * Newest `save_*.sav` (by mtime) across the folders. `.bak` and `.tmp` files never match.
 * @param {string[]} folders
 * @param {{ fs?: typeof nodeFs }} [opts]
 * @returns {SaveInfo | null}
 */
function newestSave(folders, opts = {}) {
  const fs = opts.fs ?? nodeFs;
  /** @type {SaveInfo | null} */
  let best = null;
  for (const dir of folders) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!SAVE_FILE.test(name)) continue;
      const p = path.join(dir, name);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (!best || st.mtimeMs > best.mtimeMs) best = { name, path: p, mtimeMs: st.mtimeMs, size: st.size };
      } catch {
        /* vanished between readdir and stat (the game swaps files while saving) */
      }
    }
  }
  return best;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Read a save, retrying once after `retryMs` if the read fails or the file changed size while reading.
 * @param {SaveInfo} info
 * @param {{ fs?: typeof nodeFs, retryMs?: number }} [opts]
 * @returns {Promise<SaveMsg>}
 */
async function readSave(info, opts = {}) {
  const fs = opts.fs ?? nodeFs;
  const retryMs = opts.retryMs ?? 500;
  const attempt = () => {
    const before = fs.statSync(info.path);
    const buf = fs.readFileSync(info.path);
    const after = fs.statSync(info.path);
    if (before.size !== after.size || buf.length !== after.size) throw new Error('file changed while reading');
    return { name: info.name, path: info.path, mtimeMs: after.mtimeMs, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.length) };
  };
  try {
    return attempt();
  } catch {
    await sleep(retryMs);
    return attempt();
  }
}

/**
 * Watches the game's save folders and reports the newest save whenever it changes.
 * fs.watch gives fast notice; a short mtime poll covers events that never arrive; folders are rescanned
 * periodically so a new character/profile folder is picked up.
 *
 * @param {{
 *   getRoot: () => string,
 *   onSave: (msg: SaveMsg) => void,
 *   onStatus?: (s: WatchStatus) => void,
 *   fs?: typeof nodeFs,
 *   debounceMs?: number, pollMs?: number, rescanMs?: number, retryMs?: number,
 * }} opts
 */
function createSaveWatcher(opts) {
  const fs = opts.fs ?? nodeFs;
  const debounceMs = opts.debounceMs ?? 300;
  const pollMs = opts.pollMs ?? 1000;
  const rescanMs = opts.rescanMs ?? 30_000;
  const retryMs = opts.retryMs ?? 500;

  /** @type {string[]} */
  let folders = [];
  /** @type {Map<string, import('node:fs').FSWatcher>} */
  const watchers = new Map();
  /** @type {SaveMsg | null} */
  let latest = null;
  let lastKey = '';
  /** @type {WatchStatus} */
  let status = { root: '', folders: [] };
  /** @type {NodeJS.Timeout | null} */
  let debounce = null;
  /** @type {NodeJS.Timeout | null} */
  let pollTimer = null;
  /** @type {NodeJS.Timeout | null} */
  let rescanTimer = null;
  let busy = false;
  /** When the last emitted file was first seen missing (the game swaps files while saving). */
  let missingSince = 0;
  const MISSING_GRACE_MS = 3000;
  let stopped = true;

  const setStatus = (patch) => {
    const next = { ...status, ...patch };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    opts.onStatus?.(status);
  };

  const schedule = () => {
    if (stopped) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void check(), debounceMs);
  };

  const syncWatchers = () => {
    for (const [dir, w] of watchers) {
      if (!folders.includes(dir)) {
        w.close();
        watchers.delete(dir);
      }
    }
    for (const dir of folders) {
      if (watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, () => schedule());
        w.on('error', () => {
          w.close();
          watchers.delete(dir);
        });
        watchers.set(dir, w);
      } catch {
        /* the poll still covers this folder */
      }
    }
  };

  const rescan = () => {
    const root = opts.getRoot();
    folders = findSavesFolders(root, { fs });
    syncWatchers();
    const error = folders.length ? undefined : `No "saves" folder found below ${root}`;
    setStatus({ root, folders, error });
  };

  async function check() {
    if (busy || stopped) return;
    busy = true;
    try {
      if (latest && !fs.existsSync(latest.path)) {
        // Mid-swap: another character's file could look newest. Wait before trusting the listing.
        missingSince = missingSince || Date.now();
        if (Date.now() - missingSince < MISSING_GRACE_MS) return;
      } else {
        missingSince = 0;
      }
      const info = newestSave(folders, { fs });
      if (!info) return;
      if (`${info.path}|${info.mtimeMs}|${info.size}` === lastKey) return;
      let msg;
      try {
        msg = await readSave(info, { fs, retryMs });
      } catch (e) {
        setStatus({ error: `Could not read ${info.name}: ${e instanceof Error ? e.message : String(e)}` });
        return;
      }
      const key = `${msg.path}|${msg.mtimeMs}|${msg.bytes.length}`;
      lastKey = key;
      latest = msg;
      setStatus({ lastFile: msg.name, lastMtime: msg.mtimeMs, error: undefined });
      opts.onSave(msg);
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      rescan();
      void check();
      pollTimer = setInterval(() => void check(), pollMs);
      rescanTimer = setInterval(rescan, rescanMs);
    },
    stop() {
      stopped = true;
      for (const w of watchers.values()) w.close();
      watchers.clear();
      for (const t of [debounce, pollTimer, rescanTimer]) if (t) clearTimeout(t);
      debounce = pollTimer = rescanTimer = null;
    },
    /** Forget what was emitted and rescan (after the root changed). */
    reset() {
      latest = null;
      lastKey = '';
      missingSince = 0;
      status = { root: status.root, folders: [] };
      rescan();
      void check();
    },
    getLatest: () => latest,
    getStatus: () => status,
  };
}

module.exports = { defaultRoot, findSavesFolders, newestSave, readSave, createSaveWatcher, SAVE_FILE };
