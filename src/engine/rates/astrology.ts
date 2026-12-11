/**
 * Astrology rate engine. Mirrors the game's astrology rules (study timer fire, astrology stats,
 * knowledge gain per study, item and table events).
 *
 * One row per constellation; one action = one study (timer fire). Each study grants XP and knowledge (knowledge unlocks star nodes),
 * then rolls every event of the global + constellation event list independently with its own (modified) chance:
 *   item events   -> baseQuantity + uniform(0, level * levelScalingQuantity) items, doubled with ItemDoublingChance
 *   table events  -> pick one weighted sub-event (observations, rare events: Blue Moon / Blood Moon / Aurora bonus events)
 *   bonus events  -> become the active bonuses when none is active (not valued here)
 */
import type { AstrologyConstellation } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import type { QueryContext } from '../modifiers.ts';
import {
  finishRow, fmtMs, fmtPct, itemName, levelOf, quantizeMs, requirementStatus, type RateContext,
} from './common.ts';

const A = 'MelvorBase:AstrologyAction';
const XP = 'MelvorBase:Experience';

interface EventRow {
  id: string;
  name: string;
  chance: number;
  requirements?: unknown[];
  item?: string;
  baseQuantity?: number;
  levelScalingQuantity?: number;
  events?: { event: string; weight: number }[];
  bonuses?: unknown[];
  eventType?: string;
}

const clamp = (x: number): number => Math.min(1, Math.max(0, x));

type Req = { type: string; isOr?: boolean; [k: string]: unknown };

/** ConditionGroup semantics: a condition flagged isOr is OR-ed with the previous one; groups are AND-ed. */
function groupedRequirements(rc: RateContext, reqs: readonly unknown[] | undefined): { unlocked: boolean; reason?: string; levelRequired: number } {
  const groups: Req[][] = [];
  for (const r of (reqs ?? []) as Req[]) {
    if (r.isOr && groups.length) groups[groups.length - 1]!.push(r);
    else groups.push([r]);
  }
  let unlocked = true;
  let reason: string | undefined;
  let levelRequired = 1;
  for (const g of groups) {
    const results = g.map((r) => requirementStatus(rc, r));
    const lv = g.filter((r) => r.type === 'MelvorBase:Level').map((r) => Number(r.level ?? 1));
    if (lv.length) levelRequired = Math.max(levelRequired, g.length === 1 ? lv[0]! : Math.min(...lv));
    if (results.every((r) => r.met === false)) {
      unlocked = false;
      reason ??= `Requires ${results.map((r) => r.label).join(' or ')}`;
    }
  }
  return { unlocked, reason, levelRequired };
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng, ix, data } = rc;
  const ast = data.recipes.astrology;
  const level = levelOf(rc.player, skill);
  const events = new Map<string, EventRow>();
  for (const list of [ast.bonusEvents, ast.itemEvents, ast.observationEvents, ast.tableEvents]) {
    for (const e of list) events.set(e.id, e as unknown as EventRow);
  }
  // Global events = events that no constellation lists and that no table event contains.
  const referenced = new Set<string>();
  for (const c of ast.constellations) for (const id of ((c.events as string[] | undefined) ?? [])) referenced.add(id);
  for (const e of ast.tableEvents) for (const w of (e as unknown as EventRow).events ?? []) referenced.add(w.event);
  const globalEvents = [...events.values()].filter((e) => !referenced.has(e.id) && (e.eventType ?? '') !== 'MelvorBase:Observation');
  const astro = rc.player.skillExtras[skill]?.action as { constellations?: Record<string, { knowledge: number; unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined;

  const stat = (name: string, ctx: QueryContext): StatTotal => eng.stat({ type: A, name }, ctx);

  const rows: ActionRate[] = [];
  for (const c of ast.constellations as AstrologyConstellation[]) {
    const ctx = eng.ctx('AstrologyAction', { skill, constellation: c.id });
    const flatI = stat('FlatInterval', ctx), pctI = stat('PercentInterval', ctx);
    const interval = Math.floor((c.baseInterval + flatI.total) * (1 + pctI.total));
    const flatK = stat('FlatKnowledge', ctx), pctK = stat('PercentKnowledge', ctx);
    const knowledge = Math.max((c.baseKnowledge + flatK.total) * (1 + pctK.total), 0);

    const ectx = eng.ctx('Experience', { skill });
    const xpFlat = eng.stat({ type: XP, name: 'FlatXPGained' }, ectx, ctx);
    const xpPct = eng.stat({ type: XP, name: 'PercentXPGained' }, ectx, ctx);
    const xp = ((c.baseExperience ?? 0) + xpFlat.total) * (1 + xpPct.total);

    // ---- events
    const list = [...globalEvents, ...((c.events as string[] | undefined) ?? []).map((id) => events.get(id)).filter((e): e is EventRow => !!e)];
    const eventCtx = (e: EventRow): QueryContext => eng.ctx('AstrologyAction', { skill, constellation: c.id, event: e.id });
    const out = new Map<string, number>();
    const rare = new Map<string, number>();
    const doublingOf = new Map<string, number>();
    const chanceOf = (e: EventRow): number => clamp(e.chance * (1 + stat('PercentEventChance', eventCtx(e)).total) + stat('FlatEventChance', eventCtx(e)).total);
    for (const e of list) doublingOf.set(e.id, clamp(stat('ItemDoublingChance', eventCtx(e)).total));
    const canOccur = (e: EventRow): boolean => (e.requirements ?? []).every((r) => requirementStatus(rc, r as Req).met === true);
    /** Adds the expected result of executing `e` with probability `p`. */
    const execute = (e: EventRow, p: number): void => {
      if (p <= 0 || !canOccur(e)) return;
      if (e.item) {
        const mean = (e.baseQuantity ?? 0) + (level * (e.levelScalingQuantity ?? 0)) / 2;
        const d = doublingOf.get(e.id) ?? 0; // events outside the study list get no doubling in the game
        out.set(e.item, (out.get(e.item) ?? 0) + p * mean * (1 + d));
      } else if (e.events) {
        const total = e.events.reduce((x, w) => x + w.weight, 0);
        for (const w of e.events) {
          const sub = events.get(w.event);
          if (sub) execute(sub, (p * w.weight) / total);
        }
      } else if (e.bonuses) {
        rare.set(e.name, (rare.get(e.name) ?? 0) + p);
      }
    };
    for (const e of list) execute(e, chanceOf(e));
    const outputsPerAction: ItemAmount[] = [...out].filter(([, q]) => q > 0).map(([item, quantity]) => ({ item, quantity }));

    // ---- unlock / progress
    const reqs = groupedRequirements(rc, [...(c.requirements ?? []), ...(c.secondaryRequirements ?? [])]);
    const timeMs = quantizeMs(interval);
    const st = astro?.constellations?.[c.id];
    const know = st?.knowledge ?? 0;
    const thresholds = c.minorNodeUnlockKnowledge ?? [];
    const nextNode = thresholds.find((t) => t > know);

    const row = finishRow(rc, {
      skill,
      actionId: c.id,
      name: c.name,
      icon: c.icon,
      category: c.category,
      levelRequired: reqs.levelRequired,
      unlocked: reqs.unlocked,
      lockedReason: reqs.reason,
      timePerActionMs: timeMs,
      xpPerAction: xp,
      inputsPerAction: [],
      outputsPerAction,
      breakdown: [],
    }, [
      { type: 'MelvorBase:AstrologyConstellationStudied', perAction: 1 },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]);
    const lines: BreakdownLine[] = [
      { label: 'Base interval', value: fmtMs(c.baseInterval) },
      { label: 'Study interval', value: fmtMs(timeMs), stat: { total: pctI.total, sources: [...flatI.sources, ...pctI.sources] } },
      { label: 'Knowledge per study', value: knowledge.toFixed(2), stat: pctK },
      { label: 'Knowledge per hour', value: Math.round(knowledge * row.actionsPerHour).toLocaleString('en-US') },
      { label: 'XP per study', value: xp.toFixed(2), stat: xpPct },
    ];
    if (nextNode !== undefined) {
      const hrs = (nextNode - know) / Math.max(1e-9, knowledge * row.actionsPerHour);
      lines.push({ label: `Next minor node at ${nextNode} knowledge (have ${Math.floor(know)})`, value: `${hrs.toFixed(1)} h` });
    } else if (thresholds.length) lines.push({ label: 'All minor node thresholds reached', value: `${Math.floor(know)} knowledge` });
    for (const [item, q] of out) lines.push({ label: `${itemName(ix, item)} per study`, value: q.toExponential(2), stat: undefined });
    for (const [name, p] of rare) if (p > 0) lines.push({ label: `${name} (bonus event)`, value: `${(p * row.actionsPerHour).toFixed(4)} per hour (${fmtPct(p)} per study)` });
    row.breakdown = [...lines, ...row.breakdown];
    row.notes = [
      'Bonus events (Blue Moon, Blood Moon, Aurora) and observations are listed but not valued.',
      'Quest-gated events (needing an active quest step) are ignored.',
    ];
    rows.push(row);
  }

  const neutral = eng.ctx('AstrologyAction', { skill });
  const xpCtx = eng.ctx('Experience', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Study interval %': stat('PercentInterval', neutral),
    'Flat interval (ms)': stat('FlatInterval', neutral),
    'Knowledge %': stat('PercentKnowledge', neutral),
    'Flat knowledge': stat('FlatKnowledge', neutral),
    'Event chance %': stat('PercentEventChance', neutral),
    'XP %': eng.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, neutral),
  };
  return { skill, rows, skillBonuses };
}
