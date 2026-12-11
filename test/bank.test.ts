import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { createRateContext } from '../src/engine/rates/index.ts';
import { sellValue } from '../src/engine/rates/common.ts';
import { purchaseObtainable } from '../src/engine/upgrades.ts';
import { bankOverview, getBankIndex, itemDetail } from '../src/engine/bank.ts';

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
const ready = existsSync(DATA_PATH) && FIXTURES.every((f) => existsSync(f.path));
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

describe.skipIf(!ready)('bank engine', () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  for (const fx of FIXTURES) {
    describe(fx.name, async () => {
      const player = await loadPlayer(fx.path);
      const rc = createRateContext(data!, player);

      it('overview totals', () => {
        const ov = bankOverview(rc);
        let sum = 0;
        for (const t of player.bank.tabs) for (const s of t.items) sum += s.quantity * sellValue(rc.ix, s.item);
        expect(ov.itemsValue).toBeCloseTo(sum, 6);
        expect(ov.totalValue).toBeCloseTo(sum + player.gold, 6);
        expect(ov.tabs.length).toBe(player.bank.tabs.length);
        expect(ov.tabs.reduce((s, t) => s + t.value, 0)).toBeCloseTo(ov.itemsValue, 6);
        expect(ov.topHoldings.length).toBeLessThanOrEqual(5);
        for (let k = 1; k < ov.topHoldings.length; k++) expect(ov.topHoldings[k - 1]!.stackValue).toBeGreaterThanOrEqual(ov.topHoldings[k]!.stackValue);
        expect(ov.change).toBeUndefined();
        expect(bankOverview(rc, player).change?.totalValueDelta).toBe(0);
        console.log(fx.name, 'total', Math.round(ov.totalValue), 'tabs', ov.tabs.length, 'top', ov.topHoldings[0]?.name);
      });

      it('change vs previous', () => {
        const prev: PlayerState = { ...player, gold: player.gold - 100, bank: { ...player.bank, totals: { ...player.bank.totals, 'MelvorBase:IronOre': (player.bank.totals['MelvorBase:IronOre'] ?? 0) - 10 } } };
        const ov = bankOverview(rc, prev);
        expect(ov.change!.goldDelta).toBe(100);
        expect(ov.change!.itemsValueDelta).toBeCloseTo(10 * sellValue(rc.ix, 'MelvorBase:IronOre'), 6);
      });

      it('iron ore detail', () => {
        const fresh = createRateContext(data!, player);
        const t0 = performance.now();
        const d = itemDetail(fresh, 'MelvorBase:IronOre');
        const first = performance.now() - t0;
        const t1 = performance.now();
        itemDetail(fresh, 'MelvorBase:CopperOre');
        const second = performance.now() - t1;
        console.log(fx.name, `index build ${getBankIndex(fresh).buildMs.toFixed(0)} ms, first detail ${first.toFixed(0)} ms, next ${second.toFixed(1)} ms`);
        expect(d.sellValue).toBeGreaterThan(0);
        const mining = d.sources.find((s) => s.skill === 'MelvorBase:Mining');
        expect(mining?.ratePerHour).toBeGreaterThan(0);
        expect(d.usedIn.unlocked.some((u) => u.outputs.some((o) => o.item === 'MelvorBase:IronBar'))).toBe(true);
        expect(d.processing.length).toBeGreaterThan(0);
        for (let k = 1; k < d.processing.length; k++) expect(d.processing[k - 1]!.extraGpPerHour).toBeGreaterThanOrEqual(d.processing[k]!.extraGpPerHour);
        const all = itemDetail(fresh, 'MelvorBase:IronOre', { topProcessing: 1000 }).processing;
        const multi = all.find((c) => c.steps.length >= 2);
        expect(multi).toBeDefined();
        for (const c of [...d.processing, multi!]) {
          expect(c.productsGp).toBeCloseTo(c.products.reduce((s, p) => s + p.gp, 0), 6);
          expect(c.netGainPerUnit).toBeCloseTo(c.productsGp - c.originalGp - c.otherInputsGp, 6);
          expect(c.processingMs).toBeCloseTo(c.steps.reduce((s, x) => s + x.timeMs, 0), 6);
          expect(c.extraGpPerHour).toBeCloseTo((c.netGainPerUnit / c.processingMs) * 3_600_000, 6);
        }
        console.log(fx.name, 'best chain', d.processing[0]!.steps.map((s) => s.name).join(' > '), d.processing[0]!.extraGpPerHour.toFixed(0), 'gp/h');
      });

      it('item with no uses returns empty lists', () => {
        const d = itemDetail(rc, 'MelvorBase:DoesNotExist');
        expect(d.usedIn.unlocked).toEqual([]);
        expect(d.usedIn.soon).toEqual([]);
        expect(d.usedIn.upgrades).toEqual([]);
        expect(d.usedIn.masteryTasks).toEqual([]);
        expect(d.sources).toEqual([]);
        expect(d.processing).toEqual([]);
        expect(d.sellValue).toBe(0);
      });

      it('upgrade uses list only obtainable upgrades; mastery lines are readable', () => {
        const d = itemDetail(createRateContext(data!, player), 'MelvorBase:SteelBar');
        console.log(fx.name, 'Steel Bar upgrade uses', d.usedIn.upgrades.length, 'mastery tasks', d.usedIn.masteryTasks.length);
        for (const u of d.usedIn.upgrades) {
          if (u.kind === 'shop') {
            const p = data!.shop.purchases.find((x) => x.name === u.name && (rc.player.shop[x.id] ?? 0) === u.purchased)!;
            expect(purchaseObtainable(rc, p.id)).not.toBeNull();
          }
          if (u.kind === 'craft') expect(u.unlocked).toBe(true);
        }
        for (const m of d.usedIn.masteryTasks) expect(m.description).not.toMatch(/Task\d+$/);
      });
    });
  }
});
