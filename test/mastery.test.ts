import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { amountsGp } from '../src/engine/rates/common.ts';
import { actionsForDrops, computeMastery, formatGuildBonus, simulatePlan, type SimTask } from '../src/engine/mastery.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const SKILLS = ['MelvorBase:Smithing', 'MelvorBase:Woodcutting', 'MelvorBase:Runecrafting'];

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ready = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

describe.skipIf(!ready)('mastery tab', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);

      for (const skill of SKILLS) {
        it(`${skill}: points match the guild status, tasks consistent`, () => {
          const t0 = performance.now();
          const v = computeMastery(rc, skill)!;
          const ms = performance.now() - t0;
          expect(ms).toBeLessThan(500); // generous; typical is 5-30 ms
          const g = rc.guild[skill]!;
          expect(v.header.points).toBe(g.points);
          expect(v.header.totalPoints).toBe(g.totalPoints);
          const chainPts = v.chains.reduce((s, c) => s + c.pointsEarned, 0);
          expect(chainPts).toBe(g.points);
          expect(v.chains.reduce((s, c) => s + c.pointsTotal, 0)).toBe(g.totalPoints);
          // every task is in exactly one chain
          const ids = v.chains.flatMap((c) => c.tiers.map((t) => t.id));
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids.length).toBe(data!.skills.find((s) => s.id === skill)!.masteryTaskIds.length);
          if (v.header.nextRank) {
            expect(v.header.nextRank.pointsRequired).toBeGreaterThan(g.points);
            expect(v.header.nextRank.missing).toBe(v.header.nextRank.pointsRequired - g.points);
            expect(v.header.nextRank.bonuses.length).toBeGreaterThan(0);
            expect(v.header.nextRank.bonuses.some((b) => b.lines.some((l) => l.length > 0 && !l.includes('{')))).toBe(true);
          }
        });

        it(`${skill}: craft combos finish several tasks together faster than one by one`, () => {
          for (const bankOnly of [false, true]) {
            const v = computeMastery(rc, skill, { bankOnly })!;
            for (const c of v.combos) {
              expect(c.best.count).toBeGreaterThanOrEqual(2);
              expect(c.best.count).toBeLessThanOrEqual(c.tasks.length);
              expect(c.best.hours).toBeLessThan(c.separateHours);
              expect(c.saved).toBeGreaterThan(0.01);
              expect(c.best.points).toBe(c.tasks.slice(0, c.best.count).reduce((s, t) => s + t.points, 0));
              expect(c.best.hours).toBeCloseTo(c.tasks[c.best.count - 1]!.hours, 9);
              for (let i = 1; i < c.tasks.length; i++) expect(c.tasks[i]!.hours).toBeGreaterThanOrEqual(c.tasks[i - 1]!.hours);
              // only open, unblocked tasks; every combo task is advanced by that row
              const adv = new Set((v.rowTasks[c.rowId] ?? []).map((a) => a.taskId));
              for (const t of c.tasks) expect(adv.has(t.taskId)).toBe(true);
            }
            for (let i = 1; i < v.combos.length; i++) expect(v.combos[i]!.best.pointsPerHour).toBeLessThanOrEqual(v.combos[i - 1]!.best.pointsPerHour);
          }
        });

        it(`${skill}: every open goal task with an unlocked matching row has a finite ETA`, () => {
          const v = computeMastery(rc, skill)!;
          const rows = computeSkillRates(rc, skill).rows;
          expect(rows.length).toBeGreaterThan(0);
          const withEstimate = v.openTasks.filter((t) => t.estimate);
          expect(withEstimate.length).toBeGreaterThan(0);
          for (const t of withEstimate) {
            const e = t.estimate!;
            expect(Number.isFinite(e.hoursToFinish)).toBe(true);
            expect(e.hoursToFinish).toBeGreaterThan(0);
            expect(e.progressPerHour).toBeGreaterThan(0);
            expect(e.pointsPerHour).toBeGreaterThan(0);
            expect(rows.some((r) => r.actionId === e.rowId)).toBe(true);
            // the estimate is the best of the unlocked rows advancing the task
            const advancing = Object.entries(v.rowTasks).filter(([, ts]) => ts.some((x) => x.taskId === t.id));
            expect(advancing.length).toBeGreaterThan(0);
            const bestUnlocked = Math.max(...advancing.filter(([id]) => rows.find((r) => r.actionId === id)!.unlocked)
              .map(([id, ts]) => ts.find((x) => x.taskId === t.id)!.perAction * rows.find((r) => r.actionId === id)!.actionsPerHour), 0);
            if (bestUnlocked > 0) expect(e.progressPerHour).toBeCloseTo(bestUnlocked, 6);
          }
          // Tasks without any estimate are in the "other" list.
          for (const t of v.openTasks.filter((x) => !x.estimate)) expect(v.other.some((o) => o.id === t.id)).toBe(true);
          // Open non-craft tasks are listed separately, with requirement text.
          for (const o of v.other) { expect(o.requirement.length).toBeGreaterThan(0); expect(o.status).not.toBe('done'); }
        });

        it(`${skill}: cheapest path reaches the missing points`, () => {
          const v = computeMastery(rc, skill)!;
          const path = v.header.path;
          if (!v.header.nextRank) { expect(path).toBeNull(); return; }
          expect(path).not.toBeNull();
          if (path!.reachable) {
            expect(path!.points).toBeGreaterThanOrEqual(path!.missing);
            expect(path!.totalHours).toBeGreaterThanOrEqual(0);
            expect(path!.steps.reduce((s, x) => s + x.points, 0)).toBe(path!.points);
            // tasks sharing an action run together: never slower than one after another
            expect(path!.totalHours).toBeLessThanOrEqual(path!.oneByOneHours + 1e-6);
            // legs: each action once, its time is its slowest task, points add up
            expect(new Set(path!.legs.map((l) => l.rowId)).size).toBe(path!.legs.length);
            for (const l of path!.legs) {
              expect(l.hours).toBeCloseTo(Math.max(...l.steps.map((x) => x.hours)), 9);
              expect(l.points).toBe(l.steps.reduce((a, x) => a + x.points, 0));
              if (l.spread) expect(l.spread.p10).toBeLessThanOrEqual(l.spread.p90);
            }
            // minimality sanity: dropping a whole action falls short of the missing points
            for (const l of path!.legs) expect(path!.points - l.points).toBeLessThan(path!.missing + 12);
          }
          for (const s of path!.steps) expect(v.openTasks.some((t) => t.id === s.taskId)).toBe(true);
        });

        it(`${skill}: bank-only never exceeds the bank`, () => {
          const v = computeMastery(rc, skill, { bankOnly: true })!;
          const rows = new Map(computeSkillRates(rc, skill).rows.map((r) => [r.actionId, r]));
          for (const t of v.openTasks) {
            if (!t.estimate) continue;
            const row = rows.get(t.estimate.rowId)!;
            expect(row.bank.canMake).toBe(true);
            expect(t.bank).toBeDefined();
            const reach = t.estimate.perAction * row.bank.actionsPossible;
            expect(t.bank!.feasible).toBe(reach >= t.remaining! - 1e-9);
            if (!t.bank!.feasible) {
              expect(Number.isFinite(t.bank!.reachableProgress)).toBe(true);
              expect(t.bank!.reachableProgress).toBeLessThan(t.remaining!);
              expect(t.ideal).toBeTruthy(); // "if resources were available"
            }
            expect(t.bank!.reachableFraction).toBeLessThanOrEqual(1);
          }
          // the path only uses tasks the bank can finish
          for (const s of v.header.path?.steps ?? []) {
            const t = v.openTasks.find((x) => x.id === s.taskId)!;
            expect(t.bank?.feasible).toBe(true);
          }
        });

        it(`${skill}: rowTasks list the tasks a craft advances`, () => {
          const v = computeMastery(rc, skill)!;
          const open = new Set(v.openTasks.map((t) => t.id));
          const entries = Object.entries(v.rowTasks);
          expect(entries.length).toBeGreaterThan(0);
          for (const [, ts] of entries) for (const t of ts) { expect(open.has(t.taskId)).toBe(true); expect(t.perAction).toBeGreaterThan(0); }
        });
      }

      it('combat skills (no rate engine) give a view without estimates', () => {
        const v = computeMastery(rc, 'MelvorBase:Attack')!;
        expect(v).not.toBeNull();
        expect(v.openTasks.every((t) => !t.estimate)).toBe(true);
        expect(v.header.points).toBe(rc.guild['MelvorBase:Attack']!.points);
      });

      it('whole dashboard stays fast', () => {
        const t0 = performance.now();
        let n = 0;
        for (const s of data!.skills) if (rc.guild[s.id]) { computeMastery(rc, s.id); n++; }
        const ms = performance.now() - t0;
        console.log(`[mastery] ${fx.name}: ${n} skills in ${ms.toFixed(0)} ms`);
        expect(ms).toBeLessThan(2000);
      });
    });
  }

  it('formats rank bonuses readably', () => {
    const b = data!.mastery.bonuses.find((x) => x.id === 'MelvorBase:WoodcuttingRank2')!;
    expect(formatGuildBonus(data!, b)).toEqual(['+10% Woodcutting XP']);
  });
});

describe.skipIf(!ready)('mastery review fixes', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);

      it('cheapest path never uses a locked row', () => {
        for (const skill of ['MelvorBase:Cooking', 'MelvorBase:Fishing', 'MelvorBase:Crafting', 'MelvorBase:Herblore']) {
          for (const bankOnly of [false, true]) {
            const v = computeMastery(rc, skill, { bankOnly })!;
            const byId = new Map(v.chains.flatMap((c) => c.tiers).map((t) => [t.id, t]));
            for (const st of v.header.path?.steps ?? []) {
              const t = byId.get(st.taskId)!;
              expect(t.estimate?.locked, `${skill} ${st.name}`).toBe(false);
            }
          }
        }
      });

      it('"Gain items worth N GP" counts item sell value only, not currency gold', () => {
        const skill = 'MelvorBase:Thieving';
        const v = computeMastery(rc, skill)!;
        const rates = computeSkillRates(rc, skill);
        const byAction = new Map(rates.rows.map((r) => [r.actionId, r]));
        let seen = 0;
        for (const [actionId, list] of Object.entries(v.rowTasks)) {
          const row = byAction.get(actionId)!;
          for (const rt of list.filter((x) => x.unit === 'GP of items')) {
            seen++;
            expect(amountsGp(rc.ix, row.outputsPerAction)).toBeGreaterThan(0);
            expect(rt.perAction).toBeCloseTo(amountsGp(rc.ix, row.outputsPerAction), 6);
          }
        }
        for (const row of rates.rows) {
          if (amountsGp(rc.ix, row.outputsPerAction) === 0) expect((v.rowTasks[row.actionId] ?? []).some((x) => x.unit === 'GP of items')).toBe(false);
        }
        console.log(fx.name, 'thieving GP-of-items advances', seen);
      });
    });
  }
});

const task = (t: Partial<SimTask>): SimTask => ({ hours: 0, random: false, remaining: 1, chance: 1, qty: 1, counter: 'c', ...t });

describe('drop simulation', () => {
  it('needs n / p actions on average for n drops of chance p', () => {
    let seed = 1;
    const r = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    for (const [n, p] of [[1, 0.01], [7, 0.05], [500, 0.2]] as const) {
      let sum = 0;
      const runs = 4000;
      for (let i = 0; i < runs; i++) sum += actionsForDrops(n, p, r);
      expect(sum / runs / (n / p)).toBeGreaterThan(0.93);
      expect(sum / runs / (n / p)).toBeLessThan(1.07);
    }
    expect(actionsForDrops(0, 0.1, r)).toBe(0);
    expect(actionsForDrops(5, 1, r)).toBe(5);
  });

  it('a leg lasts until its slowest task, and the range brackets the median', () => {
    const sim = simulatePlan([
      { aph: 100, tasks: [task({ chance: 0.01, remaining: 1, hours: 1, random: true }), task({ remaining: 50, hours: 0.5 })] },
      { aph: 100, tasks: [task({ remaining: 200, hours: 2 })] },
    ]);
    expect(sim.legs[1]).toEqual({ p10: 2, p50: 2, p90: 2, mean: 2 });
    const a = sim.legs[0]!;
    expect(a.p10).toBeGreaterThanOrEqual(0.5);
    expect(a.p10).toBeLessThan(a.p50);
    expect(a.p50).toBeLessThan(a.p90);
    // one drop at 1 %: median ~69 actions (ln 2 / p), floor 0.5 h from the counter task
    expect(a.p50).toBeGreaterThan(0.6);
    expect(a.p50).toBeLessThan(0.8);
    expect(sim.total.p50).toBeCloseTo(a.p50 + 2, 6);
  });

  it('batched drops need fewer drop events; tiers on one counter are not drawn twice', () => {
    // 7 items at 2 per drop = 4 drops at 5 % per action
    const batched = simulatePlan([{ aph: 100, tasks: [task({ chance: 0.05, qty: 2, remaining: 7, random: true })] }]).total;
    const single = simulatePlan([{ aph: 100, tasks: [task({ chance: 0.05, qty: 1, remaining: 7, random: true })] }]).total;
    expect(batched.mean).toBeCloseTo(4 / 0.05 / 100, 1);
    expect(single.mean).toBeCloseTo(7 / 0.05 / 100, 1);
    // tiers 1 and 3 on one counter: same as tier 3 alone (independent draws would push the max up)
    const tiers = simulatePlan([{ aph: 100, tasks: [task({ chance: 0.01, remaining: 1, random: true }), task({ chance: 0.01, remaining: 3, random: true })] }]).total;
    const alone = simulatePlan([{ aph: 100, tasks: [task({ chance: 0.01, remaining: 3, random: true })] }]).total;
    expect(tiers.mean).toBeGreaterThan(alone.mean * 0.95);
    expect(tiers.mean).toBeLessThan(alone.mean * 1.05);
  });

  it('gives each random task its own finish time; a higher tier on one counter is never sooner', () => {
    const sim = simulatePlan([{ aph: 100, tasks: [task({ chance: 0.01, remaining: 1, random: true }), task({ chance: 0.01, remaining: 3, random: true }), task({ remaining: 50, hours: 0.5 })] }]);
    const [one, three, fixed] = sim.tasks[0]!;
    expect(fixed).toBeUndefined();
    expect(one!.mean).toBeCloseTo(1, 0); // 1 drop at 1 % = 100 actions
    expect(three!.mean).toBeCloseTo(3, 0);
    expect(three!.p10).toBeGreaterThan(one!.p10);
    expect(sim.legs[0]!.mean).toBeGreaterThanOrEqual(three!.mean - 1e-9);
  });
});
