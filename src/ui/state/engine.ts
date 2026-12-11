/**
 * Engine access for pages. One RateContext per (game data, current player), shared by every page so the
 * engines' per-context caches (bank index, base rates, what-if results) are reused across navigation.
 *
 *   const rc = useRateContext();            // null until data + a save are loaded
 *   const rates = useMemo(() => rc && computeSkillRates(rc, skill), [rc, skill]);
 */
import { useMemo } from 'preact/hooks';
import { buildIndex, type GameIndex } from '../../data/load.ts';
import type { GameData } from '../../data/types.ts';
import type { PlayerState } from '../../model/player.ts';
import { createRateContext, type RateContext } from '../../engine/rates/index.ts';
import { useApp } from './app.tsx';

let ixCache: { data: GameData; ix: GameIndex } | null = null;
const rcCache = new WeakMap<PlayerState, RateContext>();

export function gameIndex(data: GameData): GameIndex {
  if (ixCache?.data !== data) ixCache = { data, ix: buildIndex(data) };
  return ixCache.ix;
}

/** Cached RateContext for any player (current profile, previous snapshot, a friend's profile). */
export function rateContextFor(data: GameData, player: PlayerState): RateContext {
  let rc = rcCache.get(player);
  if (!rc || rc.data !== data) {
    rc = createRateContext(data, player, gameIndex(data));
    rcCache.set(player, rc);
  }
  return rc;
}

export function useRateContext(): RateContext | null {
  const { data, player } = useApp();
  return useMemo(() => (data && player ? rateContextFor(data, player) : null), [data, player]);
}
