/** Pure snapshot-history retention logic (no storage, no browser). */

export const HISTORY_LIMIT = 30;
/** Background (watch) imports replace the newest snapshot unless it is at least this much older (ms of save time). */
export const WATCH_REPLACE_WINDOW_MS = 60 * 60 * 1000;

export type ImportMode = 'manual' | 'watch';

export type SnapshotPlan =
  | { kind: 'skip' }
  | {
      kind: 'add';
      /** New sorted timestamp index. */
      timestamps: number[];
      /** Timestamps whose stored snapshots must be deleted (replaced or evicted). */
      removed: number[];
      /** True if the new snapshot is the newest one. */
      isLatest: boolean;
    };

/** Decide how a snapshot with timestamp `ts` enters a history of sorted timestamps. */
export function planSnapshot(
  existing: readonly number[],
  ts: number,
  mode: ImportMode,
  limit = HISTORY_LIMIT,
  windowMs = WATCH_REPLACE_WINDOW_MS,
): SnapshotPlan {
  if (existing.includes(ts)) return { kind: 'skip' };
  let kept = [...existing];
  const removed: number[] = [];
  const last = kept[kept.length - 1];
  if (mode === 'watch' && last !== undefined && ts > last && ts - last < windowMs) {
    kept.pop();
    removed.push(last);
  }
  kept.push(ts);
  kept.sort((a, b) => a - b);
  if (kept.length > limit) {
    const drop = kept.length - limit;
    removed.push(...kept.slice(0, drop));
    kept = kept.slice(drop);
  }
  // A snapshot evicted straight away (older than everything at the limit) is not stored.
  return { kind: 'add', timestamps: kept, removed, isLatest: kept[kept.length - 1] === ts };
}

/** Apply a plan to an in-memory history (items need only `meta.timestamp`). */
export function applyPlan<T extends { meta: { timestamp: number } }>(history: readonly T[], snap: T, plan: SnapshotPlan): T[] {
  if (plan.kind === 'skip') return [...history];
  const gone = new Set(plan.removed);
  return [...history.filter((h) => !gone.has(h.meta.timestamp)), snap]
    .filter((h) => plan.timestamps.includes(h.meta.timestamp))
    .sort((a, b) => a.meta.timestamp - b.meta.timestamp);
}
