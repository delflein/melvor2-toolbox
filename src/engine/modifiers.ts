/**
 * Modifier engine: the game's ModifierSystem (sources -> entries -> context-subset queries) as a pure TypeScript model.
 * See docs/internal/ENGINE.md (local maintainer notes), "Modifiers".
 *
 *   const { sources } = collectModifierSources(data, player);
 *   const eng = new ModifierEngine(data, sources, player);
 *   const ctx = eng.ctx('ArtisanAction', { skill: 'MelvorBase:Crafting', recipe: 'MelvorBase:ChainmailChaps' });
 *   eng.stat({ type: 'MelvorBase:ArtisanAction', name: 'PercentInterval' }, ctx)   // -> { total: -0.05, sources: [...] }
 *   eng.withChanges([extraSource], ['toolbelt:MelvorBase:HobforgeGloves'])        // what-if engine
 */
import type { GameData, ModifierValue } from '../data/types.ts';
import type { PlayerState } from '../model/player.ts';
import type { SourceContribution, StatTotal } from './types.ts';
import { combineContexts, deriveContext, valueObjects, type ContextArgs, type ContextKind, type QueryContext } from './modifiers/contexts.ts';
import { resolveValues } from './modifiers/eval.ts';
import { getStatDef, statKey, type StatDef, type StatRef } from './modifiers/registry.ts';
import { collectModifierSources, fillPlaceholders, type CollectOptions, type CollectResult, type ModifierSource } from './modifiers/sources.ts';

export { collectModifierSources, fillPlaceholders };
export type { CollectOptions, CollectResult, ModifierSource, QueryContext, ContextKind, ContextArgs, StatDef, StatRef };
export { contextFor, deriveContext, CONTEXT_KEYS, runtimeObjectId, obj, valueObjects } from './modifiers/contexts.ts';
export { STAT_DEFS, getStatDef, statsOfClass } from './modifiers/registry.ts';
export { allGuildStatus, guildStatus, taskState, evalCondition, requirementsMet, pointsForRank, huntingJournalLevel, huntingJournalXp, agilityTechniqueLevel } from './modifiers/guild.ts';
export type { GuildStatus, GuildOptions } from './modifiers/guild.ts';
export { resolveValues } from './modifiers/eval.ts';

interface Entry {
  source: number;
  objects: Set<string>;
  /** value * source multiplier (condition and scaling already resolved). */
  value: number;
}

const groupKey = (g: string) => `group:${g}`;

export class ModifierEngine {
  readonly data: GameData;
  readonly player: PlayerState | undefined;
  readonly sources: readonly ModifierSource[];
  private readonly table = new Map<string, Entry[]>();

  /**
   * @param player optional; used to resolve Condition/Scaling of values that still carry them (sources built by hand for
   *   what-if analysis). Sources from collectModifierSources are already resolved.
   */
  constructor(data: GameData, sources: readonly ModifierSource[], player?: PlayerState) {
    this.data = data;
    this.player = player;
    this.sources = sources;
    sources.forEach((src, i) => {
      const values = resolveValues(src.values, player);
      for (const v of values as ModifierValue[]) {
        const key = v.stat.group != null ? groupKey(v.stat.group) : statKey(v.stat as StatRef);
        const entry: Entry = { source: i, objects: valueObjects(v, src.extraObjects), value: v.value * src.multiplier };
        const list = this.table.get(key);
        if (list) list.push(entry); else this.table.set(key, [entry]);
      }
    });
  }

  /** Derived context for an action (see deriveContext). */
  ctx(kind: ContextKind, args: ContextArgs): QueryContext {
    return deriveContext(this.data, kind, args);
  }

  /**
   * ModifierSystem.CreateQueryForStat: sums every entry of the stat's own table plus the tables of its StatGroups whose
   * context objects are a subset of (ctx + fromCtx). `fromCtx` is the Experience "FromContext" (the action being rewarded).
   */
  stat(stat: StatRef, ctx: QueryContext, fromCtx?: QueryContext): StatTotal {
    const query = combineContexts(ctx, fromCtx).objects;
    const def = getStatDef(stat);
    const keys = [statKey(stat), ...(def?.statGroups ?? []).map(groupKey)];
    const perSource = new Map<number, number>();
    let total = 0;
    for (const key of keys) {
      for (const e of this.table.get(key) ?? []) {
        let ok = true;
        for (const o of e.objects) if (!query.has(o)) { ok = false; break; }
        if (!ok) continue;
        total += e.value;
        perSource.set(e.source, (perSource.get(e.source) ?? 0) + e.value);
      }
    }
    const sources: SourceContribution[] = [];
    for (const [i, value] of perSource) {
      const s = this.sources[i]!;
      sources.push({ label: s.multiplier !== 1 ? `${s.label} x${s.multiplier}` : s.label, kind: s.kind, value });
    }
    return { total, sources, query: { objects: query }, ...(stat.type && stat.name ? { stat: { type: stat.type, name: stat.name } } : {}) };
  }

  /** Registry info of a stat (groups, isPercent, kind, which context variant to query with). */
  statDef(stat: StatRef): StatDef | undefined { return getStatDef(stat); }

  /**
   * A new engine with `add` sources appended and the sources whose id is in `removeIds` dropped
   * (what-if: upgrade impact, gear swaps). A source in `add` replaces an existing one with the same id.
   */
  withChanges(add: readonly ModifierSource[], removeIds: readonly string[] = []): ModifierEngine {
    const drop = new Set([...removeIds, ...add.map((s) => s.id)]);
    return new ModifierEngine(this.data, [...this.sources.filter((s) => !drop.has(s.id)), ...add], this.player);
  }
}
