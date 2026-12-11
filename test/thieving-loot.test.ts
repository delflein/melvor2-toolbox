import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';
import { createRateContext, computeSkillRates } from '../src/engine/rates/index.ts';
import { thievingCalcs, targetFlow } from '../src/engine/rates/thieving.ts';
import { luck, thievingLoot, type TargetLoot } from '../src/engine/thieving-loot.ts';
import { survival } from '../src/engine/survival.ts';
import { autoEatPieces, autoEatTrigger, foodStats, maxHitpoints } from '../src/engine/player-stats.ts';
import { missingForStats } from '../src/engine/potential.ts';
import { collectModifierSources } from '../src/engine/modifiers.ts';
import type { PlayerState } from '../src/model/player.ts';

const THIEVING = 'MelvorBase:Thieving';
const T = 'MelvorBase:ThievingAction';
const id = (s: string) => `MelvorBase:${s}`;

describe('survival chain (hand-computed)', () => {
  it('no food, 1 damage per fail: death exactly after maxHp fails', () => {
    // hp 3 -> 2 -> 1 -> 0: the third fail is fatal.
    expect(survival({ maxHp: 3, maxHit: 1, avoid: 0, failsPerHour: 3 }).deathChancePerHour).toBeCloseTo(1, 12);
    expect(survival({ maxHp: 3, maxHit: 1, avoid: 0, failsPerHour: 2 }).deathChancePerHour).toBeCloseTo(0, 12);
    const o = survival({ maxHp: 3, maxHit: 1, avoid: 0, failsPerHour: 1.5 });
    expect(o.expectedFailsToDeath).toBeCloseTo(3, 12);
    expect(o.expectedHoursToDeath).toBeCloseTo(2, 12);
  });

  it('no food, uniform damage 1..2 on 2 hitpoints', () => {
    // First fail: hit 1 (50%) leaves 1 hp, hit 2 (50%) kills. From 1 hp every hit kills.
    expect(survival({ maxHp: 2, maxHit: 2, avoid: 0, failsPerHour: 1 }).deathChancePerHour).toBeCloseTo(0.5, 12);
    expect(survival({ maxHp: 2, maxHit: 2, avoid: 0, failsPerHour: 2 }).deathChancePerHour).toBeCloseTo(1, 12);
    // G(1) = 1, G(2) = 1 + G(1) / 2 = 1.5 failed steals.
    expect(survival({ maxHp: 2, maxHit: 2, avoid: 0, failsPerHour: 1 }).expectedFailsToDeath).toBeCloseTo(1.5, 12);
  });

  it('damage avoidance stretches the expected time by 1 / (1 - avoid)', () => {
    const o = survival({ maxHp: 1, maxHit: 1, avoid: 0.5, failsPerHour: 10 });
    expect(o.expectedFailsToDeath).toBeCloseTo(2, 12);
    expect(o.deathChancePerHour).toBeCloseTo(1 - 0.5 ** 10, 9);
  });

  it('no death is possible without damage or without failed steals', () => {
    expect(survival({ maxHp: 10, maxHit: 5, avoid: 1, failsPerHour: 100 }).canDie).toBe(false);
    const none = survival({ maxHp: 10, maxHit: 5, avoid: 0, failsPerHour: 0 });
    expect(none.canDie).toBe(false);
    expect(none.expectedHoursToDeath).toBe(Infinity);
  });

  it('food that always keeps hitpoints out of reach of one hit: safe while it lasts, then dies', () => {
    // 4 hp, hits of 1, eat at <= 2 hp (restores to 4 with healing 2): hp cycles 4,3,2 -> eat -> 4. One piece per 2 fails.
    const o = survival({ maxHp: 4, maxHit: 1, avoid: 0, failsPerHour: 100, food: { trigger: 2, limit: 1, healing: 2, stock: 10, preservation: 0 } });
    expect(o.deathChancePerHour).toBeCloseTo(0, 12);
    expect(o.deathChancePerHourNoFood).toBeCloseTo(1, 12);
    expect(o.eatsPerFail).toBeCloseTo(0.5, 9);
    expect(o.foodLastsFails).toBeCloseTo(20, 9);
    // 20 fails with food (ends at full 4 hp after an even number of fails), then 4 more fails without food.
    expect(o.expectedFailsToDeath).toBeCloseTo(24, 9);
    expect(o.canDie).toBe(true);
  });

  it('food preservation stretches the stock', () => {
    const o = survival({ maxHp: 4, maxHit: 1, avoid: 0, failsPerHour: 100, food: { trigger: 2, limit: 1, healing: 2, stock: 10, preservation: 0.5 } });
    expect(o.foodPerFail).toBeCloseTo(0.25, 9);
    expect(o.foodLastsFails).toBeCloseTo(40, 9);
    expect(o.expectedFailsToDeath).toBeCloseTo(44, 9);
  });

  it('a hit that can kill through the food: the hazard is steady', () => {
    // 4 hp, hits 1..4, food heals 4 at <= 2 hp. Death whenever the hit is >= current hp (checked against a direct simulation of the chain).
    const input = { maxHp: 4, maxHit: 4, avoid: 0, failsPerHour: 50, food: { trigger: 2, limit: 1, healing: 4, stock: 1e9, preservation: 0 } };
    const o = survival(input);
    // direct dynamic programming over (hp) for the expected fails to death with unlimited food
    const trig = input.food.trigger;
    const E = [0, 0, 0, 0, 0];
    for (let iter = 0; iter < 20000; iter++) {
      const next = [0, 0, 0, 0, 0];
      for (let h = 1; h <= 4; h++) {
        let s = 1;
        for (let d = 1; d <= 4; d++) {
          const rest = h - d;
          if (rest <= 0) continue;
          s += (1 / 4) * (rest <= trig ? E[4]! : E[rest]!);
        }
        next[h] = s;
      }
      for (let h = 1; h <= 4; h++) E[h] = next[h]!;
    }
    expect(o.expectedFailsToDeath).toBeCloseTo(E[4]!, 5);
    expect(o.deathChancePerHour).toBeGreaterThan(0.99);
  });

  it('no food with damage avoidance (hand-computed DP)', () => {
    // E[h] = 1 + a E[h] + (1 - a) / d * sum_{k < h} E[h - k]: avoided fails still count as fails.
    const expected = (maxHp: number, d: number, a: number): number => {
      const E = new Array<number>(maxHp + 1).fill(0);
      for (let h = 1; h <= maxHp; h++) {
        let sum = 0;
        for (let k = 1; k <= d && k < h; k++) sum += E[h - k]!;
        E[h] = (1 + ((1 - a) / d) * sum) / (1 - a);
      }
      return E[maxHp]!;
    };
    for (const [hp, d, a] of [[10, 3, 0.5], [10, 3, 0], [40, 7, 0.2], [5, 9, 0.9]] as const) {
      const o = survival({ maxHp: hp, maxHit: d, avoid: a, failsPerHour: 10 });
      expect(o.expectedFailsToDeath, `${hp}/${d}/${a}`).toBeCloseTo(expected(hp, d, a), 9);
    }
    // a death needs several damaging fails: far fewer than 1 / (1 - a) times the avoid-free value
    expect(survival({ maxHp: 10, maxHit: 3, avoid: 0.5, failsPerHour: 10 }).expectedFailsToDeath).toBeLessThan(30);
  });

  it('with food and damage avoidance (hand-computed DP); avoided hits never trigger the auto-eat', () => {
    const maxHp = 6, d = 5, a = 0.3, trig = 2, heal = 4;
    const input = { maxHp, maxHit: d, avoid: a, failsPerHour: 40, food: { trigger: trig, limit: 1, healing: heal, stock: 1e9, preservation: 0 } };
    const E = new Array<number>(maxHp + 1).fill(0);
    for (let iter = 0; iter < 5000; iter++) {
      for (let h = 1; h <= maxHp; h++) {
        let sum = 0;
        for (let k = 1; k <= d; k++) {
          const rest = h - k;
          if (rest <= 0) continue;
          sum += rest <= trig ? E[Math.min(maxHp, rest + Math.max(1, Math.floor((maxHp - rest) / heal)) * heal)]! : E[rest]!;
        }
        E[h] = 1 + a * E[h]! + ((1 - a) / d) * sum;
      }
    }
    expect(survival(input).expectedFailsToDeath).toBeCloseTo(E[maxHp]!, 6);
  });

  it('the no-food phase can have its own avoidance and failure rate', () => {
    // the food bonuses (here: more avoidance, fewer fails) end with the food: 20 fails at 100/h, then G = 8 fails at 25/h
    const o = survival({
      maxHp: 4, maxHit: 1, avoid: 0, failsPerHour: 100, food: { trigger: 2, limit: 1, healing: 2, stock: 10, preservation: 0 },
      noFood: { avoid: 0.5, failsPerHour: 25 },
    });
    expect(o.expectedFailsToDeath).toBeCloseTo(28, 9);
    expect(o.expectedHoursToDeath).toBeCloseTo(20 / 100 + 8 / 25, 9);
    const plain = survival({ maxHp: 4, maxHit: 1, avoid: 0, failsPerHour: 25, food: undefined });
    expect(o.deathChancePerHourNoFood).toBeGreaterThan(0);
    expect(o.deathChancePerHourNoFood).toBeLessThan(plain.deathChancePerHourNoFood + 1e-12);
  });

  it('safe targets with a huge stock are cheap and linear', () => {
    const t0 = performance.now();
    const o = survival({ maxHp: 610, maxHit: 45, avoid: 0, failsPerHour: 77, food: { trigger: 152, limit: 1, healing: 330, stock: 100000, preservation: 0 } });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(o.deathChancePerHour).toBe(0);
    expect(o.foodLastsFails).toBeCloseTo(100000 / o.foodPerFail, 6);
    expect(o.expectedFailsToDeath).toBeGreaterThan(o.foodLastsFails);
  });

  it('auto-eat helpers follow the game rules', () => {
    expect(autoEatTrigger(610, 0.25)).toBe(152); // 152.5 rounds to the even 152
    expect(autoEatTrigger(10, 0.25)).toBe(2); // 2.5 -> 2
    expect(autoEatTrigger(30, 0.25)).toBe(8); // 7.5 -> 8
    expect(autoEatPieces(610, 150, 1, 330)).toBe(1); // floor(460 / 330)
    expect(autoEatPieces(610, 50, 1, 100)).toBe(5); // floor(560 / 100)
    expect(autoEatPieces(610, 600, 1, 330)).toBe(1); // at least one
  });
});

describe('luck', () => {
  it('fewer / same / more: 0 drops of a rare item ties with everyone else who has none', () => {
    const p = 0.78 / 234;
    const l = luck(p, 234, 0);
    expect(l.fewer).toBe(0);
    expect(l.same).toBeCloseTo((1 - p) ** 234, 12);
    expect(l.more).toBeCloseTo(1 - (1 - p) ** 234, 12);
    expect(l.fewer + l.same + l.more).toBeCloseTo(1, 12);
    const m = luck(0.5, 4, 2); // 1/16, 4/16, 6/16, 4/16, 1/16
    expect(m.fewer).toBeCloseTo(5 / 16, 12);
    expect(m.same).toBeCloseTo(6 / 16, 12);
    expect(m.more).toBeCloseTo(5 / 16, 12);
  });
  it('matches the exact binomial', () => {
    const l = luck(0.5, 4, 2);
    expect(l.mean).toBe(2);
    expect(l.sd).toBeCloseTo(1, 12);
    // mid-p: P(X < 2) + P(X = 2) / 2 = 5/16 + 3/16
    expect(l.percentile).toBeCloseTo(0.5, 12);
    expect(l.atLeast).toBeCloseTo(11 / 16, 12);
    // no drop at all is only "luckier" than half of the chance of having none
    expect(luck(0.1, 10, 0).percentile).toBeCloseTo(0.5 * 0.9 ** 10, 12);
    expect(luck(0.1, 10, 0).atLeast).toBe(1);
    expect(luck(0.1, 10, 10).percentile).toBeCloseTo(1 - 0.5e-10, 12);
  });

  it('agrees with a direct sum for larger n and returns a curve around the mean', () => {
    const n = 1000, p = 0.3, k = 280;
    const lg = (x: number): number => { let s = 0; for (let i = 2; i <= x; i++) s += Math.log(i); return s; };
    let sum = 0;
    for (let x = 0; x <= k; x++) sum += Math.exp(lg(n) - lg(x) - lg(n - x) + x * Math.log(p) + (n - x) * Math.log(1 - p)) * (x === k ? 0.5 : 1);
    for (let x = 0; x < k; x++) sum += 0;
    const l = luck(p, n, k);
    expect(l.percentile).toBeCloseTo(sum, 9);
    expect(l.curve.length).toBeGreaterThan(20);
    expect(l.curve.length).toBeLessThanOrEqual(70);
    const peak = l.curve.reduce((a, b) => (b.p > a.p ? b : a));
    expect(Math.abs(peak.x - 300)).toBeLessThan(15);
    expect(l.curve.every((c) => c.p >= 0 && Number.isFinite(c.p))).toBe(true);
  });

  it('handles degenerate inputs', () => {
    expect(luck(0, 100, 0)).toMatchObject({ mean: 0, sd: 0, percentile: 0.5 });
    expect(luck(0.5, 0, 0).percentile).toBe(0.5);
  });
});

describe.skipIf(!fixturesAvailable())('thieving loot on the fixture saves', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;

  it('consumable toolbelt items are only ready when owned, with their shop price per item', () => {
    const player = { ...fx.live, bank: { ...fx.live.bank, totals: { ...fx.live.bank.totals, [id('GrapplingHook')]: 0 } } };
    const t = thievingLoot(createRateContext(fx.data, player)).find((x) => x.recipe === id('Citizen'))!;
    const hook = t.stealth.missing.find((e) => e.id === `toolbelt:${id('GrapplingHook')}`);
    if (!hook) return; // already equipped in this save
    expect(hook.ready).toBe(false);
    expect(hook.consumable?.inBank).toBe(0);
    expect(hook.consumable?.unitCost?.[0]?.amount).toBeCloseTo(600 / 1000, 9);
    expect(hook.requirement).toMatch(/Arena Reward Token per 1,000|Agility/);
    const owned = { ...player, bank: { ...player.bank, totals: { ...player.bank.totals, [id('GrapplingHook')]: 50 } } };
    const t2 = thievingLoot(createRateContext(fx.data, owned)).find((x) => x.recipe === id('Citizen'))!;
    const hook2 = t2.stealth.missing.find((e) => e.id === `toolbelt:${id('GrapplingHook')}`)!;
    expect(hook2.consumable?.inBank).toBe(50);
    console.log('hook requirement:', hook.requirement, '| ready when owned:', hook2.ready);
  });

  describe('save decoding', () => {
    for (const [label, player] of [['live', fx.live], ['old', fx.old]] as const) {
      it(`${label}: loot history, selected food and hitpoints`, () => {
        expect(player.warnings).toEqual([]);
        const h = player.thievingHistory!;
        expect(Object.keys(h).length).toBeGreaterThan(0);
        expect(Object.keys(h).length).toBeLessThanOrEqual(15);
        for (const e of Object.values(h)) {
          expect(e.timesLooted).toBeGreaterThan(0);
          expect(e.timeSpentMs).toBeCloseTo(e.stealingMs + e.stunnedMs, 3);
        }
        const citizen = h[id('Citizen')]!;
        console.log(label, 'Citizen history', JSON.stringify(citizen));
        expect(citizen.currencies[id('GoldPieces')]).toBeGreaterThan(0);
        expect(player.thievingFood).toBe(id('LobsterSandwich'));
        expect(player.currentHitpoints).toBeGreaterThan(0);
        expect(player.currentHitpoints).toBeLessThanOrEqual(maxHitpoints(createRateContext(fx.data, player)).total);
      });
    }
  });

  const rc = createRateContext(fx.data, fx.old);
  const loot = thievingLoot(rc);
  const by = (r: string): TargetLoot => loot.find((t) => t.recipe === id(r))!;

  it('player stats: max hitpoints and food', () => {
    const hp = maxHitpoints(rc);
    expect(hp.level).toBe(fx.old.skills[id('Hitpoints')]!.level);
    expect(hp.total).toBe(hp.level * 10); // no max hitpoint modifiers exist in the game data
    const f = foodStats(rc, id('LobsterSandwich'))!;
    console.log('max hp', hp.total, 'food', JSON.stringify({ heal: f.healing, auto: f.autoEatHealing, thr: f.threshold, lim: f.limit, bank: f.inBank }));
    expect(f.baseHealing).toBe(rc.ix.items.get(id('LobsterSandwich'))!.capabilities!.food!.baseHealing);
    expect(f.threshold).toBe(0.25);
    expect(f.limit).toBe(1);
    expect(f.inBank).toBe(fx.old.bank.totals[id('LobsterSandwich')]);
  });

  it('listed targets match the rate rows and are hand-checkable', () => {
    const rows = computeSkillRates(rc, THIEVING).rows;
    expect(loot.map((t) => t.recipe)).toEqual(rows.map((r) => r.actionId));
    // Citizen: success is certain, 1 stage; stone = 15% common roll x 700/1000 weight.
    const c = by('Citizen');
    expect(c.successPerAttempt).toBe(1);
    expect(c.stages).toBe(1);
    const stone = c.drops.find((d) => d.item === id('Stone'))!;
    expect(stone.kind).toBe('common');
    expect(stone.chancePerSuccess).toBeCloseTo(0.15 * 0.7, 12);
    expect(stone.hours90).toBeCloseTo(Math.LN10 * stone.expectedHoursToFirst, 9);
    expect(stone.eventsPerHour).toBeCloseTo(c.successesPerHour * 0.105, 6);
    const gold = c.drops.find((d) => d.kind === 'currency')!;
    expect(gold.chancePerSuccess).toBeCloseTo(0.85, 12);
    expect(gold.quantityPerDrop).toBeGreaterThanOrEqual(7.5); // (3 + 12) / 2 plus gold modifiers
  });

  it('drop quantities add up to the rate engine outputs', () => {
    const rows = computeSkillRates(rc, THIEVING).rows;
    for (const row of rows) {
      const t = loot.find((x) => x.recipe === row.actionId)!;
      const items = new Map<string, number>();
      let gold = 0;
      for (const d of t.drops) {
        if (d.kind === 'currency') { if (d.item === id('GoldPieces')) gold += d.perHour; continue; }
        items.set(d.item, (items.get(d.item) ?? 0) + d.perHour);
      }
      for (const o of row.outputsPerAction) {
        expect(items.get(o.item) ?? 0, `${row.actionId} ${o.item}`).toBeCloseTo(o.quantity * row.actionsPerHour, 6);
      }
      expect(items.size, row.actionId).toBe(row.outputsPerAction.length);
      const goldPerAction = (row.currencyPerAction ?? []).find((c) => c.currency === id('GoldPieces'))?.amount ?? 0;
      expect(gold, row.actionId).toBeCloseTo(goldPerAction * row.actionsPerHour, 6);
      expect(t.xpPerHour).toBeCloseTo(row.xpPerHour, 9);
    }
  });

  it('survival feeds the rate rows: food is a consumable and death limits "runs for"', () => {
    const rows = computeSkillRates(rc, THIEVING).rows;
    const hasFood = rc.player.thievingFood && (rc.player.bank.totals[rc.player.thievingFood] ?? 0) > 0;
    expect(hasFood).toBeTruthy();
    let limited = 0;
    for (const row of rows.filter((r) => r.unlocked)) {
      const t = by(row.actionId.replace(/^.*:/, ''));
      if (t.survival.stopsAfterHours === undefined) {
        expect(row.bank.limitReason).not.toBe('death');
        continue;
      }
      expect(row.bank.stopsAfterMs).toBeCloseTo(t.survival.stopsAfterHours * 3_600_000, 3);
      if (row.bank.limitReason === 'death') {
        limited++;
        expect(row.bank.runsForMs).toBeCloseTo(row.bank.stopsAfterMs!, 3);
      }
      const food = (row.consumablesPerAction ?? []).find((c) => c.item === rc.player.thievingFood);
      if (t.survival.food && t.survival.food.perHour > 0) {
        expect(food, row.actionId).toBeTruthy();
        expect(food!.quantity * row.actionsPerHour).toBeCloseTo(t.survival.food.perHour, 6);
        expect(row.bank.consumableRunsOutMs, row.actionId).toBeDefined();
      }
    }
    expect(limited).toBeGreaterThan(0);
    // a target without failures never stops
    const citizen = rows.find((r) => r.actionId === id('Citizen'))!;
    expect(citizen.bank.limitReason).toBeUndefined();
    expect(citizen.bank.runsForMs).toBe(Infinity);
  });

  it('prints example targets', () => {
    for (const name of ['Citizen', 'LockedRanchersChest', 'BanditLeader', 'ForbiddenLibrary']) {
      const t = by(name);
      const top = [...t.drops].sort((a, b) => b.perHour - a.perHour).slice(0, 3).map((d) => `${d.item.replace(/^.*:/, '')} ${d.perHour.toFixed(1)}/h`);
      console.log(name, JSON.stringify({
        success: +t.successPerAttempt.toFixed(3), bestNow: +t.stealth.bestNowSuccess.toFixed(3), bestEver: +t.stealth.bestEverSuccess.toFixed(3), stages: t.stages,
        deathPerHour: t.survival.deathChancePerHour, noFood: t.survival.deathChancePerHourNoFood, stopsAfterH: t.survival.stopsAfterHours,
        food: t.survival.food && { perHour: +t.survival.food.perHour.toFixed(1), lastsH: +t.survival.food.lastsHours.toFixed(2) }, top,
      }));
    }
  });

  it('survival numbers are consistent', () => {
    for (const t of loot) {
      const s = t.survival;
      expect(s.deathChancePerHour).toBeGreaterThanOrEqual(0);
      expect(s.deathChancePerHour).toBeLessThanOrEqual(1);
      expect(s.deathChancePerHour, t.recipe).toBeLessThanOrEqual(s.deathChancePerHourNoFood + 1e-9);
      if (s.failsPerHour === 0) expect(s.stopsAfterHours).toBeUndefined();
      expect(Number.isNaN(s.damagePerHour)).toBe(false);
      for (const d of t.drops) {
        expect(Number.isFinite(d.perHour)).toBe(true);
        expect(d.perHour).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('chest access: key bonuses are listed as missing stealth sources of their chest only', () => {
    const chest = by('LockedRanchersChest');
    expect(chest.access.needsAccess).toBe(true);
    expect(chest.access.keyItem).toBe(id('RanchersChestKey'));
    expect(chest.access.lockpicksPerHour).toBeGreaterThan(0);
    const key = chest.stealth.missing.find((m) => m.id === `toolbelt:${id('RanchersChestKey')}`);
    expect(key?.value).toBe(500);
    expect(key?.stat).toBe('Flat stealth');
    expect(chest.stealth.bestEverStealth).toBeGreaterThanOrEqual(chest.stealth.current + 500);
    const other = by('LockedBankChest');
    expect(other.stealth.missing.some((m) => m.id === `toolbelt:${id('RanchersChestKey')}`)).toBe(false);
    expect(by('Citizen').access.needsAccess).toBe(false);
    for (const t of loot) {
      expect(t.stealth.bestNowStealth).toBeGreaterThanOrEqual(t.stealth.current);
      expect(t.stealth.bestEverStealth).toBeGreaterThanOrEqual(t.stealth.bestNowStealth);
      expect(t.stealth.bestEverSuccess).toBeGreaterThanOrEqual(t.stealth.bestNowSuccess);
    }
  });

  describe('distractions and heist bonuses', () => {
    const withShop = (shop: Record<string, number>): PlayerState => ({ ...fx.old, shop });
    const lowtown = id('LowtownDistrict');

    it('a bought distraction applies to its location only', () => {
      const sourceIds = (p: PlayerState) => new Set(collectModifierSources(fx.data, p).sources.map((s) => s.id));
      const slime = `distraction:${lowtown}:${id('SlimeGetaway')}`;
      expect(fx.old.shop[id('SlimeGetaway')]).toBeGreaterThan(0);
      expect(sourceIds(fx.old).has(slime)).toBe(true);
      const without = { ...fx.old.shop };
      delete without[id('SlimeGetaway')];
      expect(sourceIds(withShop(without)).has(slime)).toBe(false);
      // -5% interval: floor(3000 * 0.95) = 2850 ms for a Lowtown target, unchanged elsewhere
      const a = thievingCalcs(rc);
      const b = thievingCalcs(createRateContext(fx.data, withShop(without)));
      expect(a.get(id('Citizen'))!.interval).toBe(2850);
      expect(b.get(id('Citizen'))!.interval).toBe(3000);
      expect(a.get(id('Bandit'))!.interval).toBe(b.get(id('Bandit'))!.interval);
      const view = by('Citizen').distractions.find((d) => d.id === id('SlimeGetaway'))!;
      expect(view.active).toBe(true);
      expect(view.bonusesText.length).toBe(1);
    });

    it('heist bonuses reduce the stages of their heist while their requirements are met', () => {
      const t = by('ForbiddenLibrary');
      const base = fx.data.recipes.thieving.find((r) => r.id === id('ForbiddenLibrary'))!.stages;
      const active = t.heistBonuses.filter((h) => h.active);
      expect(active.length).toBeGreaterThan(0);
      expect(t.heistBonuses.some((h) => !h.active && h.requirement)).toBe(true);
      const cut = active.length === 2 ? 2 : active.reduce((n, h) => n + (h.id.endsWith('3') ? 2 : 1), 0);
      expect(t.stages).toBe(base - cut);
    });

    it('unmet distractions and heist bonuses are missing sources in the target context', () => {
      const calcs = thievingCalcs(rc);
      const c = calcs.get(id('ForbiddenLibrary'))!;
      const pots = missingForStats(rc, THIEVING, [
        { label: 'Stages', ref: { type: T, name: 'FlatStages' }, objects: c.ctx.objects, total: 0 },
        { label: 'Stun interval %', ref: { type: T, name: 'PercentStunInterval' }, objects: c.ctx.objects, total: 0 },
      ]);
      const stages = pots['Stages']!.missing;
      expect(stages.some((m) => m.kind === 'heist' && m.id === `heist:${id('ForbiddenLibrary')}:${id('ForbiddenLibrary3')}`)).toBe(true);
      expect(pots['Stages']!.maxPossible).toBeLessThan(0);
      const shop = pots['Stun interval %']!.missing.find((m) => m.kind === 'shop');
      expect(shop?.id).toBe(`distraction:${id('MageTower')}:${id('FlyingBooks')}`);
      expect(shop?.value).toBeCloseTo(-0.05, 12);
      // a distraction of another location never shows up
      expect(pots['Stun interval %']!.missing.every((m) => m.id.includes(id('MageTower')))).toBe(true);
    });
  });

  it('selected food with bonuses adds them while it is in the bank', () => {
    const sushi = id('TroutSushi');
    const bonus = rc.ix.items.get(sushi)!.capabilities!.food!.bonuses!;
    expect(bonus.component).toBe('MelvorBase:Thieving/Food');
    const flatStealth = bonus.modifiers.find((m) => m.stat.name === 'FlatStealth')!.value;
    const sourcesOf = (p: PlayerState) => collectModifierSources(fx.data, p).sources.filter((x) => x.id === `food:${sushi}`);
    const stocked: PlayerState = { ...fx.old, thievingFood: sushi, bank: { ...fx.old.bank, totals: { ...fx.old.bank.totals, [sushi]: 5 } } };
    expect(sourcesOf(stocked).length).toBe(1);
    expect(sourcesOf({ ...stocked, bank: { ...stocked.bank, totals: { ...stocked.bank.totals, [sushi]: 0 } } }).length).toBe(0);
    const base = thievingCalcs(rc).get(id('Citizen'))!;
    const rc2 = createRateContext(fx.data, stocked);
    const c2 = thievingCalcs(rc2).get(id('Citizen'))!;
    expect(c2.stealth).toBeGreaterThanOrEqual(base.stealth + flatStealth);
  });

  it('flow of a target is consistent with its row', () => {
    const calcs = thievingCalcs(rc);
    for (const row of computeSkillRates(rc, THIEVING).rows) {
      const flow = targetFlow(calcs.get(row.actionId)!);
      expect(flow.timePerActionMs).toBeCloseTo(row.timePerActionMs, 9);
    }
  });
});
