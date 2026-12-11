/**
 * Thieving rate engine. Mirrors the game's thieving rules (per-attempt timer handling and the
 * thieving stat computations).
 *
 * One "action" = one full pickpocket of a target (all stages). Every timer fire is an attempt:
 *   success (SuccessChance = min(1, (100 + stealth) / (100 + perception))): currency / common / rare loot rolls, then the stage
 *     counter advances by 1 (or 2 with SkipStageChance); XP + completion drops are granted when the counter passes MaxStages.
 *   failure: damage, and unless StunAvoidanceChance saves it a stun: the next timer fire (StunInterval) only ends the stun.
 * Expected time per action = attempts * interval + stuns * stunInterval, attempts = E[successes needed] / success chance.
 *
 * Failed steals also hurt: damage uniform over 1..Damage (DamageAvoidanceChance avoids it). The survival model (src/engine/survival.ts)
 * turns that, the player's hitpoints and the selected thieving food into a food use per action and the expected time until the first
 * death, after which thieving stops (BankCoverage.stopsAfterMs / limitReason).
 */
import type { WeightedDrop, ThievingRecipe as ThievingRow } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import type { QueryContext } from '../modifiers.ts';
import {
  expectedStepTicks, finishRow, fmtMs, fmtPct, GOLD, HOUR_MS, itemName, levelOf, quantizeMs, requirementsStatus,
  type ConsumableUse, type RateContext,
} from './common.ts';
import { withEngine } from './common.ts';
import { autoEatTrigger, maxHitpoints, thievingFoodStats, type FoodStats, type MaxHitpoints } from '../player-stats.ts';
import { survival, type FoodRule, type SurvivalOutcome } from '../survival.ts';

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
function tableItems(table: readonly WeightedDrop[] | undefined, fortune: number, doubling: number, scale: number, into: Map<string, number>, events?: Map<string, number>): void {
  if (!table?.length || scale <= 0) return;
  const total = table.reduce((s, d) => s + d.weight, 0);
  if (total <= 0) return;
  for (const d of table) {
    const q = expectedFortuneQuantity(d.minQuantity, d.maxQuantity, fortune) * (1 + doubling);
    into.set(d.item, (into.get(d.item) ?? 0) + (scale * d.weight * q) / total);
    events?.set(d.item, (events.get(d.item) ?? 0) + (scale * d.weight) / total);
  }
}

/** Everything the rate and loot engines need about one target, from the current modifiers. */
export interface ThievingCalc {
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
  /** StunAvoidanceChance. */
  avoid: number;
  /** DamageAvoidanceChance: chance a failed steal deals no damage. */
  damageAvoid: number;
  /** SkipStageChance (clamped to 0..1). */
  skip: number;
  sameArea: number;
  stats: Record<string, StatTotal>;
  /** Expected items / gold of ONE successful pickpocket (no completion drops). */
  perSuccessItems: Map<string, number>;
  /** Drop events per success, by item (same tables as perSuccessItems). */
  perSuccessEvents: Map<string, number>;
  /** Expected currency of ONE successful pickpocket (currency loot chance x average reward). */
  perSuccessCurrency: { currency: string; amount: number } | null;
  /** Average amount of one currency reward (when the roll hits). */
  currencyAverage: number;
  unlocked: boolean;
}

/** Expected course of one full action (all stages) of a target. */
export interface TargetFlow {
  /** Successful steals needed (stage skips included). */
  successesNeeded: number;
  attempts: number;
  fails: number;
  /** Stuns that actually happen (failures not saved by StunAvoidanceChance). */
  stuns: number;
  /** Real timer lengths (whole ticks). */
  interval: number;
  stunInterval: number;
  timePerActionMs: number;
  actionsPerHour: number;
  failsPerHour: number;
}

export function targetFlow(c: ThievingCalc): TargetFlow {
  const successesNeeded = expectedStepTicks(c.maxStages, c.skip);
  const attempts = successesNeeded / c.success;
  const fails = attempts - successesNeeded;
  const stuns = fails * (1 - Math.min(1, Math.max(0, c.avoid)));
  const interval = quantizeMs(c.interval);
  const stunInterval = quantizeMs(c.stunInterval);
  const timePerActionMs = attempts * interval + stuns * stunInterval;
  const actionsPerHour = timePerActionMs > 0 ? HOUR_MS / timePerActionMs : 0;
  return { successesNeeded, attempts, fails, stuns, interval, stunInterval, timePerActionMs, actionsPerHour, failsPerHour: fails * actionsPerHour };
}

/** The player's hitpoints and selected food, shared by every target. */
export interface ThievingPlayer { maxHp: MaxHitpoints; food?: FoodStats }

const playerCache = new WeakMap<RateContext, ThievingPlayer>();
export function thievingPlayer(rc: RateContext): ThievingPlayer {
  let p = playerCache.get(rc);
  if (!p) {
    const food = thievingFoodStats(rc);
    playerCache.set(rc, (p = { maxHp: maxHitpoints(rc), ...(food ? { food } : {}) }));
  }
  return p;
}

export interface TargetSurvival {
  maxHp: number;
  /** Highest hit of a failed steal. */
  maxHit: number;
  outcome: SurvivalOutcome;
  /** Auto-eat rule used (absent without food in the bank). */
  foodRule?: FoodRule;
  food?: FoodStats;
}

/** Survival of the player while stealing from `c` (food = the selected thieving food while it is in the bank). */
export function targetSurvival(rc: RateContext, c: ThievingCalc, flow: TargetFlow): TargetSurvival {
  const { maxHp, food } = thievingPlayer(rc);
  const hasFood = !!food && food.inBank > 0;
  const foodRule: FoodRule | undefined = hasFood && food
    ? { trigger: autoEatTrigger(maxHp.total, food.threshold), limit: food.limit, healing: food.autoEatHealing, stock: food.inBank, preservation: food.preservation }
    : undefined;
  const maxHit = c.recipe.damage;
  // The food's own bonuses (e.g. damage avoidance, stealth) end with the last piece: the no-food phase uses the calc without them.
  let noFood: { avoid: number; failsPerHour: number } | undefined;
  if (foodRule) {
    const c2 = thievingCalcsWithoutFood(rc).get(c.recipe.id);
    if (c2 && c2 !== c) noFood = { avoid: c2.damageAvoid, failsPerHour: targetFlow(c2).failsPerHour };
  }
  const outcome = survival({
    maxHp: maxHp.total, maxHit, avoid: c.damageAvoid, failsPerHour: flow.failsPerHour, ...(foodRule ? { food: foodRule } : {}),
    ...(noFood ? { noFood } : {}),
  });
  return { maxHp: maxHp.total, maxHit, outcome, ...(foodRule && food ? { foodRule, food } : {}) };
}

const calcCache = new WeakMap<RateContext, Map<string, ThievingCalc>>();

/** Per-target calculations of the Thieving skill for the player's modifiers (cached per rate context). */
export function thievingCalcs(rc: RateContext, skill = 'MelvorBase:Thieving'): Map<string, ThievingCalc> {
  const hit = calcCache.get(rc);
  if (hit) return hit;
  const calcs = buildCalcs(rc, skill);
  calcCache.set(rc, calcs);
  return calcs;
}

const noFoodCache = new WeakMap<RateContext, Map<string, ThievingCalc>>();

/** Like `thievingCalcs` but without the selected food's bonuses (what applies once the food is used up). Same map when the food has none. */
export function thievingCalcsWithoutFood(rc: RateContext, skill = 'MelvorBase:Thieving'): Map<string, ThievingCalc> {
  const hit = noFoodCache.get(rc);
  if (hit) return hit;
  const food = rc.player.thievingFood;
  const sourceId = food ? `food:${food}` : '';
  const calcs = food && rc.engine.sources.some((x) => x.id === sourceId)
    ? buildCalcs(withEngine(rc, rc.engine.withChanges([], [sourceId])), skill)
    : thievingCalcs(rc, skill);
  noFoodCache.set(rc, calcs);
  return calcs;
}

/** Requirements of a target: its own, its access requirements (chest key / lockpick) and its location's. */
export function thievingRequirements(rc: RateContext, r: ThievingRow): unknown[] {
  const loc = rc.data.recipes.thievingLocations.find((l) => l.id === r.category);
  return [...(r.requirements ?? []), ...(r.accessRequirements ?? []), ...(((loc as { requirements?: unknown[] } | undefined)?.requirements) ?? [])];
}

function buildCalcs(rc: RateContext, skill: string): Map<string, ThievingCalc> {
  const { engine: eng, data } = rc;
  const level = levelOf(rc.player, skill);
  const stat = (name: string, ctx: QueryContext): StatTotal => eng.stat({ type: T, name }, ctx);
  const reqsOf = (r: ThievingRow): unknown[] => thievingRequirements(rc, r);

  const calcs = new Map<string, ThievingCalc>();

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
    let currencyAverage = 0;
    if (r.currencyReward) {
      const mod = (q: number) => Math.max(0, Math.floor((q + flatCur.total) * (1 + pctCur.total)));
      const lo = mod(r.currencyReward.minQuantity), hi = mod(r.currencyReward.maxQuantity);
      currencyAverage = (lo + hi) / 2;
      perSuccessCurrency = { currency: r.currencyReward.currency, amount: currencyChance * currencyAverage };
    }
    const perSuccessItems = new Map<string, number>();
    const perSuccessEvents = new Map<string, number>();
    tableItems(r.commonDropTable, fortune, doubling, commonChance, perSuccessItems, perSuccessEvents);
    tableItems(r.rareDropTable, fortune, doubling, rareChance, perSuccessItems, perSuccessEvents);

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
      damageAvoid: Math.min(1, Math.max(0, s('DamageAvoidanceChance').total)),
      skip: Math.min(1, Math.max(0, s('SkipStageChance').total)),
      sameArea: s('SameAreaPickpocketChance').total,
      stats: {
        interval: { total: pctI.total, sources: [...flatI.sources, ...pctI.sources] },
        stealthFlat: flatS, stealthPct: pctS, perceptionFlat: flatP, perceptionPct: pctP,
        stunFlat: flatSI, stunPct: pctSI,
        skip: s('SkipStageChance'), doubling: s('DoublingChance'), avoid: s('StunAvoidanceChance'), damageAvoid: s('DamageAvoidanceChance'),
        fortune: s('FlatFortune'), sameArea: s('SameAreaPickpocketChance'),
      },
      perSuccessItems,
      perSuccessEvents,
      perSuccessCurrency,
      currencyAverage,
      unlocked: requirementsStatus(rc, reqsOf(r)).unlocked,
    });
  }
  return calcs;
}

const fmtHours = (h: number): string => (h >= 100 ? `${Math.round(h)} h` : h >= 1 ? `${h.toFixed(1)} h` : `${Math.round(h * 60)} min`);

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng, data } = rc;
  const stat = (name: string, ctx: QueryContext): StatTotal => eng.stat({ type: T, name }, ctx);
  const calcs = thievingCalcs(rc, skill);

  const rows: ActionRate[] = [];
  for (const r of data.recipes.thieving) {
    const c = calcs.get(r.id)!;
    const st = requirementsStatus(rc, thievingRequirements(rc, r));
    const skipStat = c.stats.skip!;
    const skip = c.skip;
    const flow = targetFlow(c);
    const { successesNeeded, attempts, fails, stuns, interval, stunInterval, timePerActionMs } = flow;

    // Rewards: per success (own + same-area extra pickpockets) and once on completion.
    const items = new Map<string, number>();
    const currencies = new Map<string, number>();
    const addCur = (cu: { currency: string; amount: number } | null, k: number) => { if (cu && cu.amount * k > 0) currencies.set(cu.currency, (currencies.get(cu.currency) ?? 0) + cu.amount * k); };
    const events = new Map<string, number>();
    const addEvents = (from: Map<string, number>, k: number) => { for (const [item, e] of from) events.set(item, (events.get(item) ?? 0) + e * k); };
    for (const [item, q] of c.perSuccessItems) items.set(item, (items.get(item) ?? 0) + q * successesNeeded);
    addEvents(c.perSuccessEvents, successesNeeded);
    addCur(c.perSuccessCurrency, successesNeeded);
    let sameAreaGp = 0;
    if (c.sameArea > 0) {
      for (const o of calcs.values()) {
        if (o === c || o.recipe.category !== r.category || o.recipe.recipeType !== r.recipeType || !o.unlocked) continue;
        const k = c.sameArea * successesNeeded * o.success;
        for (const [item, q] of o.perSuccessItems) items.set(item, (items.get(item) ?? 0) + q * k);
        addEvents(o.perSuccessEvents, k);
        addCur(o.perSuccessCurrency, k);
        sameAreaGp += k;
      }
    }
    tableItems(r.completionDropTable, c.fortune, c.doubling, 1, items, events);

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

    // Damage, food and the expected death (unlocked targets only: the rows of locked ones are never played).
    const uses: ConsumableUse[] = [];
    let stopsAfterMs: number | undefined;
    let deathNote: string | undefined;
    if (st.unlocked && fails > 0) {
      const sv = targetSurvival(rc, c, flow);
      const o = sv.outcome;
      lines.push({ label: `Damage per failed steal (1-${sv.maxHit}, ${fmtPct(c.damageAvoid)} avoided)`, value: `${sv.maxHp} max hitpoints`, stat: c.stats.damageAvoid });
      if (sv.food && sv.foodRule && o.foodPerFail > 0) {
        const name = itemName(rc.ix, sv.food.item);
        const perAction = o.foodPerFail * fails;
        uses.push({
          item: sv.food.item, perAction, fires: o.eatsPerFail * fails, preservation: sv.food.preservation, stock: sv.food.inBank,
          detail: `${perAction.toFixed(4)} per action (auto-eat at ${fmtPct(sv.food.threshold)}, ${sv.food.autoEatHealing} hp per piece); ${sv.food.inBank} in the bank, lasts ${fmtMs((sv.food.inBank / perAction) * timePerActionMs)}`,
        });
        lines.push({ label: `Food: ${name}`, value: `${(perAction * flow.actionsPerHour).toFixed(1)} per hour` });
      }
      if (o.canDie && Number.isFinite(o.expectedHoursToDeath)) {
        stopsAfterMs = o.expectedHoursToDeath * HOUR_MS;
        lines.push({ label: `Expected death after ~${fmtHours(o.expectedHoursToDeath)}`, value: 'thieving stops' });
        deathNote = 'A death restores your hitpoints, costs 10% of a random toolbelt slot (the whole item for single items) and stops thieving.';
      }
    }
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
      dropEventsPerAction: Object.fromEntries([...events].filter(([, e]) => e > 0)),
      currencyPerAction,
      breakdown: lines,
    }, [
      // ThievingActionPerformed fires on every attempt (success or failure); XP only on completion.
      { type: 'MelvorBase:ThievingActionPerformed', perAction: successesNeeded, props: { recipe: r.id, recipeType: r.recipeType, success: true } },
      { type: 'MelvorBase:ThievingActionPerformed', perAction: fails, props: { recipe: r.id, recipeType: r.recipeType, success: false } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ], { uses, stopsAfterMs, accessItems: ((r.accessRequirements ?? []) as { item?: string }[]).map((a) => a.item ?? '').filter(Boolean) });
    const notes = ['Currency rewards are in currencyPerAction (gold is valued; outputs list only items).'];
    if (deathNote) notes.push(deathNote);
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
