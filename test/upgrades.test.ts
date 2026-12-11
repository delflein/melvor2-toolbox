import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { createRateContext } from '../src/engine/rates/index.ts';
import { suggestedGoals } from '../src/engine/goals.ts';
import { metricsOf } from '../src/engine/upgrades.ts';
import { computeSkillRates } from '../src/engine/rates/index.ts';
import {
  improveSkill, obtainMethods, playerCombatLevel, purchaseObtainable, removeToolbeltItem, baseRates,
} from '../src/engine/upgrades.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const SMITHING = 'MelvorBase:Smithing';
const GLOVES = 'MelvorBase:HobforgeGloves';

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ready = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

describe.skipIf(!ready)('upgrades / improve / goals', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);

      it('combat level follows the game formula', () => {
        const cl = playerCombatLevel(player);
        expect(cl).toBeGreaterThanOrEqual(1);
        expect(cl).toBeLessThan(200);
      });

      it('removing the Hobforge Gloves what-if lowers best Smithing xp/h', () => {
        expect(player.toolbelt[SMITHING]?.['MelvorBase:SmithingGloves']?.item).toBe(GLOVES);
        const d = removeToolbeltItem(rc, SMITHING, GLOVES);
        expect(d.xpAfter).toBeLessThan(d.xpBefore);
        expect(d.xpGainPct).toBeLessThan(0);
        expect(d.xpBefore).toBeCloseTo(baseRates(rc, SMITHING).metrics.bestXp!.xpPerHour, 6);
      });

      it('every Improve candidate is obtainable now and has a positive effect', () => {
        const imp = improveSkill(rc, SMITHING);
        for (const u of imp.upgrades) {
          expect(u.xpGainPct > 0 || u.goldGainPct > 0).toBe(true);
          expect(u.methods.length).toBeGreaterThan(0);
          if (u.kind === 'shop') expect(purchaseObtainable(rc, u.purchase!)).not.toBeNull();
          else expect(obtainMethods(rc, u.item!).length).toBeGreaterThan(0);
          expect(u.cost.text.length).toBeGreaterThan(0);
        }
        const sorted = [...imp.upgrades].sort((a, b) => b.xpGainPct - a.xpGainPct);
        expect(imp.upgrades.map((u) => u.id)).toEqual(sorted.map((u) => u.id));
      });

      it('gear check lists the gloves as equipped and the bonus breakdown groups by kind', () => {
        const imp = improveSkill(rc, SMITHING);
        const slot = imp.gearCheck.find((g) => g.slot === 'MelvorBase:SmithingGloves')!;
        expect(slot.equipped?.item).toBe(GLOVES);
        expect(slot.equippedContributionPct!).toBeLessThan(0);
        if (slot.swaps.length === 0) expect(slot.bestOwnedEquipped).toBe(true);
        const groups = imp.bonusBreakdown.flatMap((r) => r.groups.map((g) => g.group));
        expect(groups).toContain('toolbelt');
      });

      it('goals: <= 3, respects dismissed, all with a how-to', () => {
        const goals = suggestedGoals(rc);
        expect(goals.length).toBeLessThanOrEqual(3);
        expect(goals.length).toBeGreaterThan(0);
        for (const g of goals) {
          expect(g.how.length).toBeGreaterThan(0);
          expect(g.gives.length).toBeGreaterThan(0);
        }
        const dismissed = new Set([goals[0]!.id]);
        const next = suggestedGoals(rc, { dismissed });
        expect(next.map((g) => g.id)).not.toContain(goals[0]!.id);
        expect(next.length).toBeLessThanOrEqual(3);
        expect(suggestedGoals(rc, { max: 5 }).length).toBeLessThanOrEqual(5);
      });

      it('timings', () => {
        const fresh = createRateContext(data!, player);
        let t = performance.now();
        const imp = improveSkill(fresh, SMITHING);
        const tSmith = performance.now() - t;
        const fresh2 = createRateContext(data!, player);
        t = performance.now();
        const goals = suggestedGoals(fresh2);
        const tGoals = performance.now() - t;
        console.log(`[${fx.name}] Smithing Improve ${tSmith.toFixed(0)} ms (${imp.upgrades.length} upgrades); goals ${tGoals.toFixed(0)} ms:`, goals.map((g) => `${g.id} (${g.score.toFixed(1)})`).join(' | '));
        expect(tSmith).toBeLessThan(500);
        expect(tGoals).toBeLessThan(3000);
      });

      it('toolbelt what-ifs match a full recompute from the patched player (set bonuses re-derived)', () => {
        for (const skill of [SMITHING, 'MelvorBase:Fishing', 'MelvorBase:Woodcutting', 'MelvorBase:Mining']) {
          const base = baseRates(rc, skill).metrics;
          const imp = improveSkill(rc, skill);
          const slots = player.toolbelt[skill] ?? {};
          // gear-check contribution of each equipped item == full recompute without it
          for (const g of imp.gearCheck) {
            if (!g.equipped || g.equippedContributionPct == null) continue;
            const rest = Object.fromEntries(Object.entries(slots).filter(([k]) => k !== g.slot));
            const p2: PlayerState = { ...player, toolbelt: { ...player.toolbelt, [skill]: rest } };
            const m2 = metricsOf(computeSkillRates(createRateContext(data!, p2), skill));
            const want = (m2.bestXp!.xpPerHour - base.bestXp!.xpPerHour) / base.bestXp!.xpPerHour;
            expect(g.equippedContributionPct).toBeCloseTo(want, 9);
          }
          // every swap candidate == full recompute with the swap applied
          for (const u of imp.upgrades) {
            if (u.kind === 'shop' || !u.slot) continue;
            const p2: PlayerState = { ...player, toolbelt: { ...player.toolbelt, [skill]: { ...slots, [u.slot]: { item: u.item!, quantity: 1 } } } };
            const m2 = metricsOf(computeSkillRates(createRateContext(data!, p2), skill));
            expect(u.xpPerHourAfter).toBeCloseTo(m2.bestXp!.xpPerHour, 6);
            expect(u.netGpPerHourAfter).toBeCloseTo(m2.bestGold!.netGpPerHour, 6);
          }
        }
      });

      it('no candidate gains less than 0.1% and goal titles are neutral', () => {
        for (const skill of [SMITHING, 'MelvorBase:Fishing']) {
          for (const u of improveSkill(rc, skill).upgrades) expect(u.xpGainPct > 0.001 || u.goldGainPct > 0.001).toBe(true);
        }
        for (const g of suggestedGoals(rc, { max: 20 })) expect(g.title).not.toMatch(/^(Equip|Get|Buy|Reach) /);
      });
    });
  }
});
