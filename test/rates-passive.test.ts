import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import type { FarmingPassiveState, GrainMillState, RanchingPassiveState } from '../src/save/components.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { cropIntervals } from '../src/engine/rates/farming.ts';
import { msToTicks } from '../src/engine/rates/common.ts';
import type { ActionRate, SkillRates } from '../src/engine/types.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const FARMING = 'MelvorBase:Farming';
const RANCHING = 'MelvorBase:Ranching';

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ready = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

function expectSane(res: SkillRates, skip: (r: ActionRate) => boolean = () => false): void {
  expect(res.unsupported).toBeUndefined();
  expect(res.rows.length).toBeGreaterThan(0);
  expect(new Set(res.rows.map((r) => r.actionId)).size).toBe(res.rows.length);
  for (const row of res.rows) {
    for (const v of [row.timePerActionMs, row.xpPerAction, row.xpPerHour, row.outputGpPerHour, row.inputGpPerHour, row.actionsPerHour]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(row.timePerActionMs).toBeGreaterThan(0);
    for (const a of [...row.inputsPerAction, ...row.outputsPerAction]) {
      expect(Number.isFinite(a.quantity)).toBe(true);
      expect(a.quantity).toBeGreaterThanOrEqual(0);
    }
    expect(Number.isNaN(row.bank.runsForMs)).toBe(false);
    expect(row.breakdown.length).toBeGreaterThan(0);
    expect(row.notes?.length).toBeGreaterThan(0);
    if (row.unlocked && !skip(row)) expect(row.xpPerHour).toBeGreaterThan(0);
  }
  for (const s of Object.values(res.skillBonuses)) expect(Number.isFinite(s.total)).toBe(true);
}

describe.skipIf(!ready)('passive skill rates (farming, ranching, grain mill)', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);
      const farming = computeSkillRates(rc, FARMING);
      const ranching = computeSkillRates(rc, RANCHING);
      const crops = new Set(data!.recipes.farming.recipes.map((r) => r.id));
      const flowers = new Set(data!.recipes.farming.recipes.filter((r) => r.bonusesWhenGrown?.length).map((r) => r.id));

      it('farming: one row per crop and mill recipe, finite, flowers give no XP', () => {
        expectSane(farming, (r) => flowers.has(r.actionId));
        expect(farming.rows.length).toBe(data!.recipes.farming.recipes.length + data!.recipes.grainMill.recipes.length);
        for (const r of farming.rows) if (flowers.has(r.actionId)) expect(r.xpPerAction).toBe(0);
      });

      it('ranching: one row per animal, finite', () => {
        expectSane(ranching);
        expect(ranching.rows.length).toBe(data!.recipes.ranching.animals.length);
      });

      it('farming: every planted plot timer equals the computed grow / regrow interval', () => {
        const passive = player.skillExtras[FARMING]?.passive as FarmingPassiveState | undefined;
        if (!passive) return;
        let checked = 0;
        for (const [plotId, p] of Object.entries(passive.plots)) {
          if (!p.recipe || !p.timer || !crops.has(p.recipe) || p.timer.state !== 2) continue;
          const iv = cropIntervals(rc, FARMING, p.recipe, plotId);
          if (p.state === 'growing') expect(msToTicks(iv.growMs), `${plotId} ${p.recipe}`).toBe(p.timer.waitTicks);
          else if (p.state === 'regrowing') expect(msToTicks(iv.regrowMs), `${plotId} ${p.recipe}`).toBe(p.timer.waitTicks);
          else continue;
          checked++;
        }
        console.log(`${fx.name}: ${checked} plot timers match`);
      });

      it('grain mill: saved timer equals the mill interval of the selected recipe', () => {
        const mill = player.skillExtras[FARMING]?.grainMill as GrainMillState | undefined;
        if (!mill?.selectedRecipe) return;
        const row = farming.rows.find((r) => r.actionId === mill.selectedRecipe)!;
        expect(msToTicks(row.timePerActionMs)).toBe(mill.timer.waitTicks);
      });

      it('ranching: saved product / food timers equal the 1 h cycle', () => {
        const passive = player.skillExtras[RANCHING]?.passive as RanchingPassiveState | undefined;
        if (!passive) return;
        const row = ranching.rows[0]!;
        expect(msToTicks(row.timePerActionMs)).toBe(passive.productTimer.waitTicks);
        expect(msToTicks(row.timePerActionMs)).toBe(passive.foodConsumptionTimer.waitTicks);
      });
    });
  }

  // ---- hand-computed examples against the developer's save (modifiers: +8% product quantity and +1% doubling from
  // mastery / shop, +17% XP, pest and disease protection 19 with a watered plot, Compost +40% product quantity)
  describe('hand-computed (my-save.txt)', async () => {
    const player = await loadPlayer(FIXTURES[0]!.path);
    const rc = createRateContext(data!, player);
    const farming = computeSkillRates(rc, FARMING);
    const ranching = computeSkillRates(rc, RANCHING);
    const row = (res: SkillRates, id: string) => res.rows.find((r) => r.actionId === `MelvorBase:${id}`)!;
    const passive = player.skillExtras[FARMING]?.passive as FarmingPassiveState;

    it('Onion on a composted, watered Allotment', () => {
      // Allotment1 has Compost applied and is watered in the save.
      expect(passive.plots['MelvorBase:Allotment1']!.currentCompost).toBe('MelvorBase:Compost');
      const onion = row(farming, 'Onion');
      // time: 7 200 000 ms base, no interval modifiers -> 432 000 ticks (the saved timer value)
      expect(onion.timePerActionMs).toBeCloseTo(7_200_000, 3);
      // yield: disease 2+3 = 5, pest 2+3 = 5, both below protection 19 -> no loss
      //        trunc(50 * (1 + 0.40 compost + 0.08 global) * 1) = trunc(74.0) = 74; doubling 1% -> 74 * 1.01 = 74.74
      expect(onion.outputsPerAction[0]!.quantity).toBeCloseTo(74.74, 6);
      // XP: 49 base * (1 + 0.17) = 57.33 per harvest, 0.5 harvests/h -> 28.665 XP/h per plot
      expect(onion.xpPerAction).toBeCloseTo(57.33, 6);
      expect(onion.xpPerHour).toBeCloseTo(28.665, 6);
      // inputs: 3 Onion seeds (no preservation) and one Compost per planting
      expect(onion.inputsPerAction).toEqual([{ item: 'MelvorBase:OnionSeed', quantity: 3 }, { item: 'MelvorBase:Compost', quantity: 1 }]);
    });

    it('Banana Tree regrows: 16 harvests per planting', () => {
      const banana = row(farming, 'BananaTree');
      // (172 800 000 + 15 * 28 800 000) / 16 = 37 800 000 ms per harvest; seed 1/16 per harvest
      expect(banana.timePerActionMs).toBeCloseTo(37_800_000, 3);
      expect(banana.inputsPerAction[0]!.quantity).toBeCloseTo(1 / 16, 9);
    });

    it('Flour in the Grain Mill', () => {
      const flour = row(farming, 'Flour');
      // product trunc(50 * (1 + 0.25)) = 62, XP 2 * 1.17 = 2.34, 10 Wheat per run from the mill storage, 300 s
      expect(flour.outputsPerAction[0]!.quantity).toBe(62);
      expect(flour.xpPerAction).toBeCloseTo(2.34, 6);
      expect(flour.inputsPerAction).toEqual([{ item: 'MelvorBase:Wheat', quantity: 10 }]);
      expect(flour.timePerActionMs).toBeCloseTo(300_000, 3);
      // 5890 Wheat in the mill / 10 = 589 runs
      expect(flour.bank.actionsPossible).toBeCloseTo(589, 9);
    });

    it('Wolf (no variant bonuses)', () => {
      const wolf = row(ranching, 'Wolf');
      // happiness = 0.3 (fed) + 0.3 (safe) + 0.4 * (0.5 + 0.4 + 0.04 petted) = 0.976
      // Wolf Fang: 2 * 0.976 * (1 + 0.05 doubling) = 2.0496; XP 68 * 0.976 = 66.368
      expect(wolf.outputsPerAction[0]!.quantity).toBeCloseTo(2.0496, 6);
      expect(wolf.xpPerAction).toBeCloseTo(66.368, 6);
      // food: 4 Raw Meat * (1 - 0.05 preservation) per 1 h food tick = 3.8 per cycle
      expect(wolf.inputsPerAction[0]!.quantity).toBeCloseTo(3.8, 9);
    });
  });
});
