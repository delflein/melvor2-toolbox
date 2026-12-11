import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData, ModifierValue } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { collectModifierSources, type ModifierSource } from '../src/engine/modifiers.ts';
import { computeSkillRates, createRateContext, withEngine, type RateContext } from '../src/engine/rates/index.ts';
import {
  amountsGp, expectedStepTicks, GOLD, quantizeMs, requirementsStatus, requirementStatus, toolbeltConsumption, TICK_MS,
} from '../src/engine/rates/common.ts';
import { firemakingIntervalMs } from '../src/engine/rates/firemaking.ts';
import type { ActionRate } from '../src/engine/types.ts';

const DATA_PATH = 'public/data/game-data.json';
const LIVE = 'saves/live-smithing.sav';
const SMITHING = 'MelvorBase:Smithing';
const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}
const clone = <T,>(x: T): T => structuredClone(x);

describe.skipIf(!existsSync(DATA_PATH) || !existsSync(LIVE))('review fixes: agility, set bonuses, requirements, consumables, currencies', () => {
  if (!existsSync(DATA_PATH) || !existsSync(LIVE)) return; // skipped suites are still collected; don't load fixtures
  let data: GameData;
  let player: PlayerState;
  let rc: RateContext;
  const row = (rcx: RateContext, skill: string, id: string): ActionRate => computeSkillRates(rcx, skill).rows.find((r) => r.actionId === `MelvorBase:${id}`)!;
  beforeAll(async () => {
    data = await loadGameDataFromFile(DATA_PATH);
    player = await loadPlayer(LIVE);
    rc = createRateContext(data, player);
  });

  it('agility: every technique bonus applies to every obstacle whose difficulty the technique level reaches', () => {
    const p = clone(player);
    const techs = data.recipes.agility.techniques as unknown as { id: string; levelCap?: number; difficultyMetBonuses?: ModifierValue[] }[];
    const xps: Record<string, number> = {};
    for (const t of techs) xps[t.id] = 0; // level 1 everywhere
    p.skillExtras['MelvorBase:Agility'] = { ...p.skillExtras['MelvorBase:Agility'], techniques: xps };
    const idsLow = new Set(collectModifierSources(data, p).sources.filter((s) => s.kind === 'agility').map((s) => s.id));
    for (const t of techs) xps[t.id] = 1e9; // capped level
    const hi = collectModifierSources(data, p).sources.filter((s) => s.kind === 'agility');
    const idsHigh = new Set(hi.map((s) => s.id));
    const evading = 'MelvorBase:Evading';
    const noTech = data.recipes.agility.obstacles.find((o) => !o.technique)!;
    const climb = data.recipes.agility.obstacles.find((o) => o.technique === 'MelvorBase:Climbing' && o.difficulty >= 2)!;
    // A technique bonus lands on an obstacle of ANOTHER technique and on obstacles without a technique.
    expect(idsHigh.has(`agility:${evading}:${climb.id}`)).toBe(true);
    expect(idsHigh.has(`agility:${evading}:${noTech.id}`)).toBe(true);
    expect(idsLow.has(`agility:${evading}:${climb.id}`)).toBe(false); // level 1 < difficulty
    // Count: one source per (technique with bonuses, obstacle whose difficulty <= technique level)
    const withBonus = techs.filter((t) => t.difficultyMetBonuses?.length);
    let expected = 0;
    for (const t of withBonus) for (const o of data.recipes.agility.obstacles) if ((t.levelCap ?? 99) >= o.difficulty) expected++;
    expect(idsHigh.size).toBeGreaterThan(0);
    // FlatObstacleDifficulty (mastery / utility items) shifts the bar by a few levels either way
    expect(hi.length).toBeGreaterThan(expected * 0.9);
    expect(hi.length).toBeLessThan(expected * 1.2);
  });

  it('set bonuses: pieces are counted per component and honour appliesTo', () => {
    const base = data.equipment.setBonuses[0]!;
    const mod: ModifierValue = { stat: { type: 'MelvorBase:ArtisanAction', name: 'DoublingChance' }, value: 0.5, component: 'MelvorBase:Smithing/Action', context: {} };
    const mk = (appliesTo?: string[]): GameData => ({
      ...data,
      equipment: { ...data.equipment, setBonuses: [{ ...base, id: 'Test:Set', name: 'Test', items: ['Test:A', 'Test:B'], appliesTo, bonuses: [{ itemCount: 2, modifiers: [mod] }] } as never] },
    });
    const active = (d: GameData, tb: string[], eq: string[]): boolean => {
      const p = clone(player);
      p.toolbelt = {};
      tb.forEach((it, i) => { (p.toolbelt[SMITHING] ??= {})[`s${i}`] = { item: it, quantity: 1 }; });
      p.equipment = {};
      eq.forEach((it, i) => { p.equipment[`e${i}`] = { item: it, quantity: 1 } as never; });
      return collectModifierSources(d, p).sources.some((s) => s.kind === 'set-bonus');
    };
    expect(active(mk(), ['Test:A', 'Test:B'], [])).toBe(true); // both in one toolbelt
    expect(active(mk(), ['Test:A'], ['Test:B'])).toBe(false); // split across toolbelt and equipment: neither reaches 2
    expect(active(mk(), [], ['Test:A', 'Test:B'])).toBe(true); // both on the equipment
    expect(active(mk(['MelvorBase:Combat/Equipment']), ['Test:A', 'Test:B'], [])).toBe(false); // appliesTo excludes toolbelts
    expect(active(mk(['MelvorBase:Combat/Equipment']), [], ['Test:A', 'Test:B'])).toBe(true);
  });

  it('requirements: isOr groups are OR-ed, groups AND-ed', () => {
    const lvl = (level: number, isOr = false) => ({ type: 'MelvorBase:Level', component: `${SMITHING}/Experience`, level, ...(isOr ? { isOr: true } : {}) });
    const have = player.skills[SMITHING]!.level;
    expect(requirementsStatus(rc, [lvl(have + 50), lvl(1, true)]).unlocked).toBe(true);
    const bad = requirementsStatus(rc, [lvl(have + 50), lvl(have + 40, true)]);
    expect(bad.unlocked).toBe(false);
    expect(bad.reason).toMatch(/ or /);
    expect(bad.levelRequired).toBe(have + 40); // the easier alternative
    expect(requirementsStatus(rc, [lvl(1), lvl(have + 50)]).unlocked).toBe(false); // AND
  });

  it('requirements: every type in non-combat recipe data evaluates (quests included)', () => {
    const unknown = new Map<string, number>();
    const walk = (o: unknown): void => {
      if (Array.isArray(o)) { o.forEach(walk); return; }
      if (!o || typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) {
        if (/requirements$/i.test(k) && Array.isArray(v)) {
          for (const r of v as { type?: string }[]) {
            if (r?.type && requirementStatus(rc, r as never).met === null) unknown.set(r.type, (unknown.get(r.type) ?? 0) + 1);
          }
        }
        walk(v);
      }
    };
    walk(data.recipes);
    expect([...unknown.keys()]).toEqual([]); // quest conditions are decoded from the Quests component
  });

  it('consumables: equipped potion is used per trigger fire, valued in input GP, and does not limit runsFor', () => {
    const r = row(rc, SMITHING, 'SteelShield');
    const potion = Object.values(player.toolbelt[SMITHING]!).find((e) => /Potion/.test(e.item))!;
    const use = r.consumablesPerAction!.find((c) => c.item === potion.item)!;
    // Hand-check: SmithingPotionP1A fires on ArtisanPerformStep (recipes with >= 2 steps): one fire per timer tick.
    const uses = toolbeltConsumption(rc, SMITHING, [{ type: 'MelvorBase:ArtisanPerformStep', perAction: 1, steps: 2 }]);
    expect(uses.find((u) => u.item === potion.item)!.perAction).toBeCloseTo(1 - uses[0]!.preservation, 12);
    const ticks = use.quantity / (1 - uses[0]!.preservation);
    expect(ticks).toBeGreaterThan(1);
    expect(Number.isInteger(Math.round(ticks * 1e6) / 1e6)).toBe(false); // an expectation, not an integer
    const potionGp = (use.quantity * r.actionsPerHour) * (data.items.find((i) => i.id === potion.item)!.sellsFor?.quantity ?? 0);
    const recipeIn = amountsGp(rc.ix, r.inputsPerAction) * r.actionsPerHour;
    expect(r.inputGpPerHour).toBeCloseTo(recipeIn + potionGp, 6);
    expect(r.netGpPerHour).toBeCloseTo(r.outputGpPerHour - r.inputGpPerHour, 6);
    expect(r.breakdown.some((b) => b.label === `Consumed: ${data.items.find((i) => i.id === potion.item)!.name}`)).toBe(true);
    // coverage: potion stock reported separately, runsForMs only from recipe inputs
    expect(r.bank.limitingConsumable).toBe(potion.item);
    expect(r.bank.consumableRunsOutMs).toBeCloseTo((potion.quantity / use.quantity) * r.timePerActionMs, 3);
    const p2 = clone(player);
    for (const e of Object.values(p2.toolbelt[SMITHING]!)) if (e.item === potion.item) e.quantity = 3;
    const r2 = row(createRateContext(data, p2), SMITHING, 'SteelShield');
    expect(r2.bank.runsForMs).toBeCloseTo(r.bank.runsForMs, 6);
    expect(r2.bank.consumableRunsOutMs!).toBeLessThan(r.bank.consumableRunsOutMs!);
    // No toolbelt consumable -> no field
    const p3 = clone(player);
    p3.toolbelt[SMITHING] = {};
    const r3 = row(createRateContext(data, p3), SMITHING, 'SteelShield');
    expect(r3.consumablesPerAction).toBeUndefined();
    expect(r3.bank.limitingConsumable).toBeUndefined();
  });

  it('consumables: expected ArtisanPerformStep fires equal expectedStepTicks (skip chance shares a tick)', () => {
    expect(expectedStepTicks(2, 0)).toBe(2);
    expect(expectedStepTicks(2, 1)).toBe(1);
    const uses = toolbeltConsumption(rc, SMITHING, [{ type: 'MelvorBase:ArtisanPerformStep', perAction: expectedStepTicks(3, 0.5), steps: 3 }]);
    expect(uses[0]!.fires).toBeCloseTo(expectedStepTicks(3, 0.5), 12);
    // minRecipeSteps filter: a 1-step recipe never triggers a minRecipeSteps 2 potion
    expect(toolbeltConsumption(rc, SMITHING, [{ type: 'MelvorBase:ArtisanPerformStep', perAction: 1, steps: 1 }]).length).toBe(0);
  });

  it('currency: thieving gold is a currencyPerAction entry valued in outputGpPerHour', () => {
    const r = row(rc, 'MelvorBase:Thieving', 'LockedThugChest');
    const gold = r.currencyPerAction!.find((c) => c.currency === GOLD)!.amount;
    expect(gold).toBeGreaterThan(0);
    expect(r.outputGpPerHour).toBeCloseTo((amountsGp(rc.ix, r.outputsPerAction) + gold) * r.actionsPerHour, 6);
    expect(r.consumablesPerAction!.some((c) => c.item === 'MelvorBase:Lockpick')).toBe(true); // Chest recipe type
  });

  it('currency: fishing JunkToGP gives truncated gold per catch and no Junk item', () => {
    const extra: ModifierSource = {
      id: 'test:junk', kind: 'other', label: 'test', multiplier: 1,
      values: [{ stat: { type: 'MelvorBase:FishingAction', name: 'JunkToGP' }, value: 0.55, component: 'MelvorBase:Fishing/Action', context: {} }],
    };
    const rc2 = withEngine(rc, rc.engine.withChanges([extra]));
    const fish = data.recipes.fishing.find((f) => f.fishChance < 1)!;
    const r = computeSkillRates(rc2, 'MelvorBase:Fishing').rows.find((x) => x.actionId === fish.id)!;
    expect(r.outputsPerAction.some((o) => o.item === fish.junkItem)).toBe(false);
    const ctx = rc2.engine.ctx('FishingAction', { skill: 'MelvorBase:Fishing', recipe: fish.id });
    const g = (n: string) => rc2.engine.stat({ type: 'MelvorBase:FishingAction', name: n }, ctx).total;
    const c01 = (x: number) => Math.min(1, Math.max(0, x));
    const fishChance = c01((fish.fishChance + g('FlatFishChance')) * (1 + g('IncreasedFishChance')));
    const junkChance = (1 - fishChance) * (1 - c01(g('JunkRerollChance')));
    const dbl = c01(g('DoublingChance'));
    const sells = rc2.ix.items.get(fish.junkItem)!.sellsFor!.quantity; // 5 gold
    // (uint)(5 * qty * 0.55): qty 1 -> 2, qty 2 -> 5 (not 5.5)
    const priority = (rc2.player.skillExtras['MelvorBase:Fishing']?.action as { recipes?: Record<string, { priorityProduct?: string | null }> } | undefined)?.recipes?.[fish.id]?.priorityProduct;
    if (!priority) {
      const expected = junkChance * ((1 - dbl) * Math.trunc(sells * 0.55) + dbl * Math.trunc(sells * 2 * 0.55));
      expect(r.currencyPerAction!.find((c) => c.currency === GOLD)!.amount).toBeCloseTo(expected, 9);
      expect(r.outputGpPerHour).toBeCloseTo((amountsGp(rc2.ix, r.outputsPerAction) + expected) * r.actionsPerHour, 6);
    }
  });

  it('firemaking: event reward uses the tick-quantized interval', () => {
    const flat: ModifierSource = {
      id: 'test:fm', kind: 'other', label: 'test', multiplier: 1,
      values: [{ stat: { type: 'MelvorBase:FiremakingAction', name: 'FlatInterval' }, value: -1234, component: 'MelvorBase:Firemaking/Action', context: {} }],
    };
    const rc2 = withEngine(rc, rc.engine.withChanges([flat]));
    const r = row(rc2, 'MelvorBase:Firemaking', 'TeakLog');
    const ctx = rc2.engine.ctx('FiremakingAction', { skill: 'MelvorBase:Firemaking', recipe: 'MelvorBase:TeakLog' });
    const st = (n: string) => rc2.engine.stat({ type: 'MelvorBase:FiremakingAction', name: n }, ctx).total;
    const raw = firemakingIntervalMs(10000, st('FlatInterval'), st('PercentInterval'));
    const timeMs = quantizeMs(raw);
    expect(Math.abs(timeMs - raw)).toBeGreaterThan(1e-6); // quantization matters here
    expect(r.timePerActionMs).toBeCloseTo(timeMs, 9);
    const ev = data.recipes.firemakingEvents.find((e) => e.id === 'MelvorBase:Starfall') as unknown as { chance: number; reward: { item: string; quantity: number } };
    const q = r.outputsPerAction.find((o) => o.item === ev.reward.item)?.quantity ?? 0;
    expect(q).toBeCloseTo(ev.chance * Math.max(Math.trunc(ev.reward.quantity * (timeMs / 1000)), 1), 9);
    expect(TICK_MS).toBeCloseTo(16.6667, 3);
  });
});
