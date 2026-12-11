import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData, ModifierValue } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import {
  collectModifierSources, contextFor, ModifierEngine, pointsForRank, STAT_DEFS, type ModifierSource,
} from '../src/engine/modifiers.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ARTISAN = 'MelvorBase:ArtisanAction';
const mv = (stat: string, value: number, component: string, context: Record<string, string> = {}, extra: Partial<ModifierValue> = {}): ModifierValue =>
  ({ stat: { type: ARTISAN, name: stat }, value, component, context, ...extra });
const src = (id: string, values: ModifierValue[], multiplier = 1): ModifierSource => ({ id, kind: 'other', label: id, values, multiplier });

// ------------------------------------------------------------------------------------------------
// Pure rules of the ModifierSystem (no fixtures needed)
describe('modifier matching rules', () => {
  const eng = (sources: ModifierSource[]) => new ModifierEngine({} as GameData, sources);
  const Smith = 'MelvorBase:Smithing/Action';
  const ctx = contextFor('ArtisanAction', { component: Smith, recipe: 'MelvorBase:SteelShield', category: 'MelvorBase:SteelGear' });
  const stat = { type: ARTISAN, name: 'DoublingChance' };

  it('applies an entry iff its context objects are a subset of the query context; values are summed', () => {
    const e = eng([src('a', [
      mv('DoublingChance', 0.01, Smith),
      mv('DoublingChance', 0.02, Smith, { Category: 'MelvorBase:SteelGear' }),
      mv('DoublingChance', 0.04, Smith, { Category: 'MelvorBase:Other' }),
      mv('DoublingChance', 0.08, 'MelvorBase:Crafting/Action'),
      mv('DoublingChance', 0.16, Smith, { Recipe: 'MelvorBase:SteelShield' }),
      mv('DoublingChance', 0.32, Smith, { Item: 'MelvorBase:SteelShield' }), // a product item is not the recipe
    ])]);
    expect(e.stat(stat, ctx).total).toBeCloseTo(0.01 + 0.02 + 0.16, 12);
    const withItem = contextFor('ArtisanAction', { component: Smith, recipe: 'MelvorBase:SteelShield', category: 'MelvorBase:SteelGear', item: 'MelvorBase:SteelShield' });
    expect(e.stat(stat, withItem).total).toBeCloseTo(0.01 + 0.02 + 0.16 + 0.32, 12);
  });

  it('multiplies by the source multiplier and reports per-source contributions', () => {
    const e = eng([src('shop', [mv('DoublingChance', 0.05, Smith)], 3), src('x', [mv('DoublingChance', 0.01, Smith)])]);
    const t = e.stat(stat, ctx);
    expect(t.total).toBeCloseTo(0.16, 12);
    expect(t.sources.map((s) => s.value)).toEqual([expect.closeTo(0.15, 12), expect.closeTo(0.01, 12)]);
  });

  it('includes the stat groups (global values have an empty context) for interval stats only', () => {
    const e = eng([src('aurora', [{ stat: { group: 'GlobalPercentActionInterval' }, value: -0.03, context: {} }])]);
    expect(e.stat({ type: ARTISAN, name: 'PercentInterval' }, ctx).total).toBeCloseTo(-0.03, 12);
    expect(e.stat(stat, ctx).total).toBe(0);
  });

  it('uses the FromContext for experience: local Experience component + the action context', () => {
    const xp = { type: 'MelvorBase:Experience', name: 'PercentXPGained' };
    const e = eng([src('x', [
      { stat: xp, value: 0.02, component: 'MelvorBase:Smithing/Experience', context: {} },
      { stat: xp, value: 0.10, component: 'MelvorBase:Smithing/Experience', context: {},
        fromContext: { type: ARTISAN, component: Smith, context: { Category: 'MelvorBase:SteelGear' } } },
      { stat: xp, value: 0.50, component: 'MelvorBase:Smithing/Experience', context: {},
        fromContext: { type: ARTISAN, component: Smith, context: { Category: 'MelvorBase:Other' } } },
    ])]);
    const t = e.stat(xp, contextFor('Experience', { component: 'MelvorBase:Smithing/Experience' }), ctx);
    expect(t.total).toBeCloseTo(0.12, 12);
    expect(e.stat(xp, contextFor('Experience', { component: 'MelvorBase:Smithing/Experience' })).total).toBeCloseTo(0.02, 12);
  });

  it('drops values whose combat condition is unmet and folds Level scaling in', () => {
    const player = { skills: { 'MelvorBase:Strength': { xp: 0, level: 40 } }, equipment: {} } as unknown as PlayerState;
    const cond = { type: 'MelvorBase:FightingSlayerTask' };
    const scaling = { type: 'MelvorBase:Level', experience: 'MelvorBase:Strength/Experience' };
    const e = new ModifierEngine({} as GameData, [src('x', [
      mv('DoublingChance', 0.5, Smith, {}, { condition: cond }),
      mv('DoublingChance', 0.001, Smith, {}, { scaling }),
    ])], player);
    expect(e.stat(stat, ctx).total).toBeCloseTo(0.04, 12);
  });

  it('withChanges adds and removes sources without touching the original', () => {
    const e = eng([src('a', [mv('DoublingChance', 0.01, Smith)]), src('b', [mv('DoublingChance', 0.02, Smith)])]);
    const e2 = e.withChanges([src('c', [mv('DoublingChance', 0.04, Smith)])], ['a']);
    expect(e.stat(stat, ctx).total).toBeCloseTo(0.03, 12);
    expect(e2.stat(stat, ctx).total).toBeCloseTo(0.06, 12);
  });

  it('mastery guild rank thresholds round up: ceil(total * percent)', () => {
    expect(pointsForRank(375, 0.05)).toBe(19);
    expect(pointsForRank(294, 0.1)).toBe(30);
    expect(pointsForRank(100, 1)).toBe(100);
  });

  it('stat registry covers the artisan stats with their groups', () => {
    const pi = STAT_DEFS.find((d) => d.type === ARTISAN && d.name === 'PercentInterval');
    expect(pi?.statGroups).toEqual(['GlobalPercentActionInterval']);
    expect(pi?.kind).toBe('Negative');
    expect(STAT_DEFS.find((d) => d.type === ARTISAN && d.name === 'FlatProductQuantity')?.variant).toBe('item');
  });
});

// ------------------------------------------------------------------------------------------------
// Real saves
describe.skipIf(!existsSync(DATA_PATH))('modifiers on real saves', () => {
  if (!existsSync(DATA_PATH)) return; // skipped suites are still collected; don't load fixtures
  let data: GameData;
  beforeAll(async () => { data = await loadGameDataFromFile(DATA_PATH); });

  for (const fx of FIXTURES) {
    describe.skipIf(!existsSync(fx.path))(fx.name, () => {
      let player: PlayerState;
      let eng: ModifierEngine;
      beforeAll(async () => {
        player = await loadPlayer(fx.path);
        eng = new ModifierEngine(data, collectModifierSources(data, player).sources, player);
      });

      const artisan = (skill: string, recipe: string) => {
        const s = `MelvorBase:${skill}`;
        const ctx = eng.ctx('ArtisanAction', { skill: s, recipe: `MelvorBase:${recipe}` });
        const q = (name: string) => eng.stat({ type: ARTISAN, name }, ctx);
        const base = data.recipes.artisan.find((r) => r.id === `MelvorBase:${recipe}`)!.baseInterval;
        const flat = q('FlatInterval'), pct = q('PercentInterval');
        // ArtisanActionStats.Interval = floor(base * (1 + percent) + flat)
        const interval = Math.floor(base * (1 + pct.total) + flat.total);
        const action = player.skillExtras[s]!.action as { selectedRecipe: string | null; timer: { waitTicks: number } };
        return { q, base, flat, pct, interval, action };
      };

      it('Crafting / Runecrafting: -5% step time (Flat -100 ms on 2000 ms) matches the save timer', () => {
        for (const [skill, recipe, source] of [['Crafting', 'ChainmailChaps', "Craftman's Monocle"], ['Runecrafting', 'AirRune', 'Runecrafters Tiara']] as const) {
          const r = artisan(skill, recipe);
          expect(r.action.selectedRecipe).toBe(`MelvorBase:${recipe}`);
          expect(r.base).toBe(2000);
          expect(r.flat.total).toBe(-100);
          expect(r.flat.sources.map((s) => s.label).join()).toContain(source);
          expect(r.pct.total).toBe(0); // -100 / 2000 = -5% is a flat reduction, not PercentInterval
          expect(r.interval).toBe(1900);
          expect(Math.round((r.interval * 60) / 1000)).toBe(r.action.timer.waitTicks);
        }
      });

      it('Smithing / Fletching / Beastcrafting: no interval modifiers, timer = base', () => {
        for (const [skill, recipe] of [['Smithing', 'AdamantDefender'], ['Smithing', 'SteelShield'], ['Fletching', 'SteelCrossbow'], ['Beastcrafting', 'ThornbackCamoLegs']] as const) {
          const r = artisan(skill, recipe);
          expect(r.flat.total).toBe(0);
          expect(r.pct.total).toBe(0);
          expect(r.interval).toBe(r.base);
          if (r.action.selectedRecipe === `MelvorBase:${recipe}`) expect(Math.round((r.interval * 60) / 1000)).toBe(r.action.timer.waitTicks);
        }
      });

      it('Smithing: Hobforge Gloves give +1% doubling, +1% skip step, +2% XP; withChanges removes them', () => {
        expect(player.toolbelt['MelvorBase:Smithing']?.['MelvorBase:SmithingGloves']?.item).toBe('MelvorBase:HobforgeGloves');
        const ctx = eng.ctx('ArtisanAction', { skill: 'MelvorBase:Smithing', recipe: 'MelvorBase:SteelShield' });
        const xpCtx = eng.ctx('Experience', { skill: 'MelvorBase:Smithing' });
        const dbl = { type: ARTISAN, name: 'DoublingChance' }, skip = { type: ARTISAN, name: 'SkipStepChance' };
        const xp = { type: 'MelvorBase:Experience', name: 'PercentXPGained' };
        const fromGloves = (t: ReturnType<ModifierEngine['stat']>) => t.sources.find((s) => s.label.startsWith('Hobforge Gloves'))?.value;
        expect(fromGloves(eng.stat(dbl, ctx))).toBeCloseTo(0.01, 12);
        expect(fromGloves(eng.stat(skip, ctx))).toBeCloseTo(0.01, 12);
        expect(fromGloves(eng.stat(xp, xpCtx, ctx))).toBeCloseTo(0.02, 12);

        const without = eng.withChanges([], ['toolbelt:MelvorBase:HobforgeGloves']);
        expect(without.sources.length).toBe(eng.sources.length - 1);
        expect(eng.stat(dbl, ctx).total - without.stat(dbl, ctx).total).toBeCloseTo(0.01, 12);
        expect(eng.stat(skip, ctx).total - without.stat(skip, ctx).total).toBeCloseTo(0.01, 12);
        expect(eng.stat(xp, xpCtx, ctx).total - without.stat(xp, xpCtx, ctx).total).toBeCloseTo(0.02, 12);
      });

      it('mastery guild: Runecrafting reaches Apprentice (>= ceil(5% of total)); points are bounded', () => {
        const { guild } = collectModifierSources(data, player);
        const g = guild['MelvorBase:Runecrafting']!;
        expect(g.points).toBeGreaterThanOrEqual(pointsForRank(g.totalPoints, 0.05));
        expect(g.reachedRanks).toContain('MelvorBase:ApprenticeRunecrafter');
        for (const s of Object.values(guild)) {
          expect(s.points).toBeLessThanOrEqual(s.maxPoints);
          expect(s.maxPoints).toBeLessThanOrEqual(s.totalPoints);
        }
        // Rank-2 Runecrafting bonus is +10% XP
        const xp = eng.stat({ type: 'MelvorBase:Experience', name: 'PercentXPGained' }, eng.ctx('Experience', { skill: 'MelvorBase:Runecrafting' }),
          eng.ctx('ArtisanAction', { skill: 'MelvorBase:Runecrafting', recipe: 'MelvorBase:AirRune' }));
        expect(xp.sources.some((s) => s.kind === 'mastery-rank' && s.value === 0.1)).toBe(true);
      });

      it('mastery guild points are exact (statistic condition goals + TriggerGoalMet evaluated)', () => {
        const { guild } = collectModifierSources(data, player);
        for (const s of Object.values(guild)) {
          expect(s.unknownTasks, s.skill).toBe(0);
          expect(s.points, s.skill).toBe(s.maxPoints);
          expect(s.uncertain, s.skill).toBe(false);
        }
        // Woodcutting: statistic goals (items gained) lift the lower bound far above goal-only completion.
        expect(guild['MelvorBase:Woodcutting']!.points).toBeGreaterThan(29);
      });

      it('every source has a readable label and kind', () => {
        for (const s of eng.sources) {
          expect(s.label.length).toBeGreaterThan(2);
          expect(s.kind.length).toBeGreaterThan(1);
          expect(s.label).not.toMatch(/^MelvorBase:/);
        }
      });
    });
  }
});
