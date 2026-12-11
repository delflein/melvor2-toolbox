/**
 * App state: Preact context + hooks (no signals library).
 *
 *   const app = useApp();
 *   app.data       GameData | null      (null while loading; app.dataError on failure)
 *   app.player     PlayerState | null   (current profile's latest snapshot)
 *   app.previous   PlayerState | null   (snapshot before the latest, for "progress since previous import")
 *   app.history    PlayerState[]        (oldest first, max 30; watch imports replace the newest within 1h)
 *   app.profiles / app.currentProfileId
 *   app.watch      folder-watch state
 *   app.actions    importSave, importFile, switchProfile, renameProfile, deleteProfile, ...
 */
import { createContext } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { GameData } from '../../data/types.ts';
import { loadGameData } from '../../data/load.ts';
import type { PlayerState } from '../../model/player.ts';
import { decodeSaveBytes } from '../../save/player.ts';
import { saveInputToCompressed } from '../../save/decode.ts';
import { brotliDecode } from './brotli.ts';
import * as store from './storage.ts';
import type { ProfileMeta } from './storage.ts';
import * as fw from './watch.ts';
import { applyPlan, planSnapshot } from './history.ts';
import { createQueue, type TaskQueue } from './queue.ts';

export type { ProfileMeta };

export interface WatchState {
  supported: boolean;
  /** off: nothing configured; needs-permission: handle stored, user must click to resume; watching: polling. */
  status: 'off' | 'needs-permission' | 'watching';
  folderName: string | null;
  lastFile: string | null;
  lastCheck: number | null;
  error: string | null;
}

export interface ImportResult {
  ok: boolean;
  /** false when the save was already imported (same timestamp). */
  added?: boolean;
  profileId?: string;
  error?: string;
}

export interface AppActions {
  /** Paste string (Base64) or raw .sav bytes. */
  importSave(input: string | Uint8Array, source?: string): Promise<ImportResult>;
  importFile(file: File): Promise<ImportResult>;
  switchProfile(id: string): Promise<void>;
  renameProfile(id: string, name: string): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  createProfile(name: string): Promise<string>;
  /** Pick a folder and start polling (user gesture). */
  startWatch(): Promise<void>;
  /** Re-grant permission for the stored folder (user gesture). */
  resumeWatch(): Promise<void>;
  stopWatch(): Promise<void>;
}

export interface AppState {
  ready: boolean;
  data: GameData | null;
  dataError: string | null;
  player: PlayerState | null;
  previous: PlayerState | null;
  history: PlayerState[];
  profiles: ProfileMeta[];
  currentProfileId: string | null;
  watch: WatchState;
  actions: AppActions;
}

/** Exported for render tests (test/ui-render helpers); pages use useApp(). */
export const AppContext = createContext<AppState | null>(null);
const Ctx = AppContext;

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside <AppProvider>');
  return v;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AppProvider(props: { children: ComponentChildren }) {
  const [ready, setReady] = useState(false);
  const [data, setData] = useState<GameData | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ProfileMeta[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [history, setHistory] = useState<PlayerState[]>([]);
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [watch, setWatch] = useState<WatchState>({
    supported: fw.supportsFolderWatch(),
    status: 'off',
    folderName: null,
    lastFile: null,
    lastCheck: null,
    error: null,
  });

  // Refs mirror state for callbacks that outlive renders (poll timer).
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const currentRef = useRef(currentId);
  currentRef.current = currentId;
  const historyRef = useRef<PlayerState[]>([]);
  const dirRef = useRef<FileSystemDirectoryHandle | null>(null);
  const seenRef = useRef<string>('');
  const timerRef = useRef<number | null>(null);
  const pollingRef = useRef(false);
  const selSeq = useRef(0);
  /** All imports and profile mutations run through this queue (no overlapping read-modify-write). */
  const queue = useRef<TaskQueue>(createQueue()).current;

  const setHist = useCallback((h: PlayerState[]) => {
    historyRef.current = h;
    setHistory(h);
  }, []);

  /** Unqueued; call only from inside a queued task. Later calls supersede earlier ones. */
  const selectProfile = useCallback(
    async (id: string | null, opts: { reparse?: boolean } = {}) => {
      const seq = ++selSeq.current;
      const stale = () => seq !== selSeq.current;
      setCurrentId(id);
      currentRef.current = id;
      await store.saveCurrentProfileId(id);
      if (stale()) return;
      if (!id) {
        setHist([]);
        setPlayer(null);
        return;
      }
      const hist = await store.loadHistory(id);
      if (stale()) return;
      setHist(hist);
      setPlayer(hist[hist.length - 1] ?? null);
      if (opts.reparse === false) return;
      // Re-parse the stored raw save so parser updates apply to the latest snapshot.
      const raw = await store.loadRaw(id);
      if (raw && !stale()) {
        try {
          const fresh = await decodeSaveBytes(raw, brotliDecode);
          if (!stale()) setPlayer(fresh);
        } catch {
          /* keep stored snapshot */
        }
      }
    },
    [setHist],
  );

  // Initial load.
  useEffect(() => {
    let dead = false;
    loadGameData().then(
      (d) => !dead && setData(d),
      (e) => !dead && setDataError(errMsg(e)),
    );
    void queue
      .run(async () => {
        try {
          const [list, cur] = await Promise.all([store.loadProfiles(), store.loadCurrentProfileId()]);
          if (dead) return;
          setProfiles(list);
          profilesRef.current = list;
          const id = cur && list.some((p) => p.id === cur) ? cur : (list[0]?.id ?? null);
          await selectProfile(id);
          const h = await store.loadWatchHandle();
          if (h && !dead) {
            dirRef.current = h;
            const granted = (await fw.permissionState(h).catch(() => 'denied')) === 'granted';
            setWatch((w) => ({ ...w, folderName: h.name, status: granted ? 'watching' : 'needs-permission' }));
          }
        } catch (e) {
          console.error('storage init failed', e);
        } finally {
          if (!dead) setReady(true);
        }
      });
    return () => void (dead = true);
  }, [selectProfile, queue]);

  const importSave = useCallback(
    (input: string | Uint8Array, source = 'import'): Promise<ImportResult> =>
      queue.run(async (): Promise<ImportResult> => {
        try {
          const background = source === 'watch';
          const compressed = saveInputToCompressed(typeof input === 'string' ? input.trim() : input);
          const state = await decodeSaveBytes(compressed, brotliDecode);
          const uuid = state.meta.uuid;
          let list = profilesRef.current;
          let prof = list.find((p) => p.uuid === uuid);
          const now = Date.now();
          const isNew = !prof;
          if (!prof) {
            prof = { id: newId(), name: state.meta.characterName || 'Character', uuid, createdAt: now, updatedAt: now };
          }
          const wasCurrent = currentRef.current === prof.id;
          const idx = wasCurrent ? historyRef.current.map((h) => h.meta.timestamp) : await store.loadHistoryIndex(prof.id);
          const plan = planSnapshot(idx, state.meta.timestamp, background ? 'watch' : 'manual');
          if (plan.kind === 'add') {
            await store.commitSnapshot(prof.id, state, plan);
            // Only keep as "latest raw" if this is actually the newest snapshot.
            if (plan.isLatest) await store.saveRaw(prof.id, compressed);
            prof = { ...prof, updatedAt: now };
          }
          if (isNew || plan.kind === 'add') {
            const saved = prof;
            list = isNew ? [...list, saved] : list.map((p) => (p.id === saved.id ? saved : p));
            await store.saveProfiles(list);
            setProfiles(list);
            profilesRef.current = list;
          }
          if (wasCurrent) {
            if (plan.kind === 'add') {
              const h = applyPlan(historyRef.current, state, plan);
              setHist(h);
              setPlayer(h[h.length - 1] ?? null);
            }
          } else if (!background || currentRef.current === null) {
            // Manual imports (and a background import with nothing selected) show the profile.
            await selectProfile(prof.id, { reparse: false });
          }
          return { ok: true, added: plan.kind === 'add', profileId: prof.id };
        } catch (e) {
          return { ok: false, error: `Could not read this save: ${errMsg(e)}` };
        }
      }),
    [queue, selectProfile, setHist],
  );

  const pollOnce = useCallback(async () => {
    const dir = dirRef.current;
    if (!dir || pollingRef.current || queue.pending > 0) return;
    pollingRef.current = true;
    try {
      const newest = await fw.newestSave(dir);
      setWatch((w) => ({ ...w, lastCheck: Date.now(), error: null }));
      if (!newest) {
        setWatch((w) => ({ ...w, error: 'No save_*.sav files in this folder. Is it the "saves" folder?' }));
        return;
      }
      const key = `${newest.name}:${newest.lastModified}:${newest.file.size}`;
      if (key === seenRef.current) return;
      seenRef.current = key;
      const bytes = new Uint8Array(await newest.file.arrayBuffer());
      const res = await importSave(bytes, 'watch');
      setWatch((w) => ({ ...w, lastFile: newest.name, error: res.ok ? null : (res.error ?? 'Import failed') }));
    } catch (e) {
      setWatch((w) => ({ ...w, error: fw.describeFolderError(e) }));
    } finally {
      pollingRef.current = false;
    }
  }, [importSave, queue]);

  // Polling loop while watching.
  useEffect(() => {
    if (watch.status !== 'watching') return;
    void pollOnce();
    timerRef.current = window.setInterval(() => void pollOnce(), fw.POLL_MS);
    return () => {
      if (timerRef.current !== null) clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [watch.status, pollOnce]);

  const actions = useMemo<AppActions>(
    () => ({
      importSave,
      importFile: async (file) => importSave(new Uint8Array(await file.arrayBuffer()), 'file'),
      switchProfile: (id) => queue.run(() => selectProfile(id)),
      renameProfile: (id, name) =>
        queue.run(async () => {
          const list = profilesRef.current.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
          await store.saveProfiles(list);
          setProfiles(list);
          profilesRef.current = list;
        }),
      deleteProfile: (id) =>
        queue.run(async () => {
          const list = profilesRef.current.filter((p) => p.id !== id);
          await store.deleteProfileData(id);
          await store.saveProfiles(list);
          setProfiles(list);
          profilesRef.current = list;
          if (currentRef.current === id) await selectProfile(list[0]?.id ?? null);
        }),
      createProfile: (name) =>
        queue.run(async () => {
          const now = Date.now();
          const p: ProfileMeta = { id: newId(), name: name.trim() || 'Profile', uuid: null, createdAt: now, updatedAt: now };
          const list = [...profilesRef.current, p];
          await store.saveProfiles(list);
          setProfiles(list);
          profilesRef.current = list;
          await selectProfile(p.id);
          return p.id;
        }),
      startWatch: async () => {
        try {
          const h = await fw.pickFolder();
          dirRef.current = h;
          seenRef.current = '';
          await store.saveWatchHandle(h);
          setWatch((w) => ({ ...w, folderName: h.name, status: 'watching', error: null }));
        } catch (e) {
          const msg = fw.describeFolderError(e);
          if (msg) setWatch((w) => ({ ...w, error: msg }));
        }
      },
      resumeWatch: async () => {
        const h = dirRef.current;
        if (!h) return;
        try {
          if (await fw.requestPermission(h)) {
            seenRef.current = '';
            setWatch((w) => ({ ...w, status: 'watching', error: null }));
          } else setWatch((w) => ({ ...w, error: 'Permission was not granted.' }));
        } catch (e) {
          setWatch((w) => ({ ...w, error: fw.describeFolderError(e) }));
        }
      },
      stopWatch: async () => {
        dirRef.current = null;
        await store.saveWatchHandle(null);
        setWatch((w) => ({ ...w, status: 'off', folderName: null, lastFile: null, error: null }));
      },
    }),
    [importSave, selectProfile, queue],
  );

  const value: AppState = {
    ready,
    data,
    dataError,
    player,
    previous: history.length >= 2 ? (history[history.length - 2] ?? null) : null,
    history,
    profiles,
    currentProfileId: currentId,
    watch,
    actions,
  };
  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>;
}

