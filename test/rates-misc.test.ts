import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext, type RateContext } from '../src/engine/rates/index.ts';
import { savedHuntingRate } from '../src/engine/rates/hunting.ts';
import { isActionDisplayed, expectedStepTicks, msToTicks, quantizeMs } from '../src/engine/rates/common.ts';
import { expectedFortuneQuantity } from '../src/engine/rates/thieving.ts';
import type { ActionRate, SkillRates } from '../src/engine/types.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const SKILLS = ['Thieving', 'Hunting', 'Agility', 'Astrology'].map((s) => `MelvorBase:${s}`);
const [THIEVING, HUNTING, AGILITY, ASTROLOGY] = SKILLS as [string, string, string, string];

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

function assertRowSane(row: ActionRate): void {
  const nums: Record<string, number> = {
    time: row.timePerActionMs, aph: row.actionsPerHour, xp: row.xpPerAction, xph: row.xpPerHour,
    out: row.outputGpPerHour, inp: row.inputGpPerHour, net: row.netGpPerHour, levelRequired: row.levelRequired,
  };
  for (const [k, v] of Object.entries(nums)) {
    expect(Number.isNaN(v), `${row.actionId} ${k} is NaN`).toBe(false);
    expect(Number.isFinite(v), `${row.actionId} ${k} not finite`).toBe(true);
  }
  for (const k of ['time', 'aph', 'xp', 'xph', 'out', 'inp']) expect(nums[k]!, `${row.actionId} ${k}`).toBeGreaterThanOrEqual(0);
  for (const a of [...row.inputsPerAction, ...row.outputsPerAction]) {
    expect(Number.isFinite(a.quantity), `${row.actionId} ${a.item}`).toBe(true);
    expect(a.quantity).toBeGreaterThanOrEqual(0);
  }
  expect(Number.isNaN(row.bank.actionsPossible)).toBe(false);
  expect(Number.isNaN(row.bank.totalXp)).toBe(false);
  expect(Number.isNaN(row.bank.totalOutputGp)).toBe(false);
  expect(Number.isNaN(row.bank.runsForMs)).toBe(false);
  expect(row.breakdown.length).toBeGreaterThan(0);
}

describe('fortune quantity helper', () => {
  it('averages floor(q * (1 + fortune/100)) over the integer range', () => {
    // q in 1..4 at fortune 50: floor(1.5, 3, 4.5, 6) = 1 + 3 + 4 + 6 = 14 -> 3.5
    expect(expectedFortuneQuantity(1, 4, 50)).toBeCloseTo(3.5, 12);
    expect(expectedFortuneQuantity(5, 5, 0)).toBe(5);
  });
});

describe.skipIf(!existsSync(DATA_PATH))('misc skill rates (thieving, hunting, agility, astrology)', () => {
  if (!existsSync(DATA_PATH)) return; // skipped suites are still collected; don't load fixtures
  let data: GameData;
  beforeAll(async () => { data = await loadGameDataFromFile(DATA_PATH); });

  for (const fx of FIXTURES) {
    describe.skipIf(!existsSync(fx.path))(fx.name, () => {
      let player: PlayerState;
      let rc: RateContext;
      const rates = new Map<string, SkillRates>();
      beforeAll(async () => {
        player = await loadPlayer(fx.path);
        rc = createRateContext(data, player);
        for (const s of SKILLS) rates.set(s, computeSkillRates(rc, s));
      });
      const R = (s: string): SkillRates => rates.get(s)!;
      const row = (s: string, id: string): ActionRate => {
        const r = R(s).rows.find((x) => x.actionId === `MelvorBase:${id}`);
        expect(r, `row ${id}`).toBeDefined();
        return r!;
      };

      it('covers every target, with finite non-negative rows', () => {
        const counts: Record<string, number> = {
          [THIEVING]: data.recipes.thieving.filter((r) => isActionDisplayed(rc, THIEVING, r.id)).length,
          [HUNTING]: data.recipes.hunting.animals.filter((r) => isActionDisplayed(rc, HUNTING, r.id)).length,
          [AGILITY]: data.recipes.agility.courses.flatMap((c) => c.paths.map((p) => [c, p] as const)).filter(([c, p]) => isActionDisplayed(rc, AGILITY, p, c.location)).length,
          [ASTROLOGY]: data.recipes.astrology.constellations.length,
        };
        for (const s of SKILLS) {
          const sr = R(s);
          expect(sr.unsupported, s).toBeUndefined();
          expect(sr.rows.length, s).toBe(counts[s]);
          expect(new Set(sr.rows.map((r) => r.actionId)).size, `${s} ids unique`).toBe(sr.rows.length);
          for (const r of sr.rows) assertRowSane(r);
          for (const [label, st] of Object.entries(sr.skillBonuses)) {
            expect(Number.isFinite(st.total), `${s} ${label}`).toBe(true);
          }
          expect(Object.keys(sr.skillBonuses).length).toBeGreaterThan(3);
        }
      });

      it('unlocked rows give XP and sources are labelled', () => {
        for (const s of SKILLS) {
          const unlocked = R(s).rows.filter((r) => r.unlocked);
          expect(unlocked.length, s).toBeGreaterThan(0);
          for (const r of unlocked) expect(r.xpPerHour, r.actionId).toBeGreaterThan(0);
          for (const r of R(s).rows.filter((x) => !x.unlocked)) expect(r.lockedReason, r.actionId).toBeTruthy();
        }
      });

      if (fx.name === 'my-save.txt') {
        it('thieving: Citizen hand-computed', () => {
          // Level 73 -> stealth 143 (level + flat bonuses) vs Citizen perception 32: success = min(1, 243/132) = 100%, 1 stage.
          // Time = 1 attempt * 3000 ms * (1 - 5% "Slime Getaway" distraction of Lowtown, bought in the shop) = 2850 ms = 171 ticks. XP = 7 * (1 + 0.03 ring + 0.10 mastery) = 7.91.
          // Common table (15%): Stone 700/1000, Bread 300/1000, loot doubling 3% -> Stone 0.15 * 0.7 * 1.03 = 0.10815.
          // Gold: 85% * (3 + 12)/2 = 6.375 per success (currency counts as gold).
          const r = row(THIEVING, 'Citizen');
          expect(player.shop['MelvorBase:SlimeGetaway']).toBeGreaterThan(0);
          expect(r.timePerActionMs).toBeCloseTo(2850, 6);
          expect(r.breakdown.find((b) => b.label === 'Attempt interval')!.stat!.sources.some((s) => s.kind === 'distraction')).toBe(true);
          expect(r.xpPerAction).toBeCloseTo(7.91, 9);
          const stone = r.outputsPerAction.find((o) => o.item === 'MelvorBase:Stone')!;
          expect(stone.quantity).toBeCloseTo(0.10815, 9);
          expect(r.outputGpPerHour / r.actionsPerHour).toBeGreaterThan(6.375);
          // a hard target: failures cost attempts and stuns
          const hard = row(THIEVING, 'Thug');
          expect(hard.timePerActionMs).toBeGreaterThanOrEqual(2850);
        });

        it('thieving: timing matches the saved action timer', () => {
          const t = (player.skillExtras[THIEVING]!.action as { timer: { waitTicks: number } }).timer.waitTicks;
          const hit = R(THIEVING).rows.filter((r) => r.unlocked).some((r) => msToTicks(r.timePerActionMs) === t);
          expect(hit, `a 1-attempt unlocked target at ${t} ticks`).toBe(true);
        });

        it('thieving: stun and stage math', () => {
          // Heist-like row with success < 1: time = A * I + A(1-p)(1-avoid) * S with A = E[stages] / p.
          const rcRow = R(THIEVING).rows.find((r) => r.unlocked && r.breakdown.some((b) => b.label.startsWith('Success chance') && !b.value.startsWith('100')))!;
          const line = (p: string) => rcRow.breakdown.find((b) => b.label.startsWith(p))!;
          expect(line('Attempts per action').value).toBeDefined();
          const attempts = Number(line('Attempts per action').value);
          expect(attempts).toBeGreaterThan(1);
          expect(rcRow.timePerActionMs).toBeGreaterThan(attempts * 1000);
        });

        it('hunting: Wild Chicken (trapless, bait) against a direct evaluation of the game formulas', () => {
          const id = 'MelvorBase:WildChicken';
          const a = data.recipes.hunting.animals.find((x) => x.id === id)!;
          const eng = rc.engine;
          const ctx = eng.ctx('HuntingAction', { skill: HUNTING, animal: id });
          const s = (n: string) => eng.stat({ type: 'MelvorBase:HuntingAction', name: n }, ctx).total;
          const floorMod = (b: number, f: number, p: number) => Math.floor((b + f) * (1 + p));
          const survey = quantizeMs(floorMod(4000, s('FlatSurveyInterval'), s('PercentSurveyInterval')));
          const tMin = floorMod(a.baseMinTrackInterval, s('FlatMinTrackingInterval') + s('FlatTrackingInterval'), s('PercentMinTrackingInterval') + s('PercentTrackingInterval'));
          const tMax = floorMod(a.baseMaxTrackInterval, s('FlatMaxTrackingInterval') + s('FlatTrackingInterval'), s('PercentMaxTrackingInterval') + s('PercentTrackingInterval'));
          const pMin = floorMod(a.baseMinTrapInterval, s('FlatMinTrappingInterval') + s('FlatTrappingInterval'), s('PercentMinTrappingInterval') + s('PercentTrappingInterval'));
          const pMax = floorMod(a.baseMaxTrapInterval, s('FlatMaxTrappingInterval') + s('FlatTrappingInterval'), s('PercentMaxTrappingInterval') + s('PercentTrappingInterval'));
          const sMin = Math.floor(a.baseMinTrackingSteps + s('FlatMinTrackingSteps') + s('FlatTrackingSteps'));
          const sMax = Math.floor(a.baseMaxTrackingSteps + s('FlatMaxTrackingSteps') + s('FlatTrackingSteps'));
          const skip = s('SkipTrackingStepChance');
          const tr = a.baseTrackSuccessChance + s('FlatTrackingSuccessChance') + a.baseTrackSuccessChance * s('IncreasedTrackingSuccessChance');
          const u = a.baseTrapSuccessChance + s('FlatTrappingSuccessChance') + a.baseTrapSuccessChance * s('IncreasedTrappingSuccessChance');
          // Trapless: no fail bonuses, so attempts ~ Geometric(u). Survey tries = 1 + (1 - t) + (1 - t)^2 (3rd is guaranteed).
          const attempts = 1 / u;
          const fails = attempts - 1;
          let fires = 0;
          for (let n = sMin; n <= sMax; n++) fires += expectedStepTicks(n, skip) / (sMax - sMin + 1);
          fires += fails * (1 - s('TrappingReattemptChance')) * expectedStepTicks(sMin, skip);
          const expected = (1 + (1 - tr) + (1 - tr) ** 2) * survey + fires * (tMin + tMax) / 2 + attempts * (pMin + pMax) / 2;
          const r = savedHuntingRate(rc, id)!;
          expect(r.timePerActionMs).toBeCloseTo(expected, 4);
          // 1 bait per attempt, trapless uses no trap
          expect(r.inputsPerAction).toEqual([]);
          const bait = r.consumablesPerAction!.find((i) => i.item === 'MelvorBase:SeedBait')!;
          expect(bait.quantity).toBeCloseTo(attempts, 6);
          // Bone: 1 per catch (chance 1), stat percentage ~0.9 + 0.15 -> max(1, floor(...)) with doubling: between 1 and 2.1
          const bone = r.outputsPerAction.find((o) => o.item === 'MelvorBase:Bone')!;
          expect(bone.quantity).toBeGreaterThan(1);
          expect(bone.quantity).toBeLessThan(2.2);
        });

        it('hunting: trap cost is an input for trapped animals', () => {
          const withTrap = R(HUNTING).rows.filter((r) => r.inputsPerAction.some((i) => /Snare|Catcher|Net|Trap/.test(i.item)));
          expect(withTrap.length).toBeGreaterThan(0);
          for (const r of withTrap) expect(r.inputGpPerHour).toBeGreaterThan(0);
        });

        it('agility: Climb 1 simple path hand-computed', () => {
          // Two Climbing obstacles (difficulty 2 and 3; every technique's difficulty-met bonus applies to EVERY obstacle whose
          // difficulty the technique level reaches, ActiveAgilityObstacle.UpdateTechniqueDifficultyModifiers): Evading -8% interval
          // and Rappelling +10% skip, on top of -2% interval and 5% skip from other sources.
          // Intervals: floor(2000 * 0.90) = 1800 ms = 108 ticks; floor(3000 * 0.90) = 2700 ms = 162 ticks.
          // Obstacle 2 is skipped with 15% -> time = 108 ticks + 0.85 * 162 ticks = 245.7 ticks = 4095 ms.
          // XP = 3 * (1 + 3 * 0.01 + 0.10 mastery) = 3.39. Agility Mark: 10% per run, one obstacle collects it with probability 1; Jumping's +1 obstacle reward quantity now applies too -> 2 per drop.
          const r = row(AGILITY, 'Climb1SimplePath');
          expect(r.timePerActionMs).toBeCloseTo((108 + 0.85 * 162) * (1000 / 60), 6);
          expect(r.xpPerAction).toBeCloseTo(3.39, 9);
          expect(r.outputsPerAction.find((o) => o.item === 'MelvorBase:AgilityMark')!.quantity).toBeCloseTo(0.2, 9);
        });

        it('agility: failures restart the path (lower success -> more time per completed run)', () => {
          const climb7 = row(AGILITY, 'Climb7SimplePath');
          expect(climb7.breakdown.some((b) => /restarts/i.test(b.label))).toBe(true);
          const clean = climb7.breakdown.find((b) => b.label.startsWith('Clean run time'))!;
          expect(climb7.timePerActionMs).toBeGreaterThan(Number.parseFloat(clean.value) * 1000);
        });

        it('astrology: Deedree hand-computed and matches the saved timer', () => {
          // Interval 3000 * (1 - 0.02 astrolabe - 0.02 copper - 0.02 steel telescope) = 2820 ms -> 169 ticks (= saved waitTicks 169).
          // XP = 4 * (1 + 0.10 mastery + 0.02 iron telescope) = 4.48.
          const r = row(ASTROLOGY, 'Deedree');
          expect(msToTicks(r.timePerActionMs)).toBe(169);
          expect(r.timePerActionMs).toBeCloseTo(169 * (1000 / 60), 9);
          expect(r.xpPerAction).toBeCloseTo(4.48, 9);
          const waitTicks = (player.skillExtras[ASTROLOGY]!.action as { timer: { waitTicks: number } }).timer.waitTicks;
          expect(msToTicks(r.timePerActionMs)).toBe(waitTicks);
          // Starfall: 0.2% per study, quantity 250 + U(0..80 * 15) -> mean 850, times (1 + doubling) - positive and about 1.7+
          const star = r.outputsPerAction.find((o) => o.item === 'MelvorBase:StarfallSightingsLog')!;
          expect(star.quantity).toBeGreaterThan(1.7);
        });

        it('astrology: locked constellations report their requirement (OR groups respected)', () => {
          const locked = R(ASTROLOGY).rows.filter((r) => !r.unlocked);
          for (const r of locked) expect(r.lockedReason).toMatch(/Requires/);
        });
      }
    });
  }
});
