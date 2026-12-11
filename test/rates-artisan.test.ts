import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { stepIntervalTicks } from '../src/engine/rates/artisan.ts';
import { expectedStepTicks, quantizeMs } from '../src/engine/rates/common.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const SKILLS: Record<string, number> = {
  'MelvorBase:Smithing': 120,
  'MelvorBase:Crafting': 114,
  'MelvorBase:Runecrafting': 114,
  'MelvorBase:Fletching': 120,
  'MelvorBase:Beastcrafting': 180,
};

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ready = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

describe.skipIf(!ready)('artisan rates', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);

      for (const [skill, waitTicks] of Object.entries(SKILLS)) {
        it(`${skill}: rows finite, step timer matches the save`, () => {
          const res = computeSkillRates(rc, skill);
          expect(res.unsupported).toBeUndefined();
          expect(res.rows.length).toBeGreaterThan(0);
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
            if (row.unlocked) expect(row.xpPerHour).toBeGreaterThan(0);
          }
          for (const s of Object.values(res.skillBonuses)) expect(Number.isFinite(s.total)).toBe(true);

          const action = player.skillExtras[skill]?.action as { selectedRecipe: string | null; timer?: { waitTicks: number } } | undefined;
          const selected = action?.selectedRecipe;
          expect(selected).toBeTruthy();
          expect(stepIntervalTicks(rc, skill, selected!)).toBe(waitTicks);
        });
      }
    });
  }

  it('StonePlatebody hand check (Smithing, my-save modifiers)', async () => {
    const rc = createRateContext(data!, await loadPlayer('saves/my-save.txt'));
    const row = computeSkillRates(rc, 'MelvorBase:Smithing').rows.find((r) => r.actionId === 'MelvorBase:StonePlatebody')!;
    // 5 steps x 2000 ms (120 ticks); no interval modifiers -> 120 ticks per step.
    // Skip chance: potion 5% + Hobforge Gloves 1% + Copper Anvil 5% + Steel Anvil 5% = 16%.
    //   E(n) = 1 + p*E(n-2) + (1-p)*E(n-1): E1=1, E2=1.84, E3=2.5456, E4=3.2382..., E5=4.429 ticks
    const p = 0.16;
    const e = [0, 1];
    for (let n = 2; n <= 5; n++) e[n] = 1 + p * e[n - 2]! + (1 - p) * e[n - 1]!;
    expect(row.timePerActionMs).toBeCloseTo(e[5]! * quantizeMs(2000), 6);
    expect(row.timePerActionMs).toBeCloseTo(expectedStepTicks(5, p) * 2000, 6); // 8858.5 ms
    // XP: 17 base * (1 + 6% XP) = 18.02
    expect(row.xpPerAction).toBeCloseTo(17 * 1.06, 9);
    // Preservation 3% (Iron Anvil): 5 Stone * 0.97 = 4.85
    expect(row.inputsPerAction[0]!.quantity).toBeCloseTo(5 * 0.97, 9);
    // Doubling 1+5+1+1 = 8%: 1 platebody * 1.08
    expect(row.outputsPerAction[0]!.quantity).toBeCloseTo(1.08, 9);
  });
});
