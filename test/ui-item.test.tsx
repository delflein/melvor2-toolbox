import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { ItemPage } from '../src/ui/pages/ItemPage.tsx';
import { BankPage } from '../src/ui/pages/BankPage.tsx';
import { downstreamTree } from '../src/engine/paths.ts';
import { rateContextFor } from '../src/ui/state/engine.ts';

const bad = /NaN|undefined|Infinity/;

describe.skipIf(!fixturesAvailable())('item page', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  for (const [label, player] of [['live', fx.live], ['old', fx.old]] as const) {
    it(`iron ore renders both trees (${label})`, () => {
      const html = renderWithApp(<ItemPage itemId="MelvorBase:IronOre" />, fx, { player });
      expect(html).toContain('Becomes');
      expect(html).toContain('Made from');
      expect(html).toContain('Iron Bar');
      expect(html).toContain('Steel Bar');
      expect(html).toMatch(/gp\/h/);
      expect(html).toContain('Mining');
      expect(html).toContain('#/item/MelvorBase%3ASteelBar');
      expect(html).not.toMatch(bad);
      const rc = rateContextFor(fx.data, player);
      if (downstreamTree(rc, 'MelvorBase:IronOre').children.some((e) => !e.unlocked)) {
        expect(html).toMatch(/item-locked/);
        expect(html).toMatch(/lvl \d+/);
      }
    });
    it(`steel bar shows recipe inputs, owned and raw sources (${label})`, () => {
      const html = renderWithApp(<ItemPage itemId="MelvorBase:SteelBar" />, fx, { player });
      expect(html).toContain('Iron Ore');
      expect(html).toContain('Coal');
      expect(html).toContain('per 1');
      expect(html).toContain('owned');
      expect(html).toContain('Mining');
      expect(html).toMatch(/Where it(&#39;|')s used/);
      expect(html).not.toMatch(bad);
    });
  }
  it('unknown id and no save', () => {
    expect(renderWithApp(<ItemPage itemId="Nope:Nothing" />, fx)).toContain('Unknown item');
    expect(renderWithApp(<ItemPage itemId="MelvorBase:IronOre" />, fx, { player: null })).toContain('#/import');
  });
  it('bank detail links to the full item page', () => {
    const html = renderWithApp(<BankPage itemId="MelvorBase:IronOre" />, fx);
    expect(html).toContain('Full item page');
    expect(html).toContain('#/item/MelvorBase%3AIronOre');
  });
});
