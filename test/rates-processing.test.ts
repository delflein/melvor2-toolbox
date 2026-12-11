import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext, type RateContext } from '../src/engine/rates/index.ts';
import { isActionDisplayed, msToTicks, quantizeMs } from '../src/engine/rates/common.ts';
import { productPickProbabilities } from '../src/engine/rates/cooking.ts';
import { firemakingIntervalMs, productChance } from '../src/engine/rates/firemaking.ts';
import { stageIntervalMs } from '../src/engine/rates/herblore.ts';
import type { ActionRate } from '../src/engine/types.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const COOKING = 'MelvorBase:Cooking';
const HERBLORE = 'MelvorBase:Herblore';
const FIREMAKING = 'MelvorBase:Firemaking';
const SKILLS = [COOKING, HERBLORE, FIREMAKING];

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const qty = (list: { item: string; quantity: number }[], item: string) => list.find((x) => x.item === item)?.quantity ?? 0;

describe('pure helpers', () => {
  it('productPickProbabilities: ascending chance, one roll against the running sum', () => {
    expect(productPickProbabilities([1])).toEqual([1]);
    expect(productPickProbabilities([0.7, 0.2])).toEqual([0.7, 0.2]);
    // 0.8 + 0.5 > 1: the smaller chance is checked first, the larger gets the rest of the roll
    const p = productPickProbabilities([0.8, 0.5]);
    expect(p[1]).toBeCloseTo(0.5, 12);
    expect(p[0]).toBeCloseTo(0.5, 12);
  });
  it('firemaking interval and product chance formulas', () => {
    expect(firemakingIntervalMs(10000, -1000, -0.1)).toBe(8100); // floor((10000-1000) * 0.9)
    expect(productChance(0.25, 0, 0.2)).toBeCloseTo(0.3, 12); // 0.25 + 0.25*0.2
    expect(productChance(0.25, 0, 10)).toBe(1); // Oak bonfire +1000%: clamped
  });
  it('herblore stage interval: floor(base * (1 + pct) + flat)', () => {
    expect(stageIntervalMs(7500, -0.01, 0)).toBe(7425);
    expect(stageIntervalMs(25000, -0.15, -100)).toBe(21150);
  });
});

describe.skipIf(!existsSync(DATA_PATH))('processing skills on real saves', () => {
  if (!existsSync(DATA_PATH)) return; // skipped suites are still collected; don't load fixtures
  let data: GameData;
  beforeAll(async () => { data = await loadGameDataFromFile(DATA_PATH); });

  for (const fx of FIXTURES) {
    describe.skipIf(!existsSync(fx.path))(fx.name, () => {
      let player: PlayerState;
      let rc: RateContext;
      beforeAll(async () => {
        player = await loadPlayer(fx.path);
        rc = createRateContext(data, player);
      });

      for (const skill of SKILLS) {
        describe(skill, () => {
          it('has one finite, non-negative row per recipe', () => {
            const res = computeSkillRates(rc, skill);
            expect(res.unsupported).toBeUndefined();
            const table = skill === COOKING ? data.recipes.cooking : skill === HERBLORE ? data.recipes.herblore : data.recipes.firemaking;
            const expected = table.filter((r) => isActionDisplayed(rc, skill, r.id)).length; // quest-hidden recipes are not listed
            expect(res.rows.length).toBe(expected);
            expect(Object.keys(res.skillBonuses).length).toBeGreaterThan(3);
            const check = (v: unknown, where: string) => {
              if (typeof v === 'number') { expect(Number.isNaN(v), where).toBe(false); expect(v, where).toBeGreaterThanOrEqual(0); }
            };
            for (const row of res.rows) {
              for (const [k, v] of Object.entries(row)) if (k !== 'bank' && k !== 'netGpPerHour') check(v, `${row.actionId}.${k}`);
              for (const a of [...row.inputsPerAction, ...row.outputsPerAction]) { check(a.quantity, `${row.actionId} ${a.item}`); expect(Number.isFinite(a.quantity)).toBe(true); }
              for (const [k, v] of Object.entries(row.bank)) if (k !== 'runsForMs' && k !== 'actionsPossible' && k !== 'totalXp' && k !== 'totalOutputGp') check(v, `${row.actionId}.bank.${k}`);
              expect(Number.isFinite(row.timePerActionMs)).toBe(true);
              expect(Number.isFinite(row.xpPerHour)).toBe(true);
              expect(row.breakdown.length).toBeGreaterThanOrEqual(5);
              if (row.unlocked) expect(row.xpPerHour, row.actionId).toBeGreaterThan(0);
              else expect(row.lockedReason, row.actionId).toBeTruthy();
            }
          });

          it('selected recipe: saved timer matches the modeled interval', () => {
            const action = player.skillExtras[skill]?.action as { selectedRecipe?: string; timer?: { waitTicks: number } } | undefined;
            const res = computeSkillRates(rc, skill);
            const row = res.rows.find((r) => r.actionId === action?.selectedRecipe);
            if (!action?.selectedRecipe || !action.timer || !row) return;
            if (skill === HERBLORE) {
              // the saved timer holds whichever stage (prepare / heat / stir / bottle) ran last
              const r = data.recipes.herblore.find((x) => x.id === row.actionId)!;
              const ctx = rc.engine.ctx('HerbloreAction', { skill, recipe: r.id });
              const ticks = (['Preparing', 'Heating', 'Stirring', 'Bottling'] as const).map((s) => {
                const base = r[`base${s}Interval` as 'basePreparingInterval'];
                const pct = rc.engine.stat({ type: 'MelvorBase:HerbloreAction', name: `Percent${s}Interval` }, ctx).total;
                const flat = rc.engine.stat({ type: 'MelvorBase:HerbloreAction', name: `Flat${s}Interval` }, ctx).total;
                return msToTicks(stageIntervalMs(base, pct, flat));
              });
              expect(ticks).toContain(action.timer.waitTicks);
            } else {
              expect(msToTicks(row.timePerActionMs)).toBe(action.timer.waitTicks);
            }
          });
        });
      }
    });
  }

  describe('my-save.txt hand-computed values', () => {
    const path = 'saves/my-save.txt';
    let player: PlayerState;
    let rc: RateContext;
    beforeAll(async () => {
      if (!existsSync(path)) return;
      player = await loadPlayer(path);
      rc = createRateContext(data, player);
    });
    const row = (skill: string, id: string): ActionRate => computeSkillRates(rc, skill).rows.find((r) => r.actionId === `MelvorBase:${id}`)!;

    it.skipIf(!existsSync(path))('Cooking: Shrimp', () => {
      // base 3000 ms = 180 ticks (no interval modifiers). Cooking 56 + flat proficiency 100 -> (69+156)/(69+31) > 1 -> success 100%.
      // Preservation 6% (Chef's Hat 1% + Iron Cookstation 5%): input 1 * (1 - 0.06) = 0.94.
      // Doubling 5% (Mithril Cookstation): output 1 * (1 + 0.05) = 1.05. XP 5 * (1 + 0) = 5.
      const r = row(COOKING, 'Shrimp');
      expect(r.timePerActionMs).toBe(3000);
      expect(qty(r.inputsPerAction, 'MelvorBase:RawShrimp')).toBeCloseTo(0.94, 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:Shrimp')).toBeCloseTo(1.05, 9);
      expect(r.xpPerAction).toBeCloseTo(5, 9);
      expect(r.xpPerHour).toBeCloseTo(5 * 1200, 6);
    });

    it.skipIf(!existsSync(path))('Cooking: failed cooks lose inputs but give no product or XP', () => {
      const low: PlayerState = { ...player, skills: { ...player.skills, [COOKING]: { xp: 0, level: 1 } } };
      const lrc = createRateContext(data, low);
      const r = computeSkillRates(lrc, COOKING).rows.find((x) => x.actionId === 'MelvorBase:Shark')!;
      const rec = data.recipes.cooking.find((x) => x.id === 'MelvorBase:Shark')!;
      const ctx = lrc.engine.ctx('CookingAction', { skill: COOKING, recipe: rec.id });
      const stat = (n: string) => lrc.engine.stat({ type: 'MelvorBase:CookingAction', name: n }, ctx).total;
      const success = Math.min(1, (69 + Math.max(0, 1 + stat('FlatProficiency'))) / (69 + Math.max(rec.difficulty! + stat('FlatDifficulty'), 0)));
      expect(success).toBeLessThan(1);
      const pPres = stat('PreservationChance') + (1 - stat('PreservationChance')) * (1 - success) * stat('PreservationChanceOnFail');
      expect(r.xpPerAction).toBeCloseTo(success * rec.baseExperience! * 1, 9);
      expect(qty(r.inputsPerAction, rec.ingredients!.items![0]!.item)).toBeCloseTo(rec.ingredients!.items![0]!.quantity * (1 - pPres), 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:Shark')).toBeCloseTo(success * (1 + stat('DoublingChance')), 9);
    });

    it.skipIf(!existsSync(path))('Herblore: Melee Potion P1-A', () => {
      // prep floor(7500 * 0.99) = 7425 ms -> 445 ticks (saved timer), heating floor(25000 * 0.85) = 21250 -> 1275 ticks,
      // stirring 12500 -> 750 ticks, bottling 500 -> 30 ticks.
      // Batch = 445 + 1275 + 750 + 10 * 30 = 2770 ticks -> 277 ticks per bottle = 4616.67 ms.
      // XP 8 * (1 + 0.02) = 8.16 per bottle. Preservation 7%: vial 1 * 0.93.
      // Potions: floor(15 * (1 + 0.4)) = 21 per bottle, doubling 18%: 21 * 1.18 = 24.78.
      const r = row(HERBLORE, 'MeleePotionP1A');
      expect(r.timePerActionMs).toBeCloseTo((2770 / 10) * (1000 / 60), 6);
      expect(msToTicks(7425)).toBe(445);
      expect(r.xpPerAction).toBeCloseTo(8.16, 9);
      expect(qty(r.inputsPerAction, 'MelvorBase:EmptyVial')).toBeCloseTo(0.93, 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:MeleePotionP1A')).toBeCloseTo(24.78, 9);
    });

    it.skipIf(!existsSync(path))('Firemaking: Teak Log', () => {
      // base 10000 ms = 600 ticks (saved timer), XP 47 * (1 + 0.05) = 49.35.
      // Preservation 8%: log 1 * 0.92. Ash 25% x qty 4 (bonfire inactive) x doubling 1.03 = 1.03; Charcoal 10% x 4 x 1.03 = 0.412.
      // Fireflies event does not apply to Teak without the Ameria node; sightings events: reward * 10 s * chance.
      const r = row(FIREMAKING, 'TeakLog');
      expect(r.timePerActionMs).toBe(10000);
      expect(msToTicks(r.timePerActionMs)).toBe(600);
      expect(r.xpPerAction).toBeCloseTo(49.35, 9);
      expect(qty(r.inputsPerAction, 'MelvorBase:TeakLog')).toBeCloseTo(0.92, 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:Ash')).toBeCloseTo(0.25 * 4 * 1.03, 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:Charcoal')).toBeCloseTo(0.1 * 4 * 1.03, 9);
      expect(qty(r.outputsPerAction, 'MelvorBase:StarfallSightingsLog')).toBeCloseTo(0.00025 * 2500, 9);
      expect(quantizeMs(10000)).toBeCloseTo(10000, 9);
    });
  });
});
