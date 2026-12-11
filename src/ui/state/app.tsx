/**
 * App state: Preact context + hooks (no signals library).
 *
 *   const app = useApp();
 *   app.data       GameData | null      (null while loading; app.dataError on failure)
 *   app.player     PlayerState | null   (current profile's latest snapshot)
 *   app.previous   PlayerState | null   (snapshot before the latest, for "progress since previous import")
 *   app.history    PlayerState[]        (oldest first, max 30; watch imports replace the newest within 1h)
 *   app.profiles / app.currentProfileId
 *   app.desktop    desktop-app bridge state (save-folder watch, updates); null in the browser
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
import { getDesktop, type DesktopState, type DesktopUpdateStatus, type DesktopWatchStatus } from './desktop.ts';
import { applyPlan, planSnapshot } from './history.ts';
import { createQueue, type TaskQueue } from './queue.ts';

export type { ProfileMeta };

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
  desktop: DesktopState | null;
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
  const bridge = useMemo(getDesktop, []);
  const [desktopWatch, setDesktopWatch] = useState<DesktopWatchStatus | null>(null);
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateStatus | null>(null);

  // Refs mirror state for callbacks that outlive renders (poll timer).
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const currentRef = useRef(currentId);
  currentRef.current = currentId;
  const historyRef = useRef<PlayerState[]>([]);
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
          await store.dropLegacyWatchHandle();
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

  // Desktop app: the main process watches the save folder; every new save is a background import.
  useEffect(() => {
    if (!bridge) return;
    let dead = false;
    const take = (save: { bytes: Uint8Array } | null) => {
      if (!save || dead) return;
      void importSave(save.bytes, 'watch').then((r) => {
        if (!r.ok && !dead) setDesktopWatch((w) => (w ? { ...w, error: r.error } : w));
      });
    };
    const offs = [
      bridge.onSave(take),
      bridge.onWatchStatus((s) => !dead && setDesktopWatch(s)),
      bridge.onUpdateStatus((s) => !dead && setDesktopUpdate(s)),
    ];
    void bridge.getLatestSave().then(take, () => {});
    void bridge.getWatchStatus().then((s) => !dead && setDesktopWatch(s), () => {});
    void bridge.getUpdateStatus().then((s) => !dead && setDesktopUpdate(s), () => {});
    return () => {
      dead = true;
      offs.forEach((off) => off());
    };
  }, [bridge, importSave]);

  const desktop = useMemo<DesktopState | null>(
    () =>
      bridge
        ? {
            version: bridge.version,
            watch: desktopWatch,
            update: desktopUpdate,
            chooseFolder: async () => void setDesktopWatch(await bridge.chooseFolder()),
            resetFolder: async () => void setDesktopWatch(await bridge.resetFolder()),
            checkForUpdates: async () => void setDesktopUpdate(await bridge.checkForUpdates()),
            installUpdate: async () => void (await bridge.installUpdate()),
          }
        : null,
    [bridge, desktopWatch, desktopUpdate],
  );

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
    desktop,
    actions,
  };
  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>;
}

