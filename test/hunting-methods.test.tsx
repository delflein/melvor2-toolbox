import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { HUNTING, huntingVariant, journalPlan, savedHuntingRate, TRAPLESS } from '../src/engine/rates/hunting.ts';
import { pickMethod } from '../src/engine/rates/methods.ts';
import { huntPlan } from '../src/engine/hunt-time.ts';
import { itemDetail } from '../src/engine/bank.ts';
import { upstreamTree } from '../src/engine/paths.ts';
import { forecastActions } from '../src/engine/forecast.ts';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';
import type { PlayerState } from '../src/model/player.ts';
import type { ActionRate } from '../src/engine/types.ts';

const M = 'MelvorBase:';
const BEAST = `${M}Beastcrafting`;
const bad = (h: string) => expect(h).not.toMatch(/NaN|undefined|Infinity/);

describe.skipIf(!fixturesAvailable())('hunting methods and hunting time', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  /** The fixture player with some levels, bank stacks and per-animal settings changed. */
  const patched = (levels: Record<string, number>, bank: Record<string, number> = {}, animals: Record<string, object> = {}): PlayerState => {
    const p = structuredClone(fx.old);
    for (const [s, l] of Object.entries(levels)) p.skills[M + s] = { ...p.skills[M + s]!, level: l };
    for (const [i, q] of Object.entries(bank)) p.bank.totals[M + i] = q;
    const st = (p.skillExtras[HUNTING] as { action: { animals: Record<string, object> } }).action.animals;
    for (const [a, v] of Object.entries(animals)) st[M + a] = { ...st[M + a], ...v };
    return p;
  };
  const rowsOf = (p: PlayerState) => new Map(computeSkillRates(createRateContext(fx.data, p), HUNTING).rows.map((r) => [r.actionId.slice(M.length), r]));
  const method = (r: ActionRate, id: string) => r.methods!.find((m) => m.id === (id === TRAPLESS ? id : M + id))!;

  it('rows do not depend on what is selected in the game', () => {
    const a = rowsOf(patched({}));
    const b = rowsOf(patched({}, {}, { SwampSnake: { traplessEnabled: true, useBait: false, selectedTrap: null, trapFailCount: 3 } }));
    expect(b.get('SwampSnake')!.xpPerHour).toBeCloseTo(a.get('SwampSnake')!.xpPerHour, 9);
    // The running action still follows the save.
    const rc = createRateContext(fx.data, patched({}, {}, { SwampSnake: { traplessEnabled: true, useBait: false } }));
    expect(savedHuntingRate(rc, `${M}SwampSnake`)!.method!.id).toBe(TRAPLESS);
  });

  it('trapless counts only once every requirement is met', () => {
    const id = 'SwampSnake'; // Hunting 66 and Strength 56
    for (const [levels, ok] of [[{ Hunting: 66, Strength: 55 }, false], [{ Hunting: 65, Strength: 56 }, false], [{ Hunting: 66, Strength: 56 }, true]] as const) {
      const r = rowsOf(patched({ ...levels, Crafting: 23 })).get(id)!;
      expect(method(r, TRAPLESS).available).toBe(ok);
      expect(r.method!.id).toBe(ok ? TRAPLESS : `${M}BasicNet`);
      expect(method(r, TRAPLESS).requirement).toBe('Hunting level 66, Strength level 56');
      expect(method(r, TRAPLESS).rate.inputsPerAction).toEqual([]);
    }
    expect(rowsOf(patched({})).get('Harpy')!.methods!.some((m) => m.id === TRAPLESS)).toBe(false);
  });

  it('better traps unlock with Crafting, or by owning one', () => {
    const at = (crafting: number, bank = {}) => rowsOf(patched({ Crafting: crafting, Hunting: 45, Strength: 1 }, { ReinforcedNet: 0, FortifiedNet: 0, ...bank })).get('GreenToad')!.method!.id;
    expect(at(48)).toBe(`${M}BasicNet`);
    expect(at(49)).toBe(`${M}ReinforcedNet`);
    expect(at(48, { FortifiedNet: 5 })).toBe(`${M}FortifiedNet`);
  });

  it('bank filter: only owned traps or trapless; gold picks by gold', () => {
    const r = rowsOf(patched({ Crafting: 84, Hunting: 45, Strength: 1 }, { BasicNet: 500, ReinforcedNet: 0, FortifiedNet: 0 })).get('SwampSnake')!;
    expect(pickMethod(r, 'xp').method!.id).toBe(`${M}FortifiedNet`);
    expect(pickMethod(r, 'xp', true).method!.id).toBe(`${M}BasicNet`);
    const best = Math.max(...r.methods!.filter((m) => m.available).map((m) => m.rate.netGpPerHour));
    expect(pickMethod(r, 'gold').netGpPerHour).toBe(best);
    expect(pickMethod(r, 'gold').method!.id).not.toBe(`${M}FortifiedNet`);
    const none = rowsOf(patched({ Crafting: 84, Strength: 1 }, { BasicNet: 0, ReinforcedNet: 0, FortifiedNet: 0 })).get('SwampSnake')!;
    expect(pickMethod(none, 'xp', true).bank.canMake).toBe(false);
  });

  it('no usable trap: the row is locked and says what is missing', () => {
    const r = rowsOf(patched({ Crafting: 45, Hunting: 60 }, { BasicPitfallTrap: 0 })).get('GiantSpider')!;
    expect(r.unlocked).toBe(false);
    expect(r.lockedReason).toContain('Crafting level 46');
  });

  it('journal: higher level is faster, plan sums the levels in between', () => {
    const rc = createRateContext(fx.data, fx.old);
    const id = `${M}SwampSnake`;
    const v = (level: number) => huntingVariant(rc, id, { method: `${M}BasicNet`, level })!;
    expect(v(25).xpPerHour).toBeGreaterThan(v(1).xpPerHour * 2);
    const plan = journalPlan(rc, id, `${M}BasicNet`)!;
    expect(plan.hours).toBeGreaterThan(plan.catches / v(1).actionsPerHour / 4);
    expect(plan.hours).toBeLessThan(plan.catches / v(1).actionsPerHour);
  });

  it('bait is a use of the bait item but no processing option', () => {
    const d = itemDetail(createRateContext(fx.data, fx.old), `${M}SeedBait`);
    expect(d.usedIn.unlocked.some((u) => u.skill === HUNTING)).toBe(true);
    expect(d.processing.some((c) => c.steps[0]!.skill === HUNTING)).toBe(false);
  });

  it('item page: a hunted item shows its rate and method', () => {
    const src = upstreamTree(createRateContext(fx.data, fx.old), `${M}SwampSnakeskin`).gatherSources.find((s) => s.skill === HUNTING)!;
    expect(src.ratePerHour).toBeGreaterThan(0);
    expect(src.method).toBe('Basic Net');
  });

  it('forecast of a running hunt uses the selected trap', () => {
    const p = patched({ Hunting: 80, Strength: 80 }, { BasicNet: 100 }, { SwampSnake: { traplessEnabled: false, selectedTrap: `${M}BasicNet`, useBait: true } });
    p.activeActions = [{ skill: HUNTING, component: 'Action', recipe: `${M}SwampSnake` } as never];
    const f = forecastActions(createRateContext(fx.data, p), { now: p.meta.timestamp }).actions[0]!;
    expect(f.limitingInput).toBe(`${M}BasicNet`);
    expect(f.inputs.map((i) => i.item)).toEqual([`${M}BasicNet`]);
  });

  describe('hunt plan', () => {
    const beast = (p: PlayerState, id: string, crafts = 100) => {
      const rc = createRateContext(fx.data, p);
      const row = computeSkillRates(rc, BEAST).rows.find((r) => r.actionId === M + id)!;
      return { row, plan: huntPlan(rc, row, crafts) };
    };
    it('a full bank costs no hunting time and gives the plain rates', () => {
      const { row, plan } = beast(patched({}, { SnakeFang: 1e6, SilverBar: 1e6 }), 'SnakeFangRing');
      expect(plan.huntMs).toBe(0);
      expect(plan.xpPerHour).toBeCloseTo(row.xpPerHour, 6);
      expect(plan.netGpPerHour).toBeCloseTo(row.netGpPerHour, 4);
    });
    it('uses the bank first and hunts exactly the rest', () => {
      const empty = beast(patched({}, { SnakeFang: 0 }), 'SnakeFangRing').plan;
      const half = beast(patched({}, { SnakeFang: 98 }), 'SnakeFangRing').plan;
      const need = empty.materials.find((m) => m.item === `${M}SnakeFang`)!;
      expect(need.via!.name).toBe('Swamp Snake');
      expect(half.materials.find((m) => m.item === `${M}SnakeFang`)!.missing).toBeCloseTo(need.missing - 98, 6);
      expect(half.huntMs / empty.huntMs).toBeCloseTo((need.missing - 98) / need.missing, 6);
      expect(empty.totalMs).toBeCloseTo(empty.craftMs + empty.huntMs + empty.prepMs, 6);
    });
    it('hides are tanned on the way; materials of one animal are hunted together', () => {
      const camo = beast(patched({}, { Leather: 0, Cowhide: 0 }), 'FurCamoBody').plan;
      expect(camo.materials.find((m) => m.item === `${M}Leather`)!.source).toBe('craft');
      expect(camo.materials.find((m) => m.item === `${M}Cowhide`)!.via!.name).toBe('Wild Cow');
      expect(camo.prepMs).toBeGreaterThan(0);
      const bow = beast(patched({}, { GriffinFeather: 0, GriffinTalon: 0 }), 'GriffinBow').plan;
      expect(bow.animals.map((a) => a.name)).toEqual(['Griffin']);
      expect(bow.huntMs).toBeCloseTo(Math.max(...bow.materials.map((m) => m.ms)), 6);
      expect(bow.blocked).toContain('Hunting level 87');
    });
    it('passive skills are never timed', () => {
      const { plan } = beast(patched({}), 'BlackDragonscaleShield');
      expect(plan.prepMs).toBe(0);
    });
  });

  it('Hunting page: method and journal columns, method table in the detail', () => {
    const h = renderWithApp(<SkillPage skillId={HUNTING} initialSelected={`${M}SwampSnake`} />, fx, { player: fx.old });
    for (const t of ['Method', 'Journal', 'Catches/h', 'Ways to hunt it', 'Trapless', 'Hunting level 66, Strength level 56', 'Reinforced Net', 'Journal level 1 of 25', 'Bait']) expect(h).toContain(t);
    bad(h);
    for (const tab of ['xp', 'gold'] as const) for (const b of [true, false]) bad(renderWithApp(<SkillPage skillId={HUNTING} initialTab={tab} initialBankOnly={b} />, fx, { player: fx.old }));
  });

  it('Beastcrafting page: hunting time switch and materials', () => {
    const off = renderWithApp(<SkillPage skillId={BEAST} initialSelected={`${M}SnakeFangRing`} />, fx, { player: fx.old });
    expect(off).toContain('Include hunting time');
    expect(off).toContain('Materials for 100 crafts');
    expect(off).not.toContain('Total time');
    const on = renderWithApp(<SkillPage skillId={BEAST} initialHunt />, fx, { player: fx.old });
    expect(on).toContain('Total time');
    bad(off); bad(on);
    expect(renderWithApp(<SkillPage skillId={`${M}Smithing`} />, fx)).not.toContain('Include hunting time');
  });
});
