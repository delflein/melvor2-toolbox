import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { amountsGp } from '../src/engine/rates/common.ts';
import { computeMastery, formatGuildBonus } from '../src/engine/mastery.ts';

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
            // minimality sanity: dropping the most expensive step must fall short, or the step is a free chain follower
            const costly = [...path!.steps].sort((a, b) => b.hours - a.hours)[0];
            if (costly && costly.hours > 0) expect(path!.points - costly.points).toBeLessThan(path!.missing + 12);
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
