/**
 * Hunting rate engine. Mirrors the game's hunting rules (timer fire handling, track roll / progress / trap attempt /
 * tracking reset, hunting stats).
 *
 * One "action" = one trapped animal. Cycle: survey (interval, success = TrackingSuccessChance, guaranteed on the 3rd try)
 * -> track (RequiredSteps timer fires, each may skip a step) -> trap attempt (TrappingSuccessChance; consumes the trap unless
 * preserved, and one bait). A failed attempt either repeats the trap attempt (TrappingReattemptChance) or needs
 * `min tracking steps` more tracking. Failed traps stack the trap item's fail bonuses until the animal is trapped.
 *
 * An animal can be hunted with any trap of its type, or (some animals) without a trap. The rows do not depend on what is
 * selected in the game: every method is computed (`row.methods`), and the row itself is the usable one with the most XP/h,
 * without bait. `huntingVariant` gives any other setup (bait, another journal level), `savedHuntingRate` the one selected
 * in the save.
 */
import type { Bonuses, HuntingAnimal } from '../../data/types.ts';
import type { ActionMethod, ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { huntingJournalLevel, huntingJournalXp, ModifierEngine, obj, runtimeObjectId, type QueryContext, type ModifierSource } from '../modifiers.ts';
import {
  expectedStepTicks, finishRow, fmtMs, fmtPct, HOUR_MS, isActionDisplayed, isDisplayed, itemName, quantizeMs, requirementsStatus, requirementStatus,
  type ConsumableUse, type RateContext,
} from './common.ts';
import { bestMethod } from './methods.ts';

export const HUNTING = 'MelvorBase:Hunting';
export const TRAPLESS = 'trapless';
export const JOURNAL_MAX_LEVEL = 25;
const H = 'MelvorBase:HuntingAction';
const XP = 'MelvorBase:Experience';

interface AnimalState { selectedTrap: string | null; useBait: boolean; trapFailCount: number; traplessEnabled: boolean }
interface HuntingExtras {
  action?: { animals?: Record<string, AnimalState> };
  journal?: { entries: Record<string, { isDiscovered: boolean; xp: number }> };
}
type JournalBonus = { id: string; unlockLevel: number; journalModifierTemplate?: Bonuses };
type Reqs = Parameters<typeof requirementsStatus>[1];

/** How an animal is hunted. */
export interface HuntSetup {
  /** Trap item id, or TRAPLESS. Null: no trap chosen (no trap bonuses, no cost). */
  method: string | null;
  bait: boolean;
  /** Journal level of the animal (1..25). */
  level: number;
}

const clamp = (x: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, x));

/** Mean timer length (ms) of a uniform [min, max] interval, quantized to the game's ticks. */
function meanInterval(min: number, max: number): number {
  return min === max ? quantizeMs(min) : (min + max) / 2;
}

const catchCache = new Map<string, number>();
/**
 * Expected items of one product per catch: E[max(1, floor(max(1, q * pct) * mult))], pct = mean of two independent uniforms
 * U[0.5 + l, 1.3 + l] (size and weight, l = journal level / 100). `mult` = 1, 2 (doubled or rare species) or 4 (both).
 */
function catchQuantity(level: number, q: number, mult: number): number {
  const key = `${level}|${q}|${mult}`;
  const hit = catchCache.get(key);
  if (hit !== undefined) return hit;
  const n = 24;
  const lo = 0.5 + level / 100, width = 0.8;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const a = lo + ((i + 0.5) / n) * width;
      const b = lo + ((j + 0.5) / n) * width;
      sum += Math.max(1, Math.floor(Math.max(1, (q * (a + b)) / 2) * mult));
    }
  }
  const out = sum / (n * n);
  catchCache.set(key, out);
  return out;
}

// ------------------------------------------------------------------ traps of each type and how to get them

const trapCache = new WeakMap<RateContext['data'], Map<string, string[]>>();
/** Trap items per trap type, in game order. */
function trapsByType(rc: RateContext): Map<string, string[]> {
  let m = trapCache.get(rc.data);
  if (!m) {
    m = new Map();
    for (const it of rc.data.items) {
      const type = it.capabilities?.huntingTrap?.trapType;
      if (!type) continue;
      const list = m.get(type);
      if (list) list.push(it.id); else m.set(type, [it.id]);
    }
    trapCache.set(rc.data, m);
  }
  return m;
}

interface MethodAccess { available: boolean; owned: boolean; requirement?: string; order: number }

const labelsOf = (rc: RateContext, reqs: Reqs): string =>
  (reqs ?? []).map((r) => requirementStatus(rc, r as { type: string }).label).join(', ');

/** Can the player use this trap: in the bank, craftable or buyable. Null when it cannot be obtained at all (unused item, quest over). */
function trapAccess(rc: RateContext, trap: string): MethodAccess | null {
  const owned = (rc.player.bank.totals[trap] ?? 0) > 0;
  let requirement: string | undefined;
  let order = Infinity;
  let available = owned;
  for (const r of rc.data.recipes.artisan) {
    if (!r.skill || !(r.products ?? []).some((p) => p.item === trap) || !isActionDisplayed(rc, r.skill, r.id)) continue;
    const st = requirementsStatus(rc, r.requirements);
    if (st.unlocked) available = true;
    if (st.levelRequired < order) { order = st.levelRequired; requirement = labelsOf(rc, r.requirements); }
  }
  for (const p of rc.data.shop.purchases) {
    if (!(p.provides?.items ?? []).some((i) => i.item === trap) || !isDisplayed(rc, p)) continue;
    if (requirementsStatus(rc, p.requirements).unlocked) available = true;
    requirement ??= labelsOf(rc, p.requirements) || undefined;
  }
  if (!owned && requirement === undefined && !available) return null;
  return { available, owned, requirement, order };
}

// ------------------------------------------------------------------ one animal, one setup

/** Bonuses that depend on the setup: journal levels up to `level`, the trap or trapless bonus, bait. */
function setupSources(rc: RateContext, a: HuntingAnimal, set: HuntSetup): ModifierSource[] {
  const extraObjects = [obj('Runtime', runtimeObjectId('hunting', a.id))];
  const out: ModifierSource[] = [];
  const add = (id: string, label: string, values: Bonuses | undefined): void => {
    if (values?.length) out.push({ id, kind: 'hunting', label, values, multiplier: 1, extraObjects });
  };
  for (const b of rc.data.recipes.hunting.journalBonuses as unknown as JournalBonus[]) {
    if (b.unlockLevel <= set.level) add(`journal:${b.id}`, `Journal level ${b.unlockLevel}`, b.journalModifierTemplate);
  }
  if (set.method === TRAPLESS) add('trapless', 'Trapless', a.traplessBonuses);
  else if (set.method) add('trap', itemName(rc.ix, set.method), rc.ix.items.get(set.method)?.capabilities?.huntingTrap?.trapBonuses);
  if (set.bait && a.preferredBait) add('bait', itemName(rc.ix, a.preferredBait), a.baitModifierTemplate);
  return out;
}

const addStats = (a: StatTotal, b: StatTotal): StatTotal => ({ ...a, total: a.total + b.total, sources: [...a.sources, ...b.sources] });

interface AnimalEnv {
  rc: RateContext;
  a: HuntingAnimal;
  ctx: QueryContext;
  /** Stats without anything bound to this animal (journal, trap, bait). */
  shared: (name: string) => StatTotal;
  level: number;
  discovered: boolean;
  surveyBase: number;
  species: Map<string, { extraProducts?: { item: string; quantity: number; chance: number }[] }>;
}

function animalEnv(rc: RateContext, a: HuntingAnimal): AnimalEnv {
  const ex = (rc.player.skillExtras[HUNTING] ?? {}) as HuntingExtras;
  const journal = ex.journal?.entries?.[a.id];
  const ctx = rc.engine.ctx('HuntingAction', { skill: HUNTING, animal: a.id });
  // Everything set per animal is bound to its runtime object: leaving that object out drops what is selected in the save.
  const runtime = obj('Runtime', runtimeObjectId('hunting', a.id));
  const bare: QueryContext = { objects: new Set([...ctx.objects].filter((o) => o !== runtime)) };
  const memo = new Map<string, StatTotal>();
  const loc = rc.data.recipes.hunting.locations.find((l) => l.id === a.location) as { baseSurveyInterval?: number } | undefined;
  return {
    rc, a, ctx,
    shared: (name) => {
      let hit = memo.get(name);
      if (!hit) memo.set(name, (hit = rc.engine.stat({ type: H, name }, bare)));
      return hit;
    },
    level: huntingJournalLevel(journal?.xp ?? 0),
    discovered: journal?.isDiscovered ?? true,
    surveyBase: loc?.baseSurveyInterval ?? 0,
    species: new Map(rc.data.recipes.hunting.species.map((s) => [s.id, s as never])),
  };
}

interface Cycle {
  s: (name: string) => StatTotal;
  timeMs: number;
  /** Tracking timer fires per catch (each gives journal XP). */
  trackFires: number;
  attempts: number;
  fails: number;
  surveyTries: number;
  surveyInterval: number;
  trackSuccess: number;
  trackMin: number; trackMax: number; trapMin: number; trapMax: number;
  stepsMin: number; stepsMax: number;
  skipStep: number;
  reattempt: number;
  firstSuccess: number;
  /** False when no attempt can ever succeed. */
  possible: boolean;
  /** Change of the doubling chance per failed trap. */
  failDoubling: number;
}

/** Expected timing of one catch. */
function huntCycle(env: AnimalEnv, set: HuntSetup): Cycle {
  const { rc, a, ctx } = env;
  const own = new ModifierEngine(rc.data, setupSources(rc, a, set));
  const memo = new Map<string, StatTotal>();
  const s = (name: string): StatTotal => {
    let hit = memo.get(name);
    if (!hit) memo.set(name, (hit = addStats(env.shared(name), own.stat({ type: H, name }, ctx))));
    return hit;
  };
  const flatTrack = s('FlatTrackingInterval'), pctTrack = s('PercentTrackingInterval');
  const flatTrap = s('FlatTrappingInterval'), pctTrap = s('PercentTrappingInterval');
  const modI = (base: number, flat: number, pct: number): number => Math.floor((base + flat) * (1 + pct));
  const trackMin = modI(a.baseMinTrackInterval, s('FlatMinTrackingInterval').total + flatTrack.total, s('PercentMinTrackingInterval').total + pctTrack.total);
  const trackMax = Math.max(trackMin, modI(a.baseMaxTrackInterval, s('FlatMaxTrackingInterval').total + flatTrack.total, s('PercentMaxTrackingInterval').total + pctTrack.total));
  const trapMin = modI(a.baseMinTrapInterval, s('FlatMinTrappingInterval').total + flatTrap.total, s('PercentMinTrappingInterval').total + pctTrap.total);
  const trapMax = Math.max(trapMin, modI(a.baseMaxTrapInterval, s('FlatMaxTrappingInterval').total + flatTrap.total, s('PercentMaxTrappingInterval').total + pctTrap.total));
  const stepsFlat = s('FlatTrackingSteps').total;
  const stepsMin = Math.floor(a.baseMinTrackingSteps + s('FlatMinTrackingSteps').total + stepsFlat);
  const stepsMax = Math.max(stepsMin, Math.floor(a.baseMaxTrackingSteps + s('FlatMaxTrackingSteps').total + stepsFlat));
  const skipStep = clamp(s('SkipTrackingStepChance').total);
  const trackSuccess = clamp(a.baseTrackSuccessChance + s('FlatTrackingSuccessChance').total + a.baseTrackSuccessChance * s('IncreasedTrackingSuccessChance').total);
  const surveyInterval = Math.floor((env.surveyBase + s('FlatSurveyInterval').total) * (1 + s('PercentSurveyInterval').total));
  const reattempt = clamp(s('TrappingReattemptChance').total);

  // Trap success chance after k failed attempts: every failed trap adds the trap's fail bonuses.
  const failBonuses = set.method && set.method !== TRAPLESS ? rc.ix.items.get(set.method)?.capabilities?.huntingTrap?.failBonuses ?? [] : [];
  let failFlat = 0, failInc = 0, failDoubling = 0;
  if (failBonuses.length) {
    const fe = new ModifierEngine(rc.data, [{ id: 'fail', kind: 'hunting', label: 'fail', values: failBonuses, multiplier: 1 }]);
    failFlat = fe.stat({ type: H, name: 'FlatTrappingSuccessChance' }, ctx).total;
    failInc = fe.stat({ type: H, name: 'IncreasedTrappingSuccessChance' }, ctx).total;
    failDoubling = fe.stat({ type: H, name: 'DoublingChance' }, ctx).total;
  }
  const flat0 = s('FlatTrappingSuccessChance').total;
  const inc0 = s('IncreasedTrappingSuccessChance').total;
  const successAt = (k: number): number => clamp(a.baseTrapSuccessChance + (flat0 + k * failFlat) + a.baseTrapSuccessChance * (inc0 + k * failInc));

  // Survey: P(2nd try) = 1 - t, P(3rd try) = (1 - t)^2 (the third is guaranteed).
  const surveyTries = 1 + (1 - trackSuccess) + (1 - trackSuccess) ** 2;
  let firstTrackFires = 0;
  for (let n = stepsMin; n <= stepsMax; n++) firstTrackFires += expectedStepTicks(env.discovered ? n : stepsMax * 4, skipStep) / (stepsMax - stepsMin + 1);
  const retrackFires = expectedStepTicks(Math.max(0, stepsMin), skipStep);
  let reach = 1, attempts = 0, fails = 0;
  for (let k = 0; k < 400 && reach > 1e-13; k++) {
    const u = successAt(k);
    attempts += reach;
    fails += reach * (1 - u);
    reach *= 1 - u;
  }
  const trackFires = firstTrackFires + fails * (1 - reattempt) * retrackFires;
  const timeMs = surveyTries * quantizeMs(surveyInterval) + trackFires * meanInterval(trackMin, trackMax) + attempts * meanInterval(trapMin, trapMax);
  return {
    s, timeMs, trackFires, attempts, fails, surveyTries, surveyInterval, trackSuccess, trackMin, trackMax, trapMin, trapMax, stepsMin, stepsMax,
    skipStep, reattempt, firstSuccess: successAt(0), possible: successAt(0) > 0 || failFlat > 0 || failInc > 0, failDoubling,
  };
}

const methodLabel = (rc: RateContext, method: string | null): string =>
  method === TRAPLESS ? 'Trapless' : method ? itemName(rc.ix, method) : 'No trap selected';

function animalRate(env: AnimalEnv, set: HuntSetup): ActionRate {
  const { rc, a, ctx } = env;
  const { engine: eng, ix } = rc;
  const c = huntCycle(env, set);
  const { s } = c;
  const trap = set.method && set.method !== TRAPLESS ? set.method : null;
  const loc = rc.data.recipes.hunting.locations.find((l) => l.id === a.location) as { requirements?: unknown[] } | undefined;
  const rareChance = clamp(a.baseRareSpeciesChance + s('FlatRareSpeciesChance').total + a.baseRareSpeciesChance * s('IncreasedRareSpeciesChance').total);
  const preservation = clamp(s('PreservationChance').total);
  // The survey roll happens before any trap fails; the catch rolls after `fails` failed traps on average.
  const doubling = clamp(s('DoublingChance').total);
  const catchDoubling = clamp(s('DoublingChance').total + c.fails * c.failDoubling);
  const flatQty = s('FlatProductQuantity').total, pctQty = s('PercentProductQuantity').total;

  // ---- inputs: the trap. Bait does not stop the hunt when it runs out, so it is a consumable, not an input.
  const inputs: ItemAmount[] = trap ? [{ item: trap, quantity: c.attempts * (1 - preservation) }] : [];
  const uses: ConsumableUse[] = [];
  if (set.bait && a.preferredBait) {
    uses.push({
      item: a.preferredBait, perAction: c.attempts, fires: c.attempts, preservation: 0, stock: rc.player.bank.totals[a.preferredBait] ?? 0,
      detail: `${c.attempts.toFixed(2)} per catch`,
    });
  }

  // ---- outputs
  const out = new Map<string, number>();
  const add = (item: string, q: number): void => { if (q > 0) out.set(item, (out.get(item) ?? 0) + q); };
  const baseQty = (q: number): number => Math.max(1, Math.trunc((q + flatQty) * (1 + pctQty)));
  const rare = (a.rareSpecies?.length ?? 0) > 0 ? rareChance : 0;
  for (const p of a.products ?? []) {
    const q0 = baseQty(p.quantity);
    // Catch: quantity x size, x2 doubling, x2 rare species, rounded down, at least 1.
    const e = (m: number): number => catchDoubling * catchQuantity(set.level, q0, 2 * m) + (1 - catchDoubling) * catchQuantity(set.level, q0, m);
    add(p.item, p.chance * (rare > 0 ? (1 - rare) * e(1) + rare * e(2) : e(1)));
  }
  // Rare species extra products (weighted species pick).
  const totalW = (a.rareSpecies ?? []).reduce((x, r) => x + r.weight, 0);
  if (rare > 0 && totalW > 0) {
    for (const r of a.rareSpecies ?? []) {
      for (const p of env.species.get(r.species)?.extraProducts ?? []) {
        add(p.item, rare * (r.weight / totalW) * p.chance * Math.floor(p.quantity) * (1 + catchDoubling));
      }
    }
  }
  // Surveying products: rolled on each survey try until one is granted (flag reset when an animal is trapped).
  const sp = a.surveyingProducts ?? [];
  if (sp.length) {
    const t = c.trackSuccess;
    const qNone = sp.reduce((x, p) => x * (1 - p.chance), 1);
    const triesWeight = [1, 1 - t, (1 - t) ** 2].reduce((x, p, i) => x + p * qNone ** i, 0);
    for (const p of sp) add(p.item, p.chance * triesWeight * baseQty(p.quantity) * (1 + doubling));
  }

  // ---- XP: XpToAdd * statPercentage, E[pct] = 0.9 + journal level / 100.
  const ectx = eng.ctx('Experience', { skill: HUNTING });
  const xpFlat = eng.stat({ type: XP, name: 'FlatXPGained' }, ectx, ctx);
  const xpPct = eng.stat({ type: XP, name: 'PercentXPGained' }, ectx, ctx);
  const size = 0.9 + set.level / 100;
  const xp = ((a.baseExperience ?? 0) + xpFlat.total) * (1 + xpPct.total) * size;

  const req = requirementsStatus(rc, [...(a.requirements ?? []), ...(loc?.requirements ?? [])]);
  const row = finishRow(rc, {
    skill: HUNTING,
    actionId: a.id,
    name: a.name,
    icon: a.icon,
    category: a.location,
    levelRequired: req.levelRequired,
    unlocked: req.unlocked,
    lockedReason: req.reason,
    timePerActionMs: c.timeMs,
    xpPerAction: xp,
    inputsPerAction: inputs,
    outputsPerAction: [...out].map(([item, quantity]) => ({ item, quantity })),
    breakdown: [],
  }, [{ type: 'MelvorBase:GainExperience', perAction: 1 }], { uses });

  const lines: BreakdownLine[] = [
    { label: `Surveying (success ${fmtPct(c.trackSuccess)}, ${fmtMs(quantizeMs(c.surveyInterval))} each)`, value: `${c.surveyTries.toFixed(2)} tries`, stat: s('FlatSurveyInterval') },
    { label: `Tracking interval ${fmtMs(c.trackMin)}-${fmtMs(c.trackMax)}`, value: `${c.trackFires.toFixed(2)} steps`, stat: s('PercentTrackingInterval') },
    { label: `Required steps ${c.stepsMin}-${c.stepsMax}${env.discovered ? '' : ' (x4: undiscovered)'}`, value: `skip ${fmtPct(c.skipStep)}`, stat: s('SkipTrackingStepChance') },
    { label: `Trapping interval ${fmtMs(c.trapMin)}-${fmtMs(c.trapMax)}`, value: `${c.attempts.toFixed(2)} attempts`, stat: s('PercentTrappingInterval') },
    { label: 'Trap success chance (first attempt)', value: fmtPct(c.firstSuccess), stat: s('FlatTrappingSuccessChance') },
    { label: `Retries after a failed trap: re-track ${fmtPct(1 - c.reattempt)}`, value: `${c.fails.toFixed(2)} failures` },
    ...(trap ? [{ label: `${itemName(ix, trap)} preserved`, value: fmtPct(preservation), stat: s('PreservationChance') }] : []),
    { label: `Journal level ${set.level}: catch size`, value: `x${size.toFixed(2)} avg` },
    { label: 'Doubling chance', value: fmtPct(catchDoubling), stat: s('DoublingChance') },
    { label: 'XP per trapped animal', value: xp.toFixed(1), stat: xpPct },
  ];
  row.breakdown = [...lines, ...row.breakdown];
  row.method = { id: set.method ?? '', label: methodLabel(rc, set.method) };
  row.journal = { level: set.level, maxLevel: JOURNAL_MAX_LEVEL };
  const notes: string[] = [];
  if (!c.possible) notes.push('Trapping success chance is 0: this animal cannot be trapped with the current setup.');
  if (sp.length > 0) notes.push('Survey findings: at most one per caught animal.');
  if (notes.length) row.notes = notes;
  return row;
}

const animalOf = (rc: RateContext, id: string): HuntingAnimal | undefined => rc.data.recipes.hunting.animals.find((x) => x.id === id);

/** Rate of one animal in any setup; what is left out is the player's current journal level / no bait. */
export function huntingVariant(rc: RateContext, animal: string, set: { method: string | null; bait?: boolean; level?: number }): ActionRate | null {
  const a = animalOf(rc, animal);
  if (!a) return null;
  const env = animalEnv(rc, a);
  return animalRate(env, { method: set.method, bait: set.bait ?? false, level: set.level ?? env.level });
}

/** Rate of one animal exactly as selected in the save (for the running action). */
export function savedHuntingRate(rc: RateContext, animal: string): ActionRate | null {
  const a = animalOf(rc, animal);
  const st = ((rc.player.skillExtras[HUNTING] ?? {}) as HuntingExtras).action?.animals?.[animal];
  if (!a || !st) return null;
  const bait = st.useBait && !!a.preferredBait && (rc.player.bank.totals[a.preferredBait] ?? 0) > 0;
  return huntingVariant(rc, animal, { method: st.traplessEnabled ? TRAPLESS : st.selectedTrap, bait });
}

/** Bait item of an animal, if it takes any. */
export const baitOf = (rc: RateContext, animal: string): string | undefined => animalOf(rc, animal)?.preferredBait;

/**
 * Expected time and catches from the current journal progress to the top level with one method. Every tracking step and every
 * catch give journal XP; the hunt gets faster with each level on the way.
 */
export function journalPlan(rc: RateContext, animal: string, method: string | null): { hours: number; catches: number } | null {
  const a = animalOf(rc, animal);
  if (!a) return null;
  const env = animalEnv(rc, a);
  const j = a as unknown as { baseJournalTrackingExperience?: number; baseJournalTrappingExperience?: number };
  let xp = ((rc.player.skillExtras[HUNTING] ?? {}) as HuntingExtras).journal?.entries?.[animal]?.xp ?? 0;
  let ms = 0, catches = 0;
  for (let level = env.level; level < JOURNAL_MAX_LEVEL; level++) {
    const c = huntCycle(env, { method, bait: false, level });
    const perCatch = c.trackFires * (j.baseJournalTrackingExperience ?? 0) + (j.baseJournalTrappingExperience ?? 0);
    if (!(perCatch > 0) || !c.possible) return null;
    const next = huntingJournalXp(level + 1);
    const n = Math.max(0, next - xp) / perCatch;
    catches += n;
    ms += n * c.timeMs;
    xp = Math.max(xp, next);
  }
  return { hours: ms / HOUR_MS, catches };
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng } = rc;
  const traps = trapsByType(rc);
  const accessOf = new Map<string, MethodAccess | null>();
  const access = (trap: string): MethodAccess | null => {
    if (!accessOf.has(trap)) accessOf.set(trap, trapAccess(rc, trap));
    return accessOf.get(trap)!;
  };
  const rows: ActionRate[] = [];
  for (const a of rc.data.recipes.hunting.animals as HuntingAnimal[]) {
    const env = animalEnv(rc, a);
    const candidates: { id: string; acc: MethodAccess }[] = [];
    for (const t of traps.get(a.trapType) ?? []) {
      const acc = access(t);
      if (acc) candidates.push({ id: t, acc });
    }
    candidates.sort((x, y) => x.acc.order - y.acc.order);
    if (a.enableTrapless) {
      const met = requirementsStatus(rc, a.traplessRequirements).unlocked;
      candidates.push({ id: TRAPLESS, acc: { available: met, owned: met, requirement: labelsOf(rc, a.traplessRequirements) || undefined, order: Infinity } });
    }
    const methods: ActionMethod[] = candidates.map(({ id, acc }) => ({
      id, label: methodLabel(rc, id), ...(id === TRAPLESS ? {} : { item: id }),
      available: acc.available, owned: acc.owned, requirement: acc.requirement,
      rate: animalRate(env, { method: id, bait: false, level: env.level }),
    }));
    const best = bestMethod(methods, 'xp');
    if (best) { rows.push({ ...best.rate, methods }); continue; }
    // No trap to use yet: show the first one and what it needs.
    const first = methods[0];
    if (!first) { rows.push(animalRate(env, { method: null, bait: false, level: env.level })); continue; }
    rows.push({
      ...first.rate, methods, unlocked: false,
      lockedReason: first.rate.lockedReason ?? `${first.label}: requires ${first.requirement ?? 'an owned trap'}`,
    });
  }

  const neutral = eng.ctx('HuntingAction', { skill });
  const xpCtx = eng.ctx('Experience', { skill });
  const sn = (n: string): StatTotal => eng.stat({ type: H, name: n }, neutral);
  const skillBonuses: Record<string, StatTotal> = {
    'Tracking interval %': sn('PercentTrackingInterval'),
    'Trapping interval %': sn('PercentTrappingInterval'),
    'Flat tracking interval (ms)': sn('FlatTrackingInterval'),
    'Flat trapping interval (ms)': sn('FlatTrappingInterval'),
    'Doubling chance': sn('DoublingChance'),
    'Trap preservation chance': sn('PreservationChance'),
    'Skip tracking step chance': sn('SkipTrackingStepChance'),
    'Trapping success (flat)': sn('FlatTrappingSuccessChance'),
    'Tracking success (flat)': sn('FlatTrackingSuccessChance'),
    'XP %': eng.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, neutral),
  };
  return { skill, rows, skillBonuses };
}
