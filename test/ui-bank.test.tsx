import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { BankPage } from '../src/ui/pages/BankPage.tsx';
import { bankOverview } from '../src/engine/bank.ts';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { fmtGp } from '../src/ui/format.ts';

const bad = /NaN|undefined|Infinity|sell!|\bhold\b|\bkeep\b|recommend/i;

describe.skipIf(!fixturesAvailable())('bank page', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const ov = bankOverview(rateContextFor(fx.data, fx.live));

  it('overview shows total, tabs and top 5', () => {
    const html = renderWithApp(<BankPage />, fx);
    expect(html).toContain(fmtGp(ov.totalValue));
    expect(ov.tabs.length).toBe(14);
    expect((html.match(/role="tab"/g) ?? []).length).toBe(14);
    for (const s of ov.topHoldings) expect(html).toContain(s.name);
    expect(html).toContain('No previous import');
    expect(html).not.toMatch(bad);
  });
  it('previous import shows a change', () => {
    const html = renderWithApp(<BankPage />, fx, { previous: fx.old });
    expect(html).not.toContain('No previous import');
    const ch = bankOverview(rateContextFor(fx.data, fx.live), fx.old).change!;
    expect(html).toContain(fmtGp(ch.totalValueDelta, { signed: true }));
    expect(html).not.toMatch(bad);
  });
  it('item detail for iron ore', () => {
    const html = renderWithApp(<BankPage itemId="MelvorBase:IronOre" />, fx);
    expect(html).toContain('Mining');
    expect(html).toContain('Iron Bar');
    expect(html).toMatch(/Where it's used|Where it&#39;s used/);
    expect(html).toMatch(/gp\/h/);
    expect(html).not.toMatch(bad);
  });
  it('unknown item and no player', () => {
    expect(renderWithApp(<BankPage itemId="Nope:Nothing" />, fx)).toContain('Unknown item');
    const html = renderWithApp(<BankPage />, fx, { player: null });
    expect(html).toContain('#/import');
  });
});
