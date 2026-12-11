/**
 * Thieving "Loot" view: for every listed target the drop table with odds, the survival numbers, the stealth reach, how the target is
 * accessed (lockpicks / key) and the distractions / heist bonuses, all for the player's current modifiers. Built on the same per-target
 * calculation as the rate engine (src/engine/rates/thieving.ts), so the numbers agree with the XP / Gold tabs.
 *
 *   const loot = thievingLoot(rc);                 // one entry per target that is listed in the game
 *   luck(0.04, 120, 9)                             // expected 4.8 drops of 120 successes, 9 seen -> percentile + bell curve
 *
 * Rules used:
 *   - A successful steal rolls currency (CurrencyLootChance), the common table (CommonLootChance) and the rare table
 *     (RareLootChance) independently; a full action (all stages) adds one roll of the completion table. A roll picks one entry by weight.
 *   - A drop event gives uniform(min..max) pieces x (1 + fortune / 100), rounded down, doubled with the doubling chance.
 *   - Same-area pickpockets (SameAreaPickpocketChance) roll the loot of the other unlocked targets of the same kind in the area
 *     (with their own success chance); those drops carry `from`.
 *   - "Time to first" counts drop events (not pieces): the expected wait is 1 / rate, 90 % of the time the first drop has arrived
 *     after ln(10) / rate.
 */
import type { ModifierValue, WeightedDrop } from '../data/types.ts';
import { computeSkillRates } from './rates/index.ts';
import {
  expectedFortuneQuantity, targetFlow, targetSurvival, thievingCalcs, thievingPlayer, thievingRequirements,
  type ThievingCalc, type TargetFlow,
} from './rates/thieving.ts';
import { itemName, levelOf, requirementStatus, requirementsStatus, type RateContext } from './rates/common.ts';
import { missingForStats, type MissingEntry, type StatPotential } from './potential.ts';
import { fillPlaceholders } from './modifiers.ts';
import { formatModifier } from './mastery.ts';

const THIEVING = 'MelvorBase:Thieving';
const T = 'MelvorBase:ThievingAction';

export interface DropStat {
  /** Item id, or currency id for kind 'currency'. */
  item: string;
  kind: 'currency' | 'common' | 'rare' | 'completion';
  /** P(this drop on one successful steal); for completion: per full action. */
  chancePerSuccess: number;
  /** Expected quantity per hour (fortune, doubling included). */
  perHour: number;
  /** 1 / (drop events per hour). Infinity when the drop cannot happen. */
  expectedHoursToFirst: number;
  /** Hours until the first drop has arrived with 90 % probability: ln(10) / event rate. */
  hours90: number;
  /** Average quantity of one drop event. */
  quantityPerDrop: number;
  /** Drop events per hour. */
  eventsPerHour: number;
  /** Set when the drop comes from another target of the same area (same-area pickpocket). */
  from?: string;
}

export interface Survival {
  maxHp: number;
  maxHit: number;
  failsPerHour: number;
  /** Expected damage taken per hour (avoided hits excluded). */
  damagePerHour: number;
  /** Chance a failed steal deals no damage. */
  damageAvoidChance: number;
  food?: { item: string; healing: number; perHour: number; inBank: number; lastsHours: number };
  /** P(death within one hour) from full hitpoints, with food while it lasts. */
  deathChancePerHour: number;
  /** P(death within one hour) from full hitpoints without food (after it runs out, or with none). */
  deathChancePerHourNoFood: number;
  /** Expected hours until the first death (with food while it lasts, then without); absent when a death cannot happen. */
  stopsAfterHours?: number;
  /** True when the exact chain was too large and a coarser / tail estimate was used. */
  approximate: boolean;
  /** Plain text: what a death costs. */
  deathCost: string;
}

export interface StealthView {
  current: number;
  perception: number;
  success: number;
  /** With the missing sources whose requirements are already met (bank items, craftable / buyable now). */
  bestNowStealth: number;
  bestNowSuccess: number;
  /** With every missing source in the game (per toolbelt slot only the best item counts). An upper bound: flat and percent stealth are
   *  optimised separately. */
  bestEverStealth: number;
  bestEverSuccess: number;
  /** Missing sources of stealth and perception (`MissingEntry.stat` names the stat), including this chest's key. */
  missing: MissingEntry[];
}

export interface AccessView {
  needsAccess: boolean;
  hasKey: boolean;
  keyItem?: string;
  lockpicksPerHour?: number;
  /** Lockpicks in the bank. They are not used until equipped: toolbelt stacks are not refilled from the bank. */
  lockpicksInBank?: number;
  /** Lockpicks equipped now. */
  lockpicksEquipped?: number;
  /** Hours the equipped lockpicks last without a key; the chest cannot be opened after that. */
  lastsHours?: number;
}

export interface BonusView { id: string; name: string; active: boolean; bonusesText: string[]; requirement?: string }

export interface TargetLoot {
  recipe: string;
  unlocked: boolean;
  levelRequired: number;
  /** Why the target is locked ("Needs a Lockpick or Thug Chest Key", or the unmet requirement). Absent when unlocked. */
  lockedReason?: string;
  /** True when only the lockpick / key is missing (level and other requirements are met). */
  lockedByAccess?: boolean;
  successPerAttempt: number;
  attemptsPerHour: number;
  successesPerHour: number;
  stages: number;
  xpPerHour: number;
  /** Gold per hour after the cost of food and lockpicks (the Gold tab's net value). */
  gpPerHour: number;
  drops: DropStat[];
  survival: Survival;
  stealth: StealthView;
  access: AccessView;
  heistBonuses: BonusView[];
  distractions: BonusView[];
}

const DEATH_COST = 'Your hitpoints are restored, a random toolbelt slot loses 10% of its stack (at least 1; a single item is lost), and thieving stops.';

// ===================================================================================================== drops
function tableShares(table: readonly WeightedDrop[] | undefined): { drop: WeightedDrop; share: number }[] {
  if (!table?.length) return [];
  const total = table.reduce((s, d) => s + d.weight, 0);
  return total > 0 ? table.map((drop) => ({ drop, share: drop.weight / total })) : [];
}

function dropStat(item: string, kind: DropStat['kind'], chancePerSuccess: number, eventsPerHour: number, quantityPerDrop: number, from?: string): DropStat {
  return {
    item, kind, chancePerSuccess, perHour: eventsPerHour * quantityPerDrop, eventsPerHour, quantityPerDrop,
    expectedHoursToFirst: eventsPerHour > 0 ? 1 / eventsPerHour : Infinity,
    hours90: eventsPerHour > 0 ? Math.LN10 / eventsPerHour : Infinity,
    ...(from ? { from } : {}),
  };
}

/** Drops of the successful steals of `c` (per hour of the thief's own successful steals `successesPerHour`). */
function successDrops(c: ThievingCalc, successesPerHour: number, scale: number, from?: string): DropStat[] {
  const out: DropStat[] = [];
  const cur = c.recipe.currencyReward;
  if (cur && c.currencyChance > 0 && c.currencyAverage > 0) {
    out.push(dropStat(cur.currency, 'currency', c.currencyChance * scale, successesPerHour * c.currencyChance * scale, c.currencyAverage, from));
  }
  const tables: [WeightedDrop[] | undefined, number, 'common' | 'rare'][] = [
    [c.recipe.commonDropTable, c.commonChance, 'common'], [c.recipe.rareDropTable, c.rareChance, 'rare'],
  ];
  for (const [table, chance, kind] of tables) {
    if (chance <= 0) continue;
    for (const { drop, share } of tableShares(table)) {
      const q = expectedFortuneQuantity(drop.minQuantity, drop.maxQuantity, c.fortune) * (1 + c.doubling);
      out.push(dropStat(drop.item, kind, chance * share * scale, successesPerHour * chance * share * scale, q, from));
    }
  }
  return out;
}

function targetDrops(c: ThievingCalc, flow: TargetFlow, all: Map<string, ThievingCalc>): DropStat[] {
  const successesPerHour = flow.successesNeeded * flow.actionsPerHour;
  const out = successDrops(c, successesPerHour, 1);
  for (const { drop, share } of tableShares(c.recipe.completionDropTable)) {
    const q = expectedFortuneQuantity(drop.minQuantity, drop.maxQuantity, c.fortune) * (1 + c.doubling);
    out.push(dropStat(drop.item, 'completion', share, flow.actionsPerHour * share, q));
  }
  if (c.sameArea > 0) {
    for (const o of all.values()) {
      if (o === c || o.recipe.category !== c.recipe.category || o.recipe.recipeType !== c.recipe.recipeType || !o.unlocked) continue;
      out.push(...successDrops(o, successesPerHour, c.sameArea * o.success, o.recipe.id));
    }
  }
  return out;
}

// ===================================================================================================== stealth
function stealthView(rc: RateContext, c: ThievingCalc, level: number): StealthView {
  const objects = c.ctx.objects;
  const st = (name: string) => ({ type: T, name });
  const pots = missingForStats(rc, THIEVING, [
    { label: 'Flat stealth', ref: st('FlatStealth'), objects, total: c.stats.stealthFlat!.total },
    { label: 'Stealth %', ref: st('PercentStealth'), objects, total: c.stats.stealthPct!.total },
    { label: 'Flat perception', ref: st('FlatPerception'), objects, total: c.stats.perceptionFlat!.total },
    { label: 'Perception %', ref: st('PercentPerception'), objects, total: c.stats.perceptionPct!.total },
  ]);
  const at = (key: 'maxNow' | 'maxPossible') => {
    const stealth = Math.max(Math.floor((level + pots['Flat stealth']![key]) * (1 + pots['Stealth %']![key])), 0);
    const perception = Math.max(Math.floor((c.recipe.perception + pots['Flat perception']![key]) * (1 + pots['Perception %']![key])), 0);
    return { stealth, success: Math.min(1, (100 + stealth) / (100 + perception)) };
  };
  const now = at('maxNow');
  const ever = at('maxPossible');
  const missing: MissingEntry[] = [];
  for (const p of Object.values(pots) as StatPotential[]) {
    missing.push(...p.missing);
    for (const g of p.slots) missing.push(g.best);
  }
  // Never report a best below the current value (percent / flat interplay can only round down).
  return {
    current: c.stealth, perception: c.perception, success: c.success,
    bestNowStealth: Math.max(c.stealth, now.stealth), bestNowSuccess: Math.max(c.success, now.success),
    bestEverStealth: Math.max(c.stealth, ever.stealth), bestEverSuccess: Math.max(c.success, ever.success),
    missing,
  };
}

// ===================================================================================================== access
function accessView(rc: RateContext, c: ThievingCalc, flow: TargetFlow): AccessView {
  const reqs = (c.recipe.accessRequirements ?? []) as { type: string; item?: string }[];
  const items = reqs.filter((r) => r.type === 'MelvorBase:ToolbeltItemEquipped' && r.item).map((r) => r.item!);
  if (!items.length) return { needsAccess: false, hasKey: false };
  const toolbelt = (item: string) => rc.ix.items.get(item)?.capabilities?.toolbelt;
  const lockpick = items.find((i) => toolbelt(i)?.consumesOn?.length);
  const keyItem = items.find((i) => i !== lockpick);
  const equipped = (item: string) => Object.values(rc.player.toolbelt[THIEVING] ?? {}).reduce((n, e) => n + (e.item === item ? Math.max(0, e.quantity) : 0), 0);
  const hasKey = !!keyItem && equipped(keyItem) > 0;
  const out: AccessView = { needsAccess: true, hasKey, ...(keyItem ? { keyItem } : {}) };
  if (lockpick) {
    // Consumed on every attempt of a chest (success or failure) unless the toolbelt preservation chance saves it.
    const cap = toolbelt(lockpick)!;
    const slotType = (cap as { fitsInSlot?: string }).fitsInSlot ?? '';
    const category = rc.data.toolbelt.slotTypes.find((t) => t.id === slotType)?.category as string | undefined;
    const ctx = rc.engine.ctx('Toolbelt', { skill: THIEVING, slotType, slotCategory: category, item: lockpick });
    const preservation = Math.min(1, Math.max(0, rc.engine.stat({ type: 'MelvorBase:Toolbelt', name: 'PreservationChance' }, ctx).total));
    const perHour = flow.attempts * flow.actionsPerHour * (1 - preservation);
    const inBank = rc.player.bank.totals[lockpick] ?? 0;
    out.lockpicksPerHour = perHour;
    out.lockpicksInBank = inBank;
    out.lockpicksEquipped = equipped(lockpick);
    out.lastsHours = perHour > 0 ? equipped(lockpick) / perHour : Infinity;
  }
  return out;
}

// ===================================================================================================== bonuses
function bonusViews(rc: RateContext, kind: 'distraction' | 'heist', ids: readonly string[], owner: { id: string }, fill: Record<string, string>): BonusView[] {
  const defs = new Map(
    ((kind === 'distraction' ? rc.data.recipes.thievingDistractions : rc.data.recipes.thievingHeistBonuses) as unknown as
      { id: string; name: string; bonuses?: ModifierValue[]; requirements?: unknown[] }[]).map((d) => [d.id, d]),
  );
  const out: BonusView[] = [];
  for (const id of ids) {
    const d = defs.get(id);
    if (!d) continue;
    const active = rc.engine.sources.some((s) => s.id === `${kind}:${owner.id}:${id}`);
    const unmet = (d.requirements ?? []).map((r) => requirementStatus(rc, r as { type: string })).filter((s) => s.met !== true).map((s) => s.label);
    out.push({
      id, name: d.name, active,
      bonusesText: fillPlaceholders(d.bonuses ?? [], fill).map((v) => formatModifier(rc.data, v)),
      ...(!active && unmet.length ? { requirement: unmet.join(' and ') } : {}),
    });
  }
  return out;
}

// ===================================================================================================== survival
function survivalView(rc: RateContext, c: ThievingCalc, flow: TargetFlow): Survival {
  const sv = targetSurvival(rc, c, flow);
  const o = sv.outcome;
  const { food: selected } = thievingPlayer(rc);
  const failsPerHour = flow.failsPerHour;
  const out: Survival = {
    maxHp: sv.maxHp,
    maxHit: sv.maxHit,
    failsPerHour,
    damagePerHour: failsPerHour * (1 - c.damageAvoid) * (sv.maxHit + 1) / 2,
    damageAvoidChance: c.damageAvoid,
    deathChancePerHour: o.deathChancePerHour,
    deathChancePerHourNoFood: o.deathChancePerHourNoFood,
    approximate: o.approximate,
    deathCost: DEATH_COST,
  };
  if (selected) {
    const perHour = o.foodPerFail * failsPerHour;
    out.food = {
      item: selected.item, healing: selected.autoEatHealing, perHour, inBank: selected.inBank,
      lastsHours: selected.inBank <= 0 ? 0 : perHour > 0 ? selected.inBank / perHour : Infinity,
    };
  }
  if (o.canDie && Number.isFinite(o.expectedHoursToDeath)) out.stopsAfterHours = o.expectedHoursToDeath;
  return out;
}

// ===================================================================================================== main
/** Loot view of every listed thieving target (same rows as the Thieving rate tabs, in game order). */
/** Every listed target, or only `only` (a recipe id). */
export function thievingLoot(rc: RateContext, only?: string): TargetLoot[] {
  const calcs = thievingCalcs(rc);
  const rateRows = new Map(computeSkillRates(rc, THIEVING).rows.map((r) => [r.actionId, r]));
  const level = levelOf(rc.player, THIEVING);
  const out: TargetLoot[] = [];
  for (const r of rc.data.recipes.thieving) {
    if (only && r.id !== only) continue;
    const row = rateRows.get(r.id);
    if (!row) continue; // not listed in the game
    const c = calcs.get(r.id)!;
    const flow = targetFlow(c);
    const status = requirementsStatus(rc, thievingRequirements(rc, r));
    let lockedReason: string | undefined;
    let lockedByAccess = false;
    if (!status.unlocked) {
      const loc = (rc.data.recipes.thievingLocations as unknown as { id: string; requirements?: unknown[] }[]).find((l) => l.id === r.category);
      const rest = requirementsStatus(rc, [...(r.requirements ?? []), ...(loc?.requirements ?? [])]);
      const items = ((r.accessRequirements ?? []) as { item?: string }[]).map((a) => a.item).filter((x): x is string => !!x);
      if (rest.unlocked && items.length) {
        lockedByAccess = true;
        lockedReason = `Needs a ${items.map((i) => itemName(rc.ix, i)).join(' or ')}`;
      } else lockedReason = status.reason ?? rest.reason;
    }
    const location = (rc.data.recipes.thievingLocations as unknown as { id: string; availableDistractions?: string[] }[]).find((l) => l.id === r.category);
    out.push({
      recipe: r.id,
      unlocked: status.unlocked,
      levelRequired: status.levelRequired,
      ...(lockedReason ? { lockedReason, lockedByAccess } : {}),
      successPerAttempt: c.success,
      attemptsPerHour: flow.attempts * flow.actionsPerHour,
      successesPerHour: flow.successesNeeded * flow.actionsPerHour,
      stages: c.maxStages,
      xpPerHour: row.xpPerHour,
      gpPerHour: row.netGpPerHour,
      drops: targetDrops(c, flow, calcs),
      survival: survivalView(rc, c, flow),
      stealth: stealthView(rc, c, level),
      access: accessView(rc, c, flow),
      heistBonuses: bonusViews(rc, 'heist', (r.heistBonuses ?? []) as string[], r, { Recipe: r.id }),
      distractions: location ? bonusViews(rc, 'distraction', location.availableDistractions ?? [], location, { Category: location.id }) : [],
    });
  }
  return out;
}

/** Display name of a drop item or currency. */
export function dropName(rc: RateContext, item: string): string {
  return rc.ix.items.get(item)?.name ?? (rc.data.currencies.find((c) => c.id === item)?.name ?? itemName(rc.ix, item));
}

// ===================================================================================================== luck
/** ln(Gamma(x)) (Lanczos). */
function lnGamma(x: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = c[0]!;
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

/** Continued fraction of the incomplete beta function (modified Lentz). */
function betaCf(a: number, b: number, x: number): number {
  const tiny = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 10000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}

/** Regularized incomplete beta I_x(a, b). */
function regIncBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaCf(a, b, x)) / a : 1 - (front * betaCf(b, a, 1 - x)) / b;
}

/** P(X <= k) of Binomial(n, p). */
function binomialCdf(n: number, p: number, k: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;
  return regIncBeta(1 - p, n - k, k + 1);
}

const erf = (x: number): number => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
};

function binomialPmf(n: number, p: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  return Math.exp(lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

export interface LuckResult {
  /** Expected number of drop events: successes x p. */
  mean: number;
  sd: number;
  /** Mid-p percentile P(X < actual) + P(X = actual) / 2: the share of players with fewer drops, ties counted half. */
  percentile: number;
  /** P(X >= actual): the share with at least this many. */
  atLeast: number;
  /**
   * Shares of players with fewer, exactly as many and more drops after the same number of successful steals. With small
   * counts the tie share is large (0 drops of a rare item is the most common result), so the three are shown instead of
   * a single percentile.
   */
  fewer: number;
  same: number;
  more: number;
  /** About 60 points of the distribution around the mean (x = number of drops, p = probability of exactly x), for an SVG. */
  curve: { x: number; p: number }[];
}

/**
 * Luck of the drops so far: the number of drop events after `successes` successful steals is Binomial(successes, p) with
 * p = `expectedPerSuccess`. `actual` is the observed count. The percentile is the mid-p value P(X < actual) + P(X = actual) / 2 and exact (regularized incomplete beta); above 1e9 trials a
 * normal approximation is used.
 */
export function luck(expectedPerSuccess: number, successes: number, actual: number): LuckResult {
  const n = Math.max(0, Math.round(successes));
  const p = Math.min(1, Math.max(0, expectedPerSuccess));
  const mean = n * p;
  const sd = Math.sqrt(n * p * (1 - p));
  const big = n > 1e9;
  const cdf = (k: number): number => {
    if (big) return sd > 0 ? 0.5 * (1 + erf((k + 0.5 - mean) / (sd * Math.SQRT2))) : k >= mean ? 1 : 0;
    return binomialCdf(n, p, k);
  };
  const a = Math.round(actual);
  const below = a <= 0 ? 0 : cdf(a - 1);
  const percentile = Math.min(1, Math.max(0, (below + cdf(a)) / 2));
  const atLeast = a <= 0 ? 1 : 1 - cdf(a - 1);
  // About 60 points over mean +- 4 sd (always including 0 when the mean is small) and the actual value.
  const lo = Math.max(0, Math.floor(Math.min(mean - 4 * sd, a)));
  const hi = Math.min(n, Math.ceil(Math.max(mean + 4 * sd, a, lo + 8)));
  const step = Math.max(1, Math.ceil((hi - lo) / 60));
  const curve: { x: number; p: number }[] = [];
  for (let x = lo; x <= hi; x += step) {
    const px = big
      ? (sd > 0 ? Math.exp(-0.5 * ((x - mean) / sd) ** 2) / (sd * Math.sqrt(2 * Math.PI)) : x === Math.round(mean) ? 1 : 0)
      : binomialPmf(n, p, x);
    curve.push({ x, p: px });
  }
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const upTo = cdf(a);
  // Share of players with fewer / exactly as many / more drops after the same number of successful steals.
  const fewer = clamp(below);
  const more = clamp(1 - upTo);
  return { mean, sd, percentile, atLeast: clamp(atLeast), fewer, same: clamp(1 - fewer - more), more, curve };
}
