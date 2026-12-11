/**
 * Render-test helpers for UI pages: load fixtures, render a component to an HTML string inside a fake
 * AppContext. Usage:
 *
 *   const fx = await loadFixtures();          // null when saves/ or game data are missing -> skip
 *   const html = renderWithApp(<DashboardPage />, fx!, { player: fx!.live, previous: fx!.old });
 */
import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import type { VNode } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { loadGameDataFromFile } from '../../src/data/load.ts';
import type { GameData } from '../../src/data/types.ts';
import type { PlayerState } from '../../src/model/player.ts';
import { decodeSaveBytes } from '../../src/save/player.ts';
import { AppContext, type AppState } from '../../src/ui/state/app.tsx';

export const DATA_PATH = 'public/data/game-data.json';
export const LIVE = 'saves/live-smithing.sav';
export const OLD = 'saves/my-save.txt';

export interface Fixtures {
  data: GameData;
  /** live-smithing.sav: Smithing running SteelShield (newer). */
  live: PlayerState;
  /** my-save.txt: save string, no active action (older). */
  old: PlayerState;
}

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));

export async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

export const fixturesAvailable = () => [DATA_PATH, LIVE, OLD].every(existsSync);

export async function loadFixtures(): Promise<Fixtures | null> {
  if (!fixturesAvailable()) return null;
  return { data: await loadGameDataFromFile(DATA_PATH), live: await loadPlayer(LIVE), old: await loadPlayer(OLD) };
}

const noop = async () => {};

export function fakeApp(fx: Fixtures, over: Partial<AppState> = {}): AppState {
  const player = over.player === undefined ? fx.live : over.player;
  return {
    ready: true,
    data: fx.data,
    dataError: null,
    player,
    previous: null,
    history: player ? [player] : [],
    profiles: [],
    currentProfileId: null,
    watch: { supported: false, status: 'off', folderName: null, lastFile: null, lastCheck: null, error: null },
    actions: {
      importSave: async () => ({ ok: true }),
      importFile: async () => ({ ok: true }),
      switchProfile: noop,
      renameProfile: noop,
      deleteProfile: noop,
      createProfile: async () => 'p',
      startWatch: noop,
      resumeWatch: noop,
      stopWatch: noop,
    },
    ...over,
  };
}

export function renderWithApp(node: VNode, fx: Fixtures, over: Partial<AppState> = {}): string {
  return renderToString(<AppContext.Provider value={fakeApp(fx, over)}>{node}</AppContext.Provider>);
}
