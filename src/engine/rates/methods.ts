/**
 * Actions with several ways to do them (hunting: which trap, or trapless). A row's own numbers are the usable method
 * with the most XP/h; views that rank by something else, or only by what is owned, pick again with `pickMethod`.
 */
import type { ActionMethod, ActionRate } from '../types.ts';

export type MethodGoal = 'xp' | 'gold';

const valueOf = (r: ActionRate, goal: MethodGoal): number => (goal === 'xp' ? r.xpPerHour : r.netGpPerHour);

/** Best of `methods` for the goal; undefined when none qualifies. */
export function bestMethod(methods: readonly ActionMethod[], goal: MethodGoal, ownedOnly = false): ActionMethod | undefined {
  let best: ActionMethod | undefined;
  for (const m of methods) {
    if (!m.available || (ownedOnly && !(m.owned && m.rate.bank.canMake))) continue;
    if (!best || valueOf(m.rate, goal) > valueOf(best.rate, goal)) best = m;
  }
  return best;
}

/**
 * The row computed with its best method for `goal`. `ownedOnly`: only methods the bank can sustain right now; when there
 * is none the row comes back with `bank.canMake` false. Rows without a choice are returned as they are.
 */
export function pickMethod(row: ActionRate, goal: MethodGoal, ownedOnly = false): ActionRate {
  if (!row.methods?.length) return row;
  const m = bestMethod(row.methods, goal, ownedOnly);
  if (!m) return ownedOnly && row.bank.canMake ? { ...row, bank: { ...row.bank, canMake: false } } : row;
  if (m.id === row.method?.id) return row;
  return { ...m.rate, unlocked: row.unlocked, lockedReason: row.lockedReason, methods: row.methods };
}
