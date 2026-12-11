/**
 * Hunting rate engine. Mirrors the game's hunting rules (timer fire handling, track roll / progress / trap attempt /
 * tracking reset, hunting stats).
 *
 * One "action" = one trapped animal. Cycle: survey (interval, success = TrackingSuccessChance, guaranteed on the 3rd try)
 * -> track (RequiredSteps timer fires, each may skip a step) -> trap attempt (TrappingSuccessChance; consumes the trap unless
 * preserved, and one bait). A failed attempt either repeats the trap attempt (TrappingReattemptChance) or needs
 * `min tracking steps` more tracking. Failed traps stack the trap item's fail bonuses until the animal is trapped.
 */
import type { HuntingAnimal } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { huntingJournalLevel, ModifierEngine, type QueryContext, type ModifierSource } from '../modifiers.ts';
import {
  expectedStepTicks, finishRow, fmtMs, fmtPct, itemName, quantizeMs, requirementsStatus, type RateContext,
} from './common.ts';

const H = 'MelvorBase:HuntingAction';
const XP = 'MelvorBase:Experience';

interface AnimalState { selectedTrap: string | null; useBait: boolean; trapFailCount: number; traplessEnabled: boolean }
interface HuntingExtras {
  action?: { animals?: Record<string, AnimalState> };
  journal?: { entries: Record<string, { isDiscovered: boolean; xp: number }> };
}

const clamp = (x: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, x));

/** Mean timer length (ms) of a uniform [min, max] interval, quantized to the game's ticks. */
function meanInterval(min: number, max: number): number {
  return min === max ? quantizeMs(min) : (min + max) / 2;
}

/**
 * E[max(1, floor(f(P)))] style helper: expected stat percentage multiplier of a catch is the mean of two independent uniforms
 * U[0.5 + l, 1.3 + l] (size and weight, l = journal level / 100). Returns a quadrature of g over that distribution.
 */
function overStatPercentage(level: number, g: (pct: number) => number): number {
  const n = 24;
  const lo = 0.5 + level / 100, width = 0.8;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const a = lo + ((i + 0.5) / n) * width;
      const b = lo + ((j + 0.5) / n) * width;
      sum += g((a + b) / 2);
    }
  }
  return sum / (n * n);
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng, ix, data } = rc;
  const ex = (rc.player.skillExtras[skill] ?? {}) as HuntingExtras;
  const locations = new Map(data.recipes.hunting.locations.map((l) => [l.id, l as unknown as { baseSurveyInterval?: number; requirements?: unknown[]; name?: string }]));
  const species = new Map(data.recipes.hunting.species.map((s) => [s.id, s as unknown as { name: string; extraProducts?: { item: string; quantity: number; chance: number }[] }]));

  const rows: ActionRate[] = [];
  for (const a of data.recipes.hunting.animals as HuntingAnimal[]) {
    const ctx = eng.ctx('HuntingAction', { skill, animal: a.id });
    const s = (name: string, c: QueryContext = ctx): StatTotal => eng.stat({ type: H, name }, c);
    const saved = ex.action?.animals?.[a.id];
    const trapless = saved?.traplessEnabled ?? false;
    const trapId = trapless ? null : saved?.selectedTrap ?? null;
    const journal = ex.journal?.entries?.[a.id];
    const jLevel = huntingJournalLevel(journal?.xp ?? 0);
    const discovered = journal?.isDiscovered ?? true;
    const loc = locations.get(a.location);

    // ---- stats
    const flatTrack = s('FlatTrackingInterval'), pctTrack = s('PercentTrackingInterval');
    const flatTrap = s('FlatTrappingInterval'), pctTrap = s('PercentTrappingInterval');
    const modI = (base: number, flat: number, pct: number): number => Math.floor((base + flat) * (1 + pct));
    let trackMin = modI(a.baseMinTrackInterval, s('FlatMinTrackingInterval').total + flatTrack.total, s('PercentMinTrackingInterval').total + pctTrack.total);
    let trackMax = modI(a.baseMaxTrackInterval, s('FlatMaxTrackingInterval').total + flatTrack.total, s('PercentMaxTrackingInterval').total + pctTrack.total);
    if (trackMax < trackMin) trackMax = trackMin;
    if (trackMin > trackMax) trackMin = trackMax;
    let trapMin = modI(a.baseMinTrapInterval, s('FlatMinTrappingInterval').total + flatTrap.total, s('PercentMinTrappingInterval').total + pctTrap.total);
    let trapMax = modI(a.baseMaxTrapInterval, s('FlatMaxTrappingInterval').total + flatTrap.total, s('PercentMaxTrappingInterval').total + pctTrap.total);
    if (trapMax < trapMin) trapMax = trapMin;
    if (trapMin > trapMax) trapMin = trapMax;
    const stepsFlat = s('FlatTrackingSteps').total;
    const stepsMin = Math.floor(a.baseMinTrackingSteps + s('FlatMinTrackingSteps').total + stepsFlat);
    let stepsMax = Math.floor(a.baseMaxTrackingSteps + s('FlatMaxTrackingSteps').total + stepsFlat);
    if (stepsMax < stepsMin) stepsMax = stepsMin;
    const skipStat = s('SkipTrackingStepChance');
    const skipStep = clamp(skipStat.total);
    const trackFlat = s('FlatTrackingSuccessChance').total, trackInc = s('IncreasedTrackingSuccessChance').total;
    const trapFlatStat = s('FlatTrappingSuccessChance'), trapIncStat = s('IncreasedTrappingSuccessChance');
    const trackSuccess = clamp(a.baseTrackSuccessChance + trackFlat + a.baseTrackSuccessChance * trackInc);
    const surveyInterval = Math.floor(((loc?.baseSurveyInterval ?? 0) + s('FlatSurveyInterval').total) * (1 + s('PercentSurveyInterval').total));
    const rareChance = clamp(a.baseRareSpeciesChance + s('FlatRareSpeciesChance').total + a.baseRareSpeciesChance * s('IncreasedRareSpeciesChance').total);
    const reattempt = clamp(s('TrappingReattemptChance').total);
    const preservation = clamp(s('PreservationChance').total);
    const doubling = clamp(s('DoublingChance').total);
    const flatQty = s('FlatProductQuantity').total, pctQty = s('PercentProductQuantity').total;

    // Trap success chance per failed attempt k = 0, 1, 2, ...: the saved trapFailCount contribution is removed, then k fails added.
    const trap = trapId ? ix.items.get(trapId) : undefined;
    const failBonuses = trap?.capabilities?.huntingTrap?.failBonuses ?? [];
    let failFlat = 0, failInc = 0;
    if (failBonuses.length) {
      const src: ModifierSource = { id: 'fail', kind: 'hunting', label: 'fail', values: failBonuses, multiplier: 1 };
      const fe = new ModifierEngine(data, [src]);
      failFlat = fe.stat({ type: H, name: 'FlatTrappingSuccessChance' }, ctx).total;
      failInc = fe.stat({ type: H, name: 'IncreasedTrappingSuccessChance' }, ctx).total;
    }
    const savedFails = saved && trapId && !trapless ? saved.trapFailCount : 0;
    const flat0 = trapFlatStat.total - savedFails * failFlat;
    const inc0 = trapIncStat.total - savedFails * failInc;
    const trapSuccessAt = (k: number): number => clamp(a.baseTrapSuccessChance + (flat0 + k * failFlat) + a.baseTrapSuccessChance * (inc0 + k * failInc));

    // ---- expected cycle
    // Survey: N tries, P(N>=2) = (1-t), P(N>=3) = (1-t)^2 (third is guaranteed).
    const t = trackSuccess;
    const surveyTries = 1 + (1 - t) + (1 - t) ** 2;
    const surveyMs = surveyTries * quantizeMs(surveyInterval);

    const stepsDraws: number[] = [];
    for (let n = stepsMin; n <= stepsMax; n++) stepsDraws.push(discovered ? n : stepsMax * 4);
    const firstTrackFires = stepsDraws.reduce((x, n) => x + expectedStepTicks(n, skipStep), 0) / stepsDraws.length;
    const retrackFires = expectedStepTicks(Math.max(0, stepsMin), skipStep);
    const trackMs = meanInterval(trackMin, trackMax);
    const trapMs = meanInterval(trapMin, trapMax);

    // Attempts: a_k = P(attempt k is reached).
    let reach = 1, attempts = 0, fails = 0;
    let capped = false;
    for (let k = 0; k < 400 && reach > 1e-13; k++) {
      const u = trapSuccessAt(k);
      attempts += reach;
      fails += reach * (1 - u);
      reach *= 1 - u;
      if (k === 399) capped = true;
    }
    const noTrap = trapSuccessAt(0) <= 0 && failFlat <= 0 && failInc <= 0;
    const trackFiresTotal = firstTrackFires + fails * (1 - reattempt) * retrackFires;
    const timePerActionMs = surveyMs + trackFiresTotal * trackMs + attempts * trapMs;

    // ---- inputs (trap + bait)
    const inputs: ItemAmount[] = [];
    if (trapId) inputs.push({ item: trapId, quantity: attempts * (1 - preservation) });
    const baitOn = !!(saved?.useBait && a.preferredBait && (rc.player.bank.totals[a.preferredBait] ?? 0) > 0);
    if (baitOn) inputs.push({ item: a.preferredBait!, quantity: attempts });

    // ---- outputs
    const out = new Map<string, number>();
    const add = (item: string, q: number): void => { if (q > 0) out.set(item, (out.get(item) ?? 0) + q); };
    const baseQty = (q: number): number => Math.max(1, Math.trunc((q + flatQty) * (1 + pctQty)));
    for (const p of a.products ?? []) {
      const q0 = baseQty(p.quantity);
      // OnAnimalTrapped: max(1, q * statPct), x2 doubling, x2 rare species, floor, at least 1.
      const e = (rare: boolean): number => overStatPercentage(jLevel, (pct) => {
        const v = Math.max(1, q0 * pct);
        return doubling * Math.max(1, Math.floor(v * 2 * (rare ? 2 : 1))) + (1 - doubling) * Math.max(1, Math.floor(v * (rare ? 2 : 1)));
      });
      const hasRare = (a.rareSpecies?.length ?? 0) > 0;
      const perCatch = hasRare ? (1 - rareChance) * e(false) + rareChance * e(true) : e(false);
      add(p.item, p.chance * perCatch);
    }
    // Rare species extra products (weighted species pick).
    const totalW = (a.rareSpecies ?? []).reduce((x, r) => x + r.weight, 0);
    if (rareChance > 0 && totalW > 0) {
      for (const r of a.rareSpecies ?? []) {
        for (const p of species.get(r.species)?.extraProducts ?? []) {
          add(p.item, rareChance * (r.weight / totalW) * p.chance * Math.floor(p.quantity) * (1 + doubling));
        }
      }
    }
    // Surveying products: rolled on each survey try until one is granted (flag reset when an animal is trapped).
    const sp = a.surveyingProducts ?? [];
    if (sp.length) {
      const qNone = sp.reduce((x, p) => x * (1 - p.chance), 1);
      const pN = [1, 1 - t, (1 - t) ** 2];
      const triesWeight = pN.reduce((x, p, i) => x + p * qNone ** i, 0);
      for (const p of sp) add(p.item, p.chance * triesWeight * baseQty(p.quantity) * (1 + doubling));
    }
    const outputsPerAction: ItemAmount[] = [...out].map(([item, quantity]) => ({ item, quantity }));

    // ---- XP: XpToAdd * statPercentage, E[pct] = 0.9 + journal level / 100.
    const ectx = eng.ctx('Experience', { skill });
    const xpFlat = eng.stat({ type: XP, name: 'FlatXPGained' }, ectx, ctx);
    const xpPct = eng.stat({ type: XP, name: 'PercentXPGained' }, ectx, ctx);
    const xpToAdd = ((a.baseExperience ?? 0) + xpFlat.total) * (1 + xpPct.total);
    const xp = xpToAdd * (0.9 + jLevel / 100);

    const req = requirementsStatus(rc, [...(a.requirements ?? []), ...(loc?.requirements ?? [])]);
    const row = finishRow(rc, {
      skill,
      actionId: a.id,
      name: a.name,
      icon: a.icon,
      category: a.location,
      levelRequired: req.levelRequired,
      unlocked: req.unlocked,
      lockedReason: req.reason,
      timePerActionMs,
      xpPerAction: xp,
      inputsPerAction: inputs,
      outputsPerAction,
      breakdown: [],
    }, [{ type: 'MelvorBase:GainExperience', perAction: 1 }]);

    const lines: BreakdownLine[] = [
      { label: `Surveying (success ${fmtPct(t)}, ${fmtMs(quantizeMs(surveyInterval))} each)`, value: `${surveyTries.toFixed(2)} tries`, stat: s('FlatSurveyInterval') },
      { label: `Tracking interval ${fmtMs(trackMin)}-${fmtMs(trackMax)}`, value: `${trackFiresTotal.toFixed(2)} steps`, stat: pctTrack },
      { label: `Required steps ${stepsMin}-${stepsMax}${discovered ? '' : ' (x4: undiscovered)'}`, value: `skip ${fmtPct(skipStep)}`, stat: skipStat },
      { label: `Trapping interval ${fmtMs(trapMin)}-${fmtMs(trapMax)}`, value: `${attempts.toFixed(2)} attempts`, stat: pctTrap },
      { label: 'Trap success chance (first attempt)', value: fmtPct(trapSuccessAt(0)), stat: trapFlatStat },
      { label: `Retries after a failed trap: re-track ${fmtPct(1 - reattempt)}`, value: `${fails.toFixed(2)} failures` },
      { label: `Trap ${trapId ? itemName(ix, trapId) : trapless ? 'none (trapless)' : 'not selected'}`, value: `preserve ${fmtPct(preservation)}`, stat: s('PreservationChance') },
      { label: `Journal level ${jLevel}: catch size bonus`, value: `x${(0.9 + jLevel / 100).toFixed(2)} avg` },
      { label: 'Doubling chance', value: fmtPct(doubling), stat: s('DoublingChance') },
      { label: 'XP per trapped animal', value: xp.toFixed(1), stat: xpPct },
    ];
    row.breakdown = [...lines, ...row.breakdown];
    const notes = ['Journal XP and bait-less rare collectables are not valued; catch quantity assumes the average size roll.'];
    if (!trapless && !trapId) notes.push('No trap selected for this animal in the save: computed without trap bonuses and cost.');
    if (noTrap) notes.push('Trapping success chance is 0: this animal cannot be trapped with the current setup.');
    if (capped) notes.push('Attempt count truncated at 400.');
    if ((a.surveyingProducts?.length ?? 0) > 0) notes.push('Surveying products: first grant per animal only.');
    row.notes = notes;
    rows.push(row);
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
