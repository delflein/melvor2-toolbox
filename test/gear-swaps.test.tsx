import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { createRateContext } from '../src/engine/rates/index.ts';
import { gearSwaps } from '../src/engine/gear-swaps.ts';
import { toolbeltSwapContext } from '../src/engine/upgrades.ts';
import { thievingLoot } from '../src/engine/thieving-loot.ts';
import { GearSwapsSection } from '../src/ui/pages/skill/loot/GearSwaps.tsx';
import type { PlayerState } from '../src/model/player.ts';

const T = 'MelvorBase:Thieving';
const RING = 'MelvorBase:ThugChiefRing';
const ARMBAND = 'MelvorBase:ThugArmband';

describe.skipIf(!fixturesAvailable())('gear swaps on a thieving target', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  // Ring in Utility 1, armband in the bank.
  const player: PlayerState = {
    ...fx.live,
    toolbelt: { ...fx.live.toolbelt, [T]: { ...fx.live.toolbelt[T], 'MelvorBase:ThievingUtility1': { item: RING, quantity: 1 } } },
    bank: { ...fx.live.bank, totals: { ...fx.live.bank.totals, [ARMBAND]: 1, [RING]: 0 } },
  };
  const rc = createRateContext(fx.data, player);
  const target = thievingLoot(rc).find((t) => t.unlocked && t.drops.some((d) => d.kind === 'rare'))!;
  const swaps = gearSwaps(rc, target.recipe);
  const armband = swaps.find((g) => g.in.item === ARMBAND);

  it('offers the owned armband in place of the ring, with more rare drops', () => {
    expect(target).toBeTruthy();
    expect(armband).toBeTruthy();
    expect(armband!.out?.item).toBe(RING);
    expect(armband!.drops.some((d) => d.kind === 'rare' && d.after > d.before)).toBe(true);
    expect(armband!.better).toContain('rare drops');
  });

  it('only lists swaps that improve something, with finite numbers', () => {
    for (const g of swaps) {
      expect(g.better.length).toBeGreaterThan(0);
      for (const c of [g.success, g.deathPerHour, g.xpPerHour, g.gpPerHour, ...g.drops, ...g.tasks]) {
        expect(Number.isFinite(c.before)).toBe(true);
        expect(Number.isFinite(c.after)).toBe(true);
      }
      expect(g.in.item).not.toBe(g.out?.item);
    }
  });

  it('never offers equipped items or items not in the bank', () => {
    const equipped = new Set(Object.values(player.toolbelt[T] ?? {}).map((e) => e.item));
    for (const g of swaps) {
      expect(equipped.has(g.in.item)).toBe(false);
      expect(player.bank.totals[g.in.item] ?? 0).toBeGreaterThan(0);
    }
  });

  it('renders the swap with its numbers', () => {
    const html = renderWithApp(<GearSwapsSection rc={rc} recipe={target.recipe} />, fx, { player });
    expect(html).toContain('Gear swaps');
    expect(html).toContain('Thug Armband');
    expect(html).toContain('Thug Chief Ring');
    expect(html).not.toMatch(/NaN|undefined|Infinity/);
  });
});

describe.skipIf(!fixturesAvailable())('gear swaps never lock the target', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  // Lockpicks equipped, every thieving toolbelt item in the bank (keys, grappling hooks, ...).
  const all = fx.data.items.filter((i) => i.capabilities?.toolbelt?.fitsInSlot?.startsWith('MelvorBase:Thieving'));
  const player: PlayerState = {
    ...fx.live,
    toolbelt: { ...fx.live.toolbelt, [T]: { ...fx.live.toolbelt[T], 'MelvorBase:ThievingTool': { item: 'MelvorBase:Lockpick', quantity: 100 } } },
    bank: { ...fx.live.bank, totals: { ...fx.live.bank.totals, ...Object.fromEntries(all.map((i) => [i.id, 5])) } },
  };
  const rc = createRateContext(fx.data, player);

  it('every listed swap keeps the target stealable', { timeout: 60_000 }, () => {
    let checked = 0;
    for (const t of thievingLoot(rc).filter((x) => x.unlocked && x.access.needsAccess)) {
      for (const g of gearSwaps(rc, t.recipe)) {
        const item = fx.data.items.find((i) => i.id === g.in.item)!;
        const after = thievingLoot(toolbeltSwapContext(rc, T, g.slot, item, 5), t.recipe)[0]!;
        expect(after.unlocked, `${t.recipe}: ${g.in.name}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
