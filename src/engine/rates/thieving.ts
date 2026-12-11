/**
 * Thieving rate engine. Mirrors the game's thieving rules (per-attempt timer handling and the
 * thieving stat computations).
 *
 * One "action" = one full pickpocket of a target (all stages). Every timer fire is an attempt:
 *   success (SuccessChance = min(1, (100 + stealth) / (100 + perception))): currency / common / rare loot rolls, then the stage
 *     counter advances by 1 (or 2 with SkipStageChance); XP + completion drops are granted when the counter passes MaxStages.
 *   failure: damage, and unless StunAvoidanceChance saves it a stun: the next timer fire (StunInterval) only ends the stun.
 * Expected time per action = attempts * interval + stuns * stunInterval, attempts = E[successes needed] / success chance.
 */
import type { WeightedDrop, ThievingRecipe as ThievingRow } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import type { QueryContext } from '../modifiers.ts';
import {
  expectedStepTicks, finishRow, fmtMs, fmtPct, GOLD, itemName, levelOf, quantizeMs, requirementsStatus,
  type RateContext,
} from './common.ts';

const T = 'MelvorBase:ThievingAction';
const XP = 'MelvorBase:Experience';
const BASE_STUN_INTERVAL = 2000;

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

/** E[floor(q * (1 + fortune/100))] for q uniform over the integers [min, max]. */
export function expectedFortuneQuantity(min: number, max: number, fortune: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  let sum = 0;
  for (let q = lo; q <= hi; q++) sum += Math.floor(q * (1 + fortune / 100));
  return sum / (hi - lo + 1);
}

/** Expected items of one roll of a weighted table (the roll always yields one entry), with fortune and doubling. */
function tableItems(table: readonly WeightedDrop[] | undefined, fortune: number, doubling: number, scale: number, into: Map<string, number>): void {
  if (!table?.length || scale <= 0) return;
  const total = table.reduce((s, d) => s + d.weight, 0);
  if (total <= 0) return;
  for (const d of table) {
    const q = expectedFortuneQuantity(d.minQuantity, d.maxQuantity, fortune) * (1 + doubling);
    into.set(d.item, (into.get(d.item) ?? 0) + (scale * d.weight * q) / total);
  }
}

interface Calc {
  recipe: ThievingRow;
  ctx: QueryContext;
  interval: number;
  stunInterval: number;
  stealth: number;
  perception: number;
  success: number;
  maxStages: number;
  currencyChance: number;
  commonChance: number;
  rareChance: number;
  fortune: number;
  doubling: number;
  avoid: number;
  sameArea: number;
  stats: Record<string, StatTotal>;
  /** Expected items / gold of ONE successful pickpocket (no completion drops). */
  perSuccessItems: Map<string, number>;
  /** Expected currency of ONE successful pickpocket (currency loot chance x average reward). */
  perSuccessCurrency: { currency: string; amount: number } | null;
  unlocked: boolean;
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng, ix, data } = rc;
  const level = levelOf(rc.player, skill);
  const stat = (name: string, ctx: QueryContext): StatTotal => eng.stat({ type: T, name }, ctx);

  const locationReqs = new Map(data.recipes.thievingLocations.map((l) => [l.id, (l.requirements ?? []) as unknown[]]));
  const reqsOf = (r: ThievingRow): unknown[] => [...(r.requirements ?? []), ...(r.accessRequirements ?? []), ...(locationReqs.get(r.category ?? '') ?? [])];

  const calcs = new Map<string, Calc>();
  for (const r of data.recipes.thieving) {
    const ctx = eng.ctx('ThievingAction', { skill, recipe: r.id });
    const s = (n: string) => stat(n, ctx);
    const flatI = s('FlatInterval'), pctI = s('PercentInterval');
    const flatSI = s('FlatStunInterval'), pctSI = s('PercentStunInterval');
    const flatS = s('FlatStealth'), pctS = s('PercentStealth');
    const flatP = s('FlatPerception'), pctP = s('PercentPerception');
    const flatSt = s('FlatStages');
    const stealth = Math.max(Math.floor((level + flatS.total) * (1 + pctS.total)), 0);
    const perception = Math.max(Math.floor((r.perception + flatP.total) * (1 + pctP.total)), 0);
    const success = Math.min(1, (100 + stealth) / (100 + perception));
    const fortune = s('FlatFortune').total + (success < 1 ? s('FlatFortuneUnderSuccess').total : 0);
    const doubling = s('DoublingChance').total;
    const clamp = (x: number) => Math.min(1, Math.max(0, x));
    const currencyChance = clamp(r.baseCurrencyLootChance * (1 + s('PercentCurrencyLootChance').total));
    const commonChance = clamp(r.baseCommonLootChance * (1 + s('PercentCommonLootChance').total));
    const rareChance = clamp(r.baseRareLootChance * (1 + s('PercentRareLootChance').total));
    const pctCur = s('PercentCurrencyReward'), flatCur = s('FlatCurrencyReward');

    // Expected currency of one reward roll (CurrencyQuantityRange modified per bound, then uniform).
    let perSuccessCurrency: { currency: string; amount: number } | null = null;
    if (r.currencyReward) {
      const mod = (q: number) => Math.max(0, Math.floor((q + flatCur.total) * (1 + pctCur.total)));
      const lo = mod(r.currencyReward.minQuantity), hi = mod(r.currencyReward.maxQuantity);
      perSuccessCurrency = { currency: r.currencyReward.currency, amount: currencyChance * (lo + hi) / 2 };
    }
    const perSuccessItems = new Map<string, number>();
    tableItems(r.commonDropTable, fortune, doubling, commonChance, perSuccessItems);
    tableItems(r.rareDropTable, fortune, doubling, rareChance, perSuccessItems);

    calcs.set(r.id, {
      recipe: r,
      ctx,
      interval: Math.floor((r.baseInterval + flatI.total) * (1 + pctI.total)),
      stunInterval: Math.floor((BASE_STUN_INTERVAL + flatSI.total) * (1 + pctSI.total)),
      stealth,
      perception,
      success,
      maxStages: Math.max(1, r.stages + Math.trunc(flatSt.total)),
      currencyChance,
      commonChance,
      rareChance,
      fortune,
      doubling,
      avoid: s('StunAvoidanceChance').total,
      sameArea: s('SameAreaPickpocketChance').total,
      stats: {
        interval: { total: pctI.total, sources: [...flatI.sources, ...pctI.sources] },
        stealthFlat: flatS, stealthPct: pctS, perceptionFlat: flatP, perceptionPct: pctP,
        stunFlat: flatSI, stunPct: pctSI,
        skip: s('SkipStageChance'), doubling: s('DoublingChance'), avoid: s('StunAvoidanceChance'),
        fortune: s('FlatFortune'), sameArea: s('SameAreaPickpocketChance'),
      },
      perSuccessItems,
      perSuccessCurrency,
      unlocked: requirementsStatus(rc, reqsOf(r)).unlocked,
    });
  }

  const rows: ActionRate[] = [];
  for (const r of data.recipes.thieving) {
    const c = calcs.get(r.id)!;
    const st = requirementsStatus(rc, reqsOf(r));
    const skipStat = c.stats.skip!;
    const skip = Math.min(1, Math.max(0, skipStat.total));
    const successesNeeded = expectedStepTicks(c.maxStages, skip);
    const attempts = successesNeeded / c.success;
    const fails = attempts - successesNeeded;
    const stuns = fails * (1 - Math.min(1, Math.max(0, c.avoid)));
    const interval = quantizeMs(c.interval);
    const stunInterval = quantizeMs(c.stunInterval);
    const timePerActionMs = attempts * interval + stuns * stunInterval;

    // Rewards: per success (own + same-area extra pickpockets) and once on completion.
    const items = new Map<string, number>();
    const currencies = new Map<string, number>();
    const addCur = (cu: { currency: string; amount: number } | null, k: number) => { if (cu && cu.amount * k > 0) currencies.set(cu.currency, (currencies.get(cu.currency) ?? 0) + cu.amount * k); };
    for (const [item, q] of c.perSuccessItems) items.set(item, (items.get(item) ?? 0) + q * successesNeeded);
    addCur(c.perSuccessCurrency, successesNeeded);
    let sameAreaGp = 0;
    if (c.sameArea > 0) {
      for (const o of calcs.values()) {
        if (o === c || o.recipe.category !== r.category || o.recipe.recipeType !== r.recipeType || !o.unlocked) continue;
        const k = c.sameArea * successesNeeded * o.success;
        for (const [item, q] of o.perSuccessItems) items.set(item, (items.get(item) ?? 0) + q * k);
        addCur(o.perSuccessCurrency, k);
        sameAreaGp += k;
      }
    }
    tableItems(r.completionDropTable, c.fortune, c.doubling, 1, items);

    const xpFlat = eng.stat({ type: XP, name: 'FlatXPGained' }, eng.ctx('Experience', { skill }), c.ctx);
    const xpPct = eng.stat({ type: XP, name: 'PercentXPGained' }, eng.ctx('Experience', { skill }), c.ctx);
    const xp = ((r.baseExperience ?? 0) + xpFlat.total) * (1 + xpPct.total);

    const outputsPerAction: ItemAmount[] = [...items].filter(([, q]) => q > 0).map(([item, quantity]) => ({ item, quantity }));
    const currencyPerAction = [...currencies].map(([currency, amount]) => ({ currency, amount }));
    const gold = currencies.get(GOLD) ?? 0;
    const lines: BreakdownLine[] = [
      { label: 'Base interval', value: fmtMs(r.baseInterval) },
      { label: 'Attempt interval', value: fmtMs(interval), stat: c.stats.interval },
      { label: 'Stealth (level + bonuses)', value: String(c.stealth), stat: c.stats.stealthPct },
      { label: `Perception (base ${r.perception})`, value: String(c.perception), stat: c.stats.perceptionPct },
      { label: 'Success chance', value: fmtPct(c.success) },
      { label: `Stages ${c.maxStages}, skip ${fmtPct(skip)}`, value: `${successesNeeded.toFixed(2)} successes`, stat: skipStat },
      { label: 'Attempts per action', value: attempts.toFixed(2) },
      { label: `Stun (${fmtPct(1 - c.avoid)} of failures, ${fmtMs(stunInterval)})`, value: `${stuns.toFixed(2)} per action`, stat: c.stats.stunPct },
      { label: 'Gold per action', value: gold.toFixed(1) },
      { label: 'XP per action', value: xp.toFixed(2), stat: xpPct },
    ];
    if (c.fortune > 0) lines.push({ label: 'Fortune (loot quantity %)', value: String(c.fortune), stat: c.stats.fortune });
    if (c.doubling > 0) lines.push({ label: 'Loot doubling', value: fmtPct(c.doubling), stat: c.stats.doubling });
    if (sameAreaGp > 0) lines.push({ label: 'Extra same-area pickpockets', value: `${sameAreaGp.toFixed(2)} per action`, stat: c.stats.sameArea });
    const row = finishRow(rc, {
      skill,
      actionId: r.id,
      name: r.name,
      icon: r.icon,
      category: r.category,
      levelRequired: st.levelRequired,
      unlocked: st.unlocked,
      lockedReason: st.reason,
      timePerActionMs,
      xpPerAction: xp,
      inputsPerAction: [],
      outputsPerAction,
      currencyPerAction,
      breakdown: lines,
    }, [
      // ThievingActionPerformed fires on every attempt (success or failure); XP only on completion.
      { type: 'MelvorBase:ThievingActionPerformed', perAction: successesNeeded, props: { recipe: r.id, recipeType: r.recipeType, success: true } },
      { type: 'MelvorBase:ThievingActionPerformed', perAction: fails, props: { recipe: r.id, recipeType: r.recipeType, success: false } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]);
    const notes = [
      'Currency rewards are in currencyPerAction (gold is valued; outputs list only items).',
      'Damage taken on failures and death risk are not modeled.',
    ];
    if (r.recipeType?.endsWith(':Heist')) notes.push('Heist bonuses and distractions are not stored in the save and not modeled.');
    else if ((data.recipes.thievingDistractions?.length ?? 0) > 0) notes.push('Location distractions are not stored in the save and not modeled.');
    if (r.currencyReward && r.currencyReward.currency !== GOLD) notes.push(`Also drops ${r.currencyReward.currency.replace(/^.*:/, '')} (listed in currencyPerAction, not valued).`);
    row.notes = notes;
    rows.push(row);
  }

  // Skill-wide bonuses (neutral context: component only).
  const neutral = eng.ctx('ThievingAction', { skill });
  const xpCtx = eng.ctx('Experience', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': stat('PercentInterval', neutral),
    'Flat interval (ms)': stat('FlatInterval', neutral),
    'Stealth %': stat('PercentStealth', neutral),
    'Flat stealth': stat('FlatStealth', neutral),
    'Perception %': stat('PercentPerception', neutral),
    'Doubling chance': stat('DoublingChance', neutral),
    'Skip stage chance': stat('SkipStageChance', neutral),
    'Stun avoidance chance': stat('StunAvoidanceChance', neutral),
    'Fortune': stat('FlatFortune', neutral),
    'XP %': eng.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, neutral),
  };
  return { skill, rows, skillBonuses };
}
