/**
 * IndexedDB persistence (idb-keyval), one database "melvor-toolbox", default object store.
 *
 * Keys:
 *   "profiles"        ProfileMeta[]
 *   "currentProfile"  string (profile id)
 *   "raw:<id>"        Uint8Array — latest save as originally imported (Brotli-compressed bytes), re-parseable
 *   "hidx:<id>"       number[] — snapshot timestamps, oldest first, max HISTORY_LIMIT
 *   "snap:<id>:<ts>"  PlayerState — one snapshot per key (a new save rewrites only one snapshot)
 *   "history:<id>"    legacy PlayerState[] (migrated to hidx/snap on first load, then deleted)
 *   "watchDir"        FileSystemDirectoryHandle (save-folder watch)
 */
import { createStore, get, set, del, type UseStore } from 'idb-keyval';
import type { PlayerState } from '../../model/player.ts';
import type { SnapshotPlan } from './history.ts';

export { HISTORY_LIMIT } from './history.ts';

export interface ProfileMeta {
  id: string;
  name: string;
  /** Character uuid from the save, if the profile was created by an import. */
  uuid: string | null;
  createdAt: number;
  updatedAt: number;
}

let store: UseStore | null = null;
const db = () => (store ??= createStore('melvor-toolbox', 'keyval'));

const rawKey = (id: string) => `raw:${id}`;
const histKey = (id: string) => `history:${id}`;
const idxKey = (id: string) => `hidx:${id}`;
const snapKey = (id: string, ts: number) => `snap:${id}:${ts}`;

export async function loadProfiles(): Promise<ProfileMeta[]> {
  return (await get<ProfileMeta[]>('profiles', db())) ?? [];
}
export const saveProfiles = (p: ProfileMeta[]) => set('profiles', p, db());
export async function loadCurrentProfileId(): Promise<string | null> {
  return (await get<string>('currentProfile', db())) ?? null;
}
export const saveCurrentProfileId = (id: string | null) =>
  id === null ? del('currentProfile', db()) : set('currentProfile', id, db());

export async function loadRaw(id: string): Promise<Uint8Array | null> {
  return (await get<Uint8Array>(rawKey(id), db())) ?? null;
}
export const saveRaw = (id: string, bytes: Uint8Array) => set(rawKey(id), bytes, db());

export async function loadHistoryIndex(id: string): Promise<number[]> {
  const idx = await get<number[]>(idxKey(id), db());
  if (idx) return idx;
  const legacy = await get<PlayerState[]>(histKey(id), db());
  if (!legacy) return [];
  // Migrate the old single-array layout.
  await Promise.all(legacy.map((s) => set(snapKey(id, s.meta.timestamp), s, db())));
  const ts = legacy.map((s) => s.meta.timestamp);
  await set(idxKey(id), ts, db());
  await del(histKey(id), db());
  return ts;
}

export async function loadHistory(id: string): Promise<PlayerState[]> {
  const idx = await loadHistoryIndex(id);
  const snaps = await Promise.all(idx.map((t) => get<PlayerState>(snapKey(id, t), db())));
  return snaps.filter((s): s is PlayerState => !!s);
}

/** Persist an `add` plan: writes only the new snapshot + index, deletes replaced/evicted ones. */
export async function commitSnapshot(id: string, snap: PlayerState, plan: SnapshotPlan): Promise<void> {
  if (plan.kind === 'skip') return;
  const ts = snap.meta.timestamp;
  if (plan.timestamps.includes(ts)) await set(snapKey(id, ts), snap, db());
  await set(idxKey(id), plan.timestamps, db());
  await Promise.all(plan.removed.filter((t) => t !== ts).map((t) => del(snapKey(id, t), db())));
}

export async function deleteProfileData(id: string): Promise<void> {
  const idx = (await get<number[]>(idxKey(id), db())) ?? [];
  await Promise.all([
    del(rawKey(id), db()),
    del(histKey(id), db()),
    del(idxKey(id), db()),
    ...idx.map((t) => del(snapKey(id, t), db())),
  ]);
}

export async function loadWatchHandle(): Promise<FileSystemDirectoryHandle | null> {
  return (await get<FileSystemDirectoryHandle>('watchDir', db())) ?? null;
}
export const saveWatchHandle = (h: FileSystemDirectoryHandle | null) =>
  h ? set('watchDir', h, db()) : del('watchDir', db());
