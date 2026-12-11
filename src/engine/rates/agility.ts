/**
 * Agility rate engine. Mirrors the game's agility rules (course paths, obstacles, agility stats).
 *
 * One row per course path. A run attempts every obstacle in order, each attempt taking that obstacle's interval:
 *   success   -> next obstacle (SkipObstacleChance of the next one skips it for free; shortcut obstacles are free successes)
 *   failure   -> damage, then RepeatFailedObstacleChance retries the same obstacle, otherwise the whole path restarts
 *                (and pays the entry cost again).
 * Success chance: trap obstacles use TrapSuccessChance (0.8 + flat, cap 0.95); obstacles without technique 60%;
 *   otherwise 0.95^(max(0, difficulty - techniqueLevel + 1) / 2).
 * The path's XP / completion rewards / pending obstacle reward are granted once per completed run.
 * Expected time/costs per completed run come from a linear recursion over obstacles (V(i) = a_i + b_i * R, R = V(1)).
 */
import type { AgilityCourse, AgilityObstacle, AgilityPath } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, CurrencyAmount, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { agilityTechniqueLevel, type QueryContext } from '../modifiers.ts';
import {
  finishRow, fmtMs, fmtPct, GOLD, itemName, quantizeMs, requirementsStatus, type RateContext,
} from './common.ts';

const A = 'MelvorBase:Agility';
const XP = 'MelvorBase:Experience';
const BASE_TRAP_SUCCESS = 0.8;
const TRAP_SUCCESS_CAP = 0.95;
const TICK_MS = 1000 / 60;

const clamp = (x: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, x));

interface ObstacleCalc {
  obstacle: AgilityObstacle;
  shortcut: boolean;
  intervalMs: number;
  success: number;
  skip: number;
  repeat: number;
  difficulty: number;
  techniqueLevel: number | null;
  stats: { interval: StatTotal; skip: StatTotal; repeat: StatTotal; difficulty: StatTotal };
}

/**
 * Solves the restart recursion. `q[i]` is added on every attempt of obstacle i, `z` on every restart.
 * Returns the expected additive total per completed run.
 */
function solveRun(o: ObstacleCalc[], q: (i: number) => number, z: number): number {
  const n = o.length;
  const a = new Array<number>(n + 2).fill(0);
  const b = new Array<number>(n + 2).fill(0);
  // V(i) = a[i] + b[i] * R  (V(n+1) = 0)
  for (let i = n; i >= 1; i--) {
    const c = o[i - 1]!;
    const s = c.success;
    const r = c.repeat;
    // continuation after a normal completion of obstacle i
    let ca = 0, cb = 0;
    if (i < n) {
      const k = o[i]!.skip; // skip chance of obstacle i+1
      const next2a = i + 2 <= n ? a[i + 2]! : 0;
      const next2b = i + 2 <= n ? b[i + 2]! : 0;
      ca = (1 - k) * a[i + 1]! + k * next2a;
      cb = (1 - k) * b[i + 1]! + k * next2b;
    }
    const denom = Math.max(1e-6, 1 - (1 - s) * r);
    const fail = (1 - s) * (1 - r);
    a[i] = (q(i - 1) + s * ca + fail * z) / denom;
    b[i] = (s * cb + fail) / denom;
  }
  const d = Math.max(1e-9, 1 - b[1]!);
  return a[1]! / d;
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { engine: eng, ix, data } = rc;
  const ag = data.recipes.agility;
  const obstacles = new Map(ag.obstacles.map((o) => [o.id, o]));
  const paths = new Map(ag.paths.map((p) => [p.id, p]));
  const locations = new Map(ag.locations.map((l) => [l.id, l]));
  const techCaps = new Map((ag.techniques as unknown as { id: string; levelCap?: number; name?: string }[]).map((t) => [t.id, t]));
  const ex = (rc.player.skillExtras[skill] ?? {}) as {
    techniques?: Record<string, number>;
    action?: { courses?: Record<string, { paths?: Record<string, { obstacles?: Record<string, { shortcutCreated: boolean }> }> }> };
  };
  const techLevel = (id: string): number => agilityTechniqueLevel(ex.techniques?.[id] ?? 0, techCaps.get(id)?.levelCap ?? 99);
  const stat = (name: string, ctx: QueryContext): StatTotal => eng.stat({ type: A, name }, ctx);

  const rows: ActionRate[] = [];
  for (const course of ag.courses as AgilityCourse[]) {
    for (const pid of course.paths) {
      const path = paths.get(pid) as AgilityPath | undefined;
      if (!path) continue;
      const pctx = eng.ctx('AgilityAction', { skill, course: course.id, path: pid });
      const ps = (n: string): StatTotal => stat(n, pctx);

      // ---- obstacles
      const calcs: ObstacleCalc[] = path.obstacles.map((oid) => {
        const ob = obstacles.get(oid) as AgilityObstacle;
        const octx = eng.ctx('AgilityAction', { skill, course: course.id, path: pid, obstacle: oid });
        const os = (n: string): StatTotal => stat(n, octx);
        const flatI = os('FlatInterval'), pctI = os('PercentInterval');
        const interval = Math.floor((ob.baseInterval + flatI.total) * (1 + pctI.total));
        const diffStat = os('FlatObstacleDifficulty');
        const difficulty = Math.max(ob.difficulty + diffStat.total, 0);
        const shortcut = ex.action?.courses?.[course.id]?.paths?.[pid]?.obstacles?.[oid]?.shortcutCreated ?? false;
        let success: number;
        let tl: number | null = null;
        if (shortcut) success = 1;
        else if (ob.isTrap) success = clamp(BASE_TRAP_SUCCESS + os('FlatTrapSuccessChance').total, 0, TRAP_SUCCESS_CAP);
        else if (!ob.technique) success = 0.6;
        else {
          tl = techLevel(ob.technique);
          const gap = Math.max(0, difficulty - tl + 1);
          success = clamp(gap > 0 ? 0.95 ** (gap / 2) : 1);
        }
        const skipStat = os('SkipObstacleChance'), repStat = os('RepeatFailedObstacleChance');
        return {
          obstacle: ob,
          shortcut,
          intervalMs: shortcut ? 0 : quantizeMs(interval),
          success,
          skip: clamp(skipStat.total),
          repeat: clamp(repStat.total),
          difficulty,
          techniqueLevel: tl,
          stats: { interval: { total: pctI.total, sources: [...flatI.sources, ...pctI.sources] }, skip: skipStat, repeat: repStat, difficulty: diffStat },
        };
      });
      const n = calcs.length;

      const timeMs = solveRun(calcs, (i) => calcs[i]!.intervalMs, 0);
      const restarts = solveRun(calcs, () => 0, 1);
      const starts = 1 + restarts;
      const pathSuccess = calcs.reduce((x, c) => x * c.success, 1);

      // ---- rewards
      const doubling = ps('DoublingChance');
      const pctReward = ps('PercentRewardQuantity');
      const out = new Map<string, number>();
      const add = (item: string, q: number): void => { if (q > 0) out.set(item, (out.get(item) ?? 0) + q); };
      let gold = 0;
      const rewards = (course.completionRewards ?? {}) as { items?: { item: string; quantity: number }[]; currencies?: { currency: string; quantity: number }[] };
      for (const it of rewards.items ?? []) add(it.item, Math.max(1, Math.trunc(it.quantity * (1 + pctReward.total))));
      const otherCurrencies: string[] = [];
      const otherCurrencyAmounts: CurrencyAmount[] = [];
      for (const cu of rewards.currencies ?? []) {
        const qty = Math.max(1, Math.trunc(cu.quantity * (1 + pctReward.total)));
        if (cu.currency === GOLD) gold += qty; else { otherCurrencies.push(cu.currency); otherCurrencyAmounts.push({ currency: cu.currency, amount: qty }); }
      }

      // Pending obstacle reward: rolled at completion on a uniformly chosen obstacle; the game keeps the LAST reward whose
      // cumulative chance (sorted ascending) covers the roll, i.e. the most likely reward with chance min(1, sum).
      // It is paid at the next run if its obstacle is completed before any failure (unless KeepObstacleRewardOnFail).
      let pendingExpected = 0;
      let pendingItem: string | undefined;
      const randomProducts = path.randomObstacleProducts ?? [];
      if (randomProducts.length) {
        let prefix = 1;
        for (let j = 0; j < n; j++) {
          const c = calcs[j]!;
          const octx = eng.ctx('AgilityAction', { skill, course: course.id, path: pid, obstacle: c.obstacle.id });
          const os = (nm: string): StatTotal => stat(nm, octx);
          const incC = os('IncreasedObstacleRewardChance').total, flatC = os('FlatObstacleRewardChance').total;
          const pctQ = os('PercentObstacleRewardQuantity').total, flatQ = os('FlatObstacleRewardQuantity').total;
          const mods = randomProducts.map((p) => ({
            item: p.item,
            chance: clamp((p.chance + flatC) * (1 + incC)),
            quantity: Math.max(1, Math.trunc((p.quantity + flatQ) * (1 + pctQ))),
          }));
          const sorted = [...mods].sort((x, y) => x.chance - y.chance);
          const total = sorted.reduce((x, m) => x + m.chance, 0);
          const last = sorted[sorted.length - 1]!;
          const pAny = Math.min(1, total);
          const keep = os('KeepObstacleRewardOnFail').total > 0;
          // reaching and completing obstacle j (skipped obstacles cannot fail)
          const sEff = j === 0 ? c.success : c.skip + (1 - c.skip) * c.success;
          prefix *= sEff;
          const pickup = keep ? 1 : prefix;
          const q = pAny * last.quantity * pickup * (1 + doubling.total) / n;
          pendingExpected += q;
          pendingItem = last.item;
          add(last.item, q);
        }
      }

      // Timed completion rewards (clean-run time, expected skips; failed attempts reset the tick counter).
      const cleanMs = calcs.reduce((x, c, j) => x + c.intervalMs * (j === 0 ? 1 : 1 - c.skip), 0);
      const timed = [...((course.timedCompletionRewards as { timeInMS: number; chance: number; items?: { item: string; quantity: number }[] }[] | undefined) ?? [])]
        .sort((x, y) => x.timeInMS - y.timeInMS);
      let timedNote: string | undefined;
      if (timed.length) {
        const hit = timed.find((tr) => cleanMs <= tr.timeInMS + TICK_MS / 2);
        if (hit) {
          for (const it of hit.items ?? []) add(it.item, hit.chance * it.quantity);
          timedNote = `Timed reward tier <= ${fmtMs(hit.timeInMS)}: ${fmtPct(hit.chance)}`;
        } else timedNote = `Clean run ${fmtMs(cleanMs)} is slower than the best time target (${fmtMs(timed[timed.length - 1]!.timeInMS)}) - no timed reward`;
      }

      // ---- inputs (entry cost per start)
      const entry = (course.entryCost ?? {}) as { items?: { item: string; quantity: number }[]; currencies?: { currency: string; quantity: number }[] };
      const pres = clamp(ps('EntryCostPreservationChance').total);
      const inputs: ItemAmount[] = (entry.items ?? []).map((it) => ({ item: it.item, quantity: it.quantity * starts * (1 - pres) }));
      const currencyCost: Record<string, number> = {};
      for (const cu of entry.currencies ?? []) currencyCost[cu.currency] = (currencyCost[cu.currency] ?? 0) + cu.quantity * starts * (1 - pres);

      // ---- XP
      const ectx = eng.ctx('Experience', { skill });
      const xpFlat = eng.stat({ type: XP, name: 'FlatXPGained' }, ectx, pctx);
      const xpPct = eng.stat({ type: XP, name: 'PercentXPGained' }, ectx, pctx);
      const xp = (path.baseExperience + xpFlat.total) * (1 + xpPct.total);

      const reqs = [...(course.requirements ?? []), ...((locations.get(course.location)?.requirements as unknown[] | undefined) ?? [])];
      const st = requirementsStatus(rc, reqs);
      const outputsPerAction: ItemAmount[] = [...out].map(([item, quantity]) => ({ item, quantity }));
      const lines: BreakdownLine[] = [];
      calcs.forEach((c, j) => {
        const tech = c.obstacle.technique ? ` ${itemName(ix, c.obstacle.technique)}${c.techniqueLevel != null ? ` L${c.techniqueLevel}/${c.difficulty}` : ''}` : '';
        const label = `${j + 1}. ${c.obstacle.name}${c.obstacle.isTrap ? ' (trap)' : ''}${c.shortcut ? ' (shortcut)' : ''}${tech}`;
        lines.push({
          label: `${label} - ${fmtMs(c.intervalMs)}`,
          value: `${fmtPct(c.success)} success${c.skip > 0 && j > 0 ? `, skip ${fmtPct(c.skip)}` : ''}${c.repeat > 0 ? `, repeat ${fmtPct(c.repeat)}` : ''}`,
          stat: c.stats.interval,
        });
      });
      lines.push({ label: 'Clean run time (no failures)', value: fmtMs(cleanMs) });
      lines.push({ label: 'Chance to finish without a failure', value: fmtPct(pathSuccess) });
      lines.push({ label: 'Expected restarts per completed run', value: restarts.toFixed(2) });
      lines.push({ label: 'XP per completed run', value: xp.toFixed(2), stat: xpPct });
      if (gold > 0) lines.push({ label: 'Gold per completed run', value: String(gold), stat: pctReward });
      if (pendingItem && pendingExpected > 0) lines.push({ label: `Obstacle reward (${itemName(ix, pendingItem)})`, value: pendingExpected.toFixed(3) + ' per run' });
      if (timedNote) lines.push({ label: 'Timed completion reward', value: timedNote });
      if (course.givesTechniqueXP) lines.push({ label: 'Technique XP per run', value: String(path.baseTechniqueExperience) });
      const attempts = solveRun(calcs, () => 1, 0);
      const currencyPerAction: CurrencyAmount[] = [];
      if (gold > 0) currencyPerAction.push({ currency: GOLD, amount: gold });
      for (const cu of otherCurrencyAmounts) currencyPerAction.push(cu);
      const row = finishRow(rc, {
        skill,
        actionId: pid,
        name: `${course.name}: ${path.name}`,
        icon: course.icon ?? undefined,
        category: course.location,
        levelRequired: st.levelRequired,
        unlocked: st.unlocked,
        lockedReason: st.reason,
        timePerActionMs: timeMs,
        xpPerAction: xp,
        inputsPerAction: inputs,
        outputsPerAction,
        currencyCostPerAction: Object.keys(currencyCost).length ? currencyCost : undefined,
        currencyPerAction,
        breakdown: lines,
      }, [
        // AgilityObstacleAttempted fires on every attempt (success or failure, repeats included).
        { type: 'MelvorBase:AgilityObstacleAttempted', perAction: attempts, props: { course: course.id, path: pid, location: course.location } },
        { type: 'MelvorBase:GainExperience', perAction: 1 },
      ]);
      const notes = ['Fall damage / death risk is not modeled.', 'Technique XP is not part of the skill XP shown.'];
      if (otherCurrencies.length) notes.push(`Also rewards ${otherCurrencies.map((c) => itemName(ix, c)).join(', ')} (listed in currencyPerAction, not valued).`);
      if (course.timedCompletionRewards) notes.push('Timed rewards use the expected failure-free run time (skips averaged).');
      if (randomProducts.length) notes.push('Obstacle rewards follow the game rule: only the most likely reward can drop, and it is lost when any obstacle fails before its obstacle completes.');
      row.notes = notes;
      rows.push(row);
    }
  }

  const neutral = eng.ctx('AgilityAction', { skill });
  const xpCtx = eng.ctx('Experience', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Obstacle interval %': stat('PercentInterval', neutral),
    'Flat interval (ms)': stat('FlatInterval', neutral),
    'Skip obstacle chance': stat('SkipObstacleChance', neutral),
    'Repeat failed obstacle chance': stat('RepeatFailedObstacleChance', neutral),
    'Reward quantity %': stat('PercentRewardQuantity', neutral),
    'Doubling chance': stat('DoublingChance', neutral),
    'Trap success (flat)': stat('FlatTrapSuccessChance', neutral),
    'Avoid damage chance': stat('AvoidDamageChance', neutral),
    'Entry cost preservation': stat('EntryCostPreservationChance', neutral),
    'XP %': eng.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, neutral),
  };
  return { skill, rows, skillBonuses };
}
