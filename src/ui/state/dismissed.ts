/**
 * Dismissed suggested-goal ids, persisted per profile in IndexedDB (key `dismissed:<profileId>`).
 * Without a profile id the set lives in memory only.
 */
import { createStore, get, set, del, type UseStore } from 'idb-keyval';
import { useCallback, useEffect, useState } from 'preact/hooks';

let store: UseStore | null = null;
const db = () => (store ??= createStore('melvor-toolbox', 'keyval'));
const key = (id: string) => `dismissed:${id}`;

export async function loadDismissed(profileId: string): Promise<string[]> {
  try {
    return (await get<string[]>(key(profileId), db())) ?? [];
  } catch {
    return [];
  }
}

async function saveDismissed(profileId: string, ids: string[]): Promise<void> {
  try {
    if (ids.length) await set(key(profileId), ids, db());
    else await del(key(profileId), db());
  } catch {
    /* storage unavailable: keep in memory */
  }
}

interface DismissedState { pid: string | null; ids: ReadonlySet<string>; loaded: boolean }

/**
 * `loaded` is false from a profile switch until its stored set was read; ids dismissed meanwhile are merged into the
 * stored set (never saved under the wrong key) and stale reads from a previous profile are ignored.
 */
export function useDismissed(profileId: string | null, initial: readonly string[] = []) {
  const [st, setSt] = useState<DismissedState>(() => ({ pid: profileId, ids: new Set(initial), loaded: !profileId }));
  const cur: DismissedState =
    st.pid === profileId ? st : { pid: profileId, ids: profileId ? new Set() : new Set(initial), loaded: !profileId };
  useEffect(() => {
    if (!profileId) return;
    let live = true;
    void loadDismissed(profileId).then((stored) => {
      if (!live) return;
      setSt((prev) => {
        const pending = prev.pid === profileId && !prev.loaded ? prev.ids : new Set<string>();
        const next = new Set([...stored, ...pending]);
        if (next.size !== stored.length) void saveDismissed(profileId, [...next]);
        return { pid: profileId, ids: next, loaded: true };
      });
    });
    return () => {
      live = false;
    };
  }, [profileId]);
  const update = useCallback(
    (fn: (s: Set<string>) => void) => {
      setSt((prev) => {
        const base: DismissedState =
          prev.pid === profileId ? prev : { pid: profileId, ids: profileId ? new Set() : new Set(), loaded: !profileId };
        const next = new Set(base.ids);
        fn(next);
        if (profileId && base.loaded) void saveDismissed(profileId, [...next]);
        return { ...base, ids: next };
      });
    },
    [profileId],
  );
  const dismiss = useCallback((id: string) => update((s) => s.add(id)), [update]);
  const reset = useCallback(() => update((s) => s.clear()), [update]);
  return { dismissed: cur.ids, loaded: cur.loaded, dismiss, reset };
}
