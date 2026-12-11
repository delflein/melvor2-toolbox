import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { buildSearchIndex, rowMatches, search } from '../src/engine/search.ts';
import { getBankIndex } from '../src/engine/bank.ts';
import { computeSkillRates } from '../src/engine/rates/index.ts';

describe.skipIf(!fixturesAvailable())('search engine', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const rc = rateContextFor(fx.data, fx.live);
  // Warm the bank index (shared with other engines) so the build time measures the search index itself.
  getBankIndex(rc);
  const t0 = performance.now();
  const index = buildSearchIndex(rc);
  const buildMs = performance.now() - t0;

  it('steel bar: item first, then Smithing actions', () => {
    const r = search(index, 'steel bar');
    expect(r[0]?.kind).toBe('item');
    expect(r[0]?.name).toBe('Steel Bar');
    expect(r.some((x) => x.kind === 'action' && x.skillId === 'MelvorBase:Smithing')).toBe(true);
  });

  it('iron ranks owned / unlocked before the rest at equal quality', () => {
    const r = search(index, 'iron', { limit: 200 });
    expect(r.length).toBeGreaterThan(3);
    const good = (x: (typeof r)[number]) => (x.kind === 'item' ? (x.owned ?? 0) > 0 : !!x.unlocked);
    // within one match tier, no non-good result of a kind precedes a good one of the same kind
    for (const kind of ['item', 'action'] as const) {
      const list = r.filter((x) => x.kind === kind);
      for (let i = 1; i < list.length; i++) {
        const [p, c] = [list[i - 1]!, list[i]!];
        if (Math.floor(p.score / 1000) === Math.floor(c.score / 1000) && good(c)) expect(good(p)).toBe(true);
      }
    }
  });

  it('multi-word queries need all words, any order', () => {
    const r = search(index, 'bar steel');
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) expect(x.name.toLowerCase()).toMatch(/steel/);
    for (const x of r) expect(x.name.toLowerCase()).toMatch(/bar/);
    expect(search(index, 'steel zzzzqq')).toEqual([]);
    expect(search(index, '   ')).toEqual([]);
  });

  it('rowMatches: name, inputs, outputs', () => {
    const rows = computeSkillRates(rc, 'MelvorBase:Smithing').rows;
    const name = (id: string) => rc.ix.items.get(id)?.name ?? id;
    const shield = rows.find((r) => r.actionId === 'MelvorBase:SteelShield')!;
    expect(rowMatches(shield, 'shield', name)).toBe(true);
    expect(rowMatches(shield, 'steel bar', name)).toBe(true); // input
    expect(rowMatches(shield, 'STEEL', name)).toBe(true);
    expect(rowMatches(shield, 'dragon zzz', name)).toBe(false);
    expect(rowMatches(shield, '', name)).toBe(true);
  });

  it('is fast', () => {
    expect(buildMs).toBeLessThan(150);
    const again = performance.now();
    expect(buildSearchIndex(rc)).toBe(index);
    expect(performance.now() - again).toBeLessThan(5);
    const q = performance.now();
    for (let i = 0; i < 20; i++) search(index, 'steel bar');
    expect((performance.now() - q) / 20).toBeLessThan(5);
  });
});
