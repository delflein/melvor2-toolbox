/**
 * Stat registry: lookup over the extracted ModifiableStat table (see statRows.ts).
 */
import { STAT_ROWS } from './statRows.ts';

export interface StatRef { type: string; name: string }

export type ContextVariant = 'local' | 'item' | 'currency';

export interface StatDef {
  /** StatsClass id, e.g. "MelvorBase:ArtisanAction". */
  type: string;
  name: string;
  /** Global stat groups this stat also pulls (e.g. GlobalPercentActionInterval). */
  statGroups: readonly string[];
  isPercent: boolean;
  /** Positive: a positive value is good. Negative: a positive value is bad (intervals, costs, ...). */
  kind: 'Positive' | 'Negative';
  /** The *ModifierContext class this stat is queried with (ArtisanAction, Experience, ...). */
  contextClass: string;
  /** Which context node of the stats class the game queries with. */
  contextNode: string;
  /**
   * How to build the query context for this stat:
   * local = the action context itself; item = action context + the product item (ProductContexts, OnHit/OnCut item contexts);
   * currency = action context + currency (Firemaking currency reward).
   */
  variant: ContextVariant;
  /** True for Experience stats: the query is the Experience context combined with the action's context (FromContext). */
  allowFromContext: boolean;
}

const BY_KEY = new Map<string, StatDef>();
export const STAT_DEFS: StatDef[] = [];

for (const [type, name, groups, contextClass, contextNode, , allowFrom, kind, isPercent] of STAT_ROWS) {
  const variant: ContextVariant =
    contextNode === 'LocalContext' ? 'local'
      : contextNode === 'CurrencyRewardModifierContext' ? 'currency' : 'item';
  const def: StatDef = {
    type, name, statGroups: groups, isPercent: isPercent === 1, kind: kind === 'N' ? 'Negative' : 'Positive',
    contextClass, contextNode, variant, allowFromContext: allowFrom === 1,
  };
  STAT_DEFS.push(def);
  BY_KEY.set(`${type}|${name}`, def);
}

export const statKey = (s: StatRef): string => `${s.type}|${s.name}`;

export function getStatDef(stat: StatRef): StatDef | undefined {
  return BY_KEY.get(statKey(stat));
}

/** All stats of one StatsClass, e.g. statsOfClass("MelvorBase:ArtisanAction"). */
export function statsOfClass(type: string): StatDef[] {
  return STAT_DEFS.filter((d) => d.type === type);
}
