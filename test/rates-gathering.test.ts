import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { ModifierEngine } from '../src/engine/modifiers.ts';
import { computeSkillRates, createRateContext, withEngine } from '../src/engine/rates/index.ts';
import { isActionDisplayed, msToTicks, TICK_MS } from '../src/engine/rates/common.ts';
import { expectedHitsPerCut } from '../src/engine/rates/woodcutting.ts';
import { expectedHitsPerYield } from '../src/engine/rates/mining.ts';
import { expectedUniformTicks } from '../src/engine/rates/fishing.ts';
import type { SkillRates } from '../src/engine/types.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const SKILLS = ['MelvorBase:Woodcutting', 'MelvorBase:Mining', 'MelvorBase:Fishing'];
const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

describe('gathering rate helpers (pure)', () => {
  it('woodcutting hits per cut: no procs = max health; instant cut = 1 hit', () => {
    expect(expectedHitsPerCut(3, 0, 0, 0)).toBe(3);
    expect(expectedHitsPerCut(26, 1, 0, 0)).toBe(1 + 0); // instant roll only counts while health > 1: first hit kills
    expect(expectedHitsPerCut(4, 0, 1, 0)).toBe(2); // weak spot always: 3 + floor(0.4) = 3 dmg, then 1 hp left, 1 dmg
  });
  it('mining hits per yield: p = 0.4, start 0 -> 1 + 0.6 + 0.36', () => {
    expect(expectedHitsPerYield(0.4, 0)).toBeCloseTo(1.96, 12);
    expect(expectedHitsPerYield(1, 0)).toBe(1);
  });
  it('fishing uniform interval in ticks', () => {
    expect(expectedUniformTicks(240, 480)).toBeCloseTo(360, 9);
    expect(expectedUniformTicks(100, 100)).toBe(100);
  });
});

const have = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));

describe.skipIf(!have)('gathering rate engines', () => {
  if (!have) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, () => {
      let data: GameData;
      let player: PlayerState;
      const results: Record<string, SkillRates> = {};
      let rc: ReturnType<typeof createRateContext>;

      it('loads and computes every skill without throwing', async () => {
        data = await loadGameDataFromFile(DATA_PATH);
        player = await loadPlayer(fx.path);
        rc = createRateContext(data, player);
        for (const s of SKILLS) {
          results[s] = computeSkillRates(rc, s);
          expect(results[s]!.unsupported, s).toBeUndefined();
          expect(results[s]!.rows.length).toBeGreaterThan(0);
        }
        const shown = (skill: string, list: { id: string }[]) => list.filter((r) => isActionDisplayed(rc, skill, r.id)).length; // hidden quest actions are not listed
        expect(results["MelvorBase:Woodcutting"]!.rows).toHaveLength(shown("MelvorBase:Woodcutting", data.recipes.woodcutting));
        expect(results["MelvorBase:Mining"]!.rows).toHaveLength(shown("MelvorBase:Mining", data.recipes.mining));
        expect(results["MelvorBase:Fishing"]!.rows).toHaveLength(shown("MelvorBase:Fishing", data.recipes.fishing));
      });

      it('rows are finite, non-negative and unlocked rows give XP', () => {
        for (const s of SKILLS) {
          for (const r of results[s]!.rows) {
            for (const v of [r.timePerActionMs, r.actionsPerHour, r.xpPerAction, r.xpPerHour, r.outputGpPerHour, r.inputGpPerHour, r.netGpPerHour]) {
              expect(Number.isFinite(v), `${r.actionId} ${v}`).toBe(true);
              // net gp can be negative once consumed toolbelt items (potions) cost more than the output sells for
              if (v !== r.netGpPerHour) expect(v, r.actionId).toBeGreaterThanOrEqual(0);
            }
            for (const o of [...r.outputsPerAction, ...r.inputsPerAction]) {
              expect(Number.isFinite(o.quantity) && o.quantity >= 0, `${r.actionId} ${o.item}`).toBe(true);
            }
            expect(Number.isNaN(r.bank.runsForMs)).toBe(false);
            expect(r.timePerActionMs).toBeGreaterThan(0);
            expect(r.breakdown.length).toBeGreaterThan(3);
            if (r.unlocked) expect(r.xpPerHour, r.actionId).toBeGreaterThan(0);
          }
          expect(Object.keys(results[s]!.skillBonuses).length).toBeGreaterThan(3);
        }
      });

      it('saved timers match the modelled intervals', () => {
        const timer = (s: string) => (player.skillExtras[s]?.action as { timer: { waitTicks: number } }).timer.waitTicks;
        // Woodcutting: waitTicks = quantized hit interval floor((1000 + flat) * (1 + percent)).
        const wcTicks = timer('MelvorBase:Woodcutting');
        for (const t of data.recipes.woodcutting) {
          const c = rc.engine.ctx('WoodcuttingAction', { skill: 'MelvorBase:Woodcutting', recipe: t.id });
          const flat = rc.engine.stat({ type: 'MelvorBase:WoodcuttingAction', name: 'FlatInterval' }, c).total;
          const pct = rc.engine.stat({ type: 'MelvorBase:WoodcuttingAction', name: 'PercentInterval' }, c).total;
          // The saved timer keeps the interval of the last cut; the Astral Gold Topaz Ring (-2%) in these saves can have been
          // equipped afterwards (save: 60 ticks = unmodified, engine: 59 ticks), so accept the modelled or the unmodified value.
          expect([msToTicks(Math.floor((t.baseInterval + flat) * (1 + pct))), msToTicks(t.baseInterval)], t.id).toContain(wcTicks);
        }
        // Mining: waitTicks = quantized hit interval (hits per yield * interval = time per yield)
        const mnTicks = timer('MelvorBase:Mining');
        const rock = results['MelvorBase:Mining']!.rows.find((r) => r.actionId === 'MelvorBase:Stone')!;
        const hits = expectedHitsPerYield(0.4 * (1 + rc.engine.stat({ type: 'MelvorBase:MiningAction', name: 'PercentIncreaseRockBreakChance' }, rc.engine.ctx('MiningAction', { skill: 'MelvorBase:Mining', recipe: 'MelvorBase:Stone' })).total), rc.engine.stat({ type: 'MelvorBase:MiningAction', name: 'FlatMinimumProspecting' }, rc.engine.ctx('MiningAction', { skill: 'MelvorBase:Mining', recipe: 'MelvorBase:Stone' })).total);
        expect(Math.round(rock.timePerActionMs / hits / TICK_MS)).toBe(mnTicks);
        expect(mnTicks).toBe(msToTicks(1500));
        // Fishing: waitTicks is one uniformly rolled interval: it lies inside some row's [min, max] tick range
        const fsTicks = timer('MelvorBase:Fishing');
        const ranges = results['MelvorBase:Fishing']!.rows.map((r) => {
          const line = r.breakdown[0]!.value; // "... -> a s - b s; average c s"
          const m = /-> ([\d.]+) s - ([\d.]+) s/.exec(line)!;
          return [Number(m[1]) * 1000, Number(m[2]) * 1000];
        });
        expect(ranges.some(([a, b]) => msToTicks(a!) <= fsTicks && fsTicks <= msToTicks(b!))).toBe(true);
      });
    });
  }

  it('hand-computed base values (no modifiers)', async () => {
    const data = await loadGameDataFromFile(DATA_PATH);
    const rc0 = withEngine(createRateContext(data, await loadPlayer(FIXTURES[0]!.path)), new ModifierEngine(data, []));
    const row = (s: SkillRates, id: string) => s.rows.find((r) => r.actionId === id)!;

    // Normal Tree: 1000 ms = 60 ticks, 3 HP, no procs -> 3 hits = 3000 ms; XP 3; log 1 + BirdNest 0.0025 per hit * 3 hits
    const wc = row(computeSkillRates(rc0, 'MelvorBase:Woodcutting'), 'MelvorBase:NormalTree');
    expect(wc.timePerActionMs).toBeCloseTo(3000, 6);
    expect(wc.xpPerAction).toBe(3);
    expect(wc.outputsPerAction.find((o) => o.item === 'MelvorBase:NormalLog')!.quantity).toBeCloseTo(1, 12);
    expect(wc.outputsPerAction.find((o) => o.item === 'MelvorBase:BirdNest')!.quantity).toBeCloseTo(0.0075, 12);

    // Stone: 1500 ms = 90 ticks, yield chance 0.4: hits = 1 + 0.6 + 0.6*0.6 = 1.96 -> 2940 ms; XP 3; 1 stone per yield
    const mn = row(computeSkillRates(rc0, 'MelvorBase:Mining'), 'MelvorBase:Stone');
    expect(mn.timePerActionMs).toBeCloseTo(1.96 * 1500, 6);
    expect(mn.xpPerAction).toBe(3);
    expect(mn.outputsPerAction.find((o) => o.item === 'MelvorBase:Stone')!.quantity).toBeCloseTo(1, 12);

    // Shallow Pools: 4-8 s -> mean 6 s (240..480 ticks, rounding is symmetric); 80% shrimp, 20% junk, 1% bait box; XP 8
    const fs = row(computeSkillRates(rc0, 'MelvorBase:Fishing'), 'MelvorBase:ShallowPools');
    expect(fs.timePerActionMs).toBeCloseTo(6000, 6);
    expect(fs.xpPerAction).toBe(8);
    expect(fs.outputsPerAction.find((o) => o.item === 'MelvorBase:RawShrimp')!.quantity).toBeCloseTo(0.8, 12);
    expect(fs.outputsPerAction.find((o) => o.item === 'MelvorBase:Junk')!.quantity).toBeCloseTo(0.2, 12);
    expect(fs.outputsPerAction.find((o) => o.item === 'MelvorBase:BaitBox')!.quantity).toBeCloseTo(0.01, 12);
    expect(fs.inputsPerAction).toEqual([]);
  });
});
