import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { itemDetail } from '../src/engine/bank.ts';
import { downstreamTree, upstreamTree, type DownstreamNode, type UpstreamNode } from '../src/engine/paths.ts';

const IRON = 'MelvorBase:IronOre';
const IRONBAR = 'MelvorBase:IronBar';
const STEELBAR = 'MelvorBase:SteelBar';
const COAL = 'MelvorBase:Coal';

function walkDown(n: DownstreamNode, f: (n: DownstreamNode, path: string[]) => void, path: string[] = []) {
  f(n, [...path, n.item]);
  for (const e of n.children) if (e.child) walkDown(e.child, f, [...path, n.item]);
}
function walkUp(n: UpstreamNode, f: (n: UpstreamNode, path: string[]) => void, path: string[] = []) {
  f(n, [...path, n.item]);
  for (const e of n.recipes) for (const i of e.inputs) if (i.child) walkUp(i.child, f, [...path, n.item]);
}

describe.skipIf(!fixturesAvailable())('paths engine', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  for (const [label, player] of [['live', fx.live], ['old', fx.old]] as const) {
    const rc = rateContextFor(fx.data, player);
    describe(label, () => {
      it('downstream of iron ore matches bank processing', () => {
        downstreamTree(rc, 'MelvorBase:Normal_Logs'); // warm the bank index
        const t = downstreamTree(rc, IRON);
        console.log(label, 'downstream nodes', t.stats.nodes, 'ms', t.stats.ms.toFixed(1));
        const bar = t.children.find((e) => e.mainProduct === IRONBAR)!;
        const steel = t.children.find((e) => e.mainProduct === STEELBAR)!;
        expect(bar).toBeTruthy();
        expect(steel).toBeTruthy();
        expect(steel.child!.children.length).toBeGreaterThan(0);
        const det = itemDetail(rc, IRON, { includeLockedProcessing: true, topProcessing: 100000, maxDepth: 4 });
        for (const e of [bar, steel]) {
          const hit = det.processing.find((c) => c.steps.length === 1 && c.steps[0]!.actionId === e.actionId);
          expect(hit).toBeTruthy();
          expect(e.extraGpPerHour).toBeCloseTo(hit!.extraGpPerHour, 6);
        }
        // grandchild steps (iron ore -> steel bar -> X) too
        let checked = 0;
        for (const g of steel.child!.children) {
          const h2 = det.processing.find((c) => c.steps.length === 2 && c.steps[0]!.actionId === steel.actionId && c.steps[1]!.actionId === g.actionId);
          if (h2) { expect(g.extraGpPerHour).toBeCloseTo(h2.extraGpPerHour, 6); checked++; }
        }
        expect(checked).toBeGreaterThan(0);
        // sorted: unlocked first, then extra gp/h desc
        for (let i = 1; i < t.children.length; i++) {
          const a = t.children[i - 1]!, b = t.children[i]!;
          expect(Number(a.unlocked) >= Number(b.unlocked)).toBe(true);
          if (a.unlocked === b.unlocked) expect(a.extraGpPerHour).toBeGreaterThanOrEqual(b.extraGpPerHour);
        }
        expect(t.stats.ms).toBeLessThan(50);
      });
      it('upstream of steel bar', () => {
        const t = upstreamTree(rc, STEELBAR);
        console.log(label, 'upstream nodes', t.stats.nodes, 'ms', t.stats.ms.toFixed(1));
        const r = t.recipes.find((e) => e.inputs.some((i) => i.item === IRON) && e.inputs.some((i) => i.item === COAL))!;
        expect(r).toBeTruthy();
        for (const i of r.inputs) {
          expect(i.qtyNeededPerOneTarget).toBeGreaterThan(0);
          expect(i.owned).toBe(player.bank.totals[i.item] ?? 0);
        }
        for (const id of [IRON, COAL]) {
          const n = r.inputs.find((i) => i.item === id)!.child!;
          expect(n.raw).toBe(true);
          expect(n.gatherSources.some((s) => s.skill === 'MelvorBase:Mining' && (s.ratePerHour ?? 0) > 0)).toBe(true);
        }
        expect(t.stats.ms).toBeLessThan(500);
      });
      it('no item repeats on its own path; all items bounded', () => {
        const ids = fx.data.items.slice(0, 400).map((i) => i.id);
        let worst = 0;
        for (const id of ['MelvorBase:Normal_Logs', 'MelvorBase:Raw_Shrimp', IRON, ...ids]) {
          const d = downstreamTree(rc, id);
          const u = upstreamTree(rc, id);
          worst = Math.max(worst, d.stats.ms, u.stats.ms);
          walkDown(d, (_n, p) => expect(new Set(p).size).toBe(p.length));
          walkUp(u, (_n, p) => expect(new Set(p).size).toBe(p.length));
        }
        console.log(label, 'worst tree ms', worst.toFixed(1));
      });
    });
  }
});
