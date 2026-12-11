import { describe, expect, it } from 'vitest';
import { encodeSummary, summarize } from '../src/engine/summary.ts';
import { CompareTable } from '../src/ui/pages/friends/CompareTable.tsx';
import { SummaryView } from '../src/ui/pages/friends/SummaryView.tsx';
import { SnapshotPage, SnapshotView } from '../src/ui/pages/SnapshotPage.tsx';
import { ComparePage } from '../src/ui/pages/ComparePage.tsx';
import { ProfilesPage } from '../src/ui/pages/ProfilesPage.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';

const clean = (html: string) => expect(html).not.toMatch(/NaN|undefined|Infinity/);

describe.skipIf(!fixturesAvailable())('friends UI', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const live = summarize(fx.data, fx.live, rateContextFor(fx.data, fx.live));
  const old = summarize(fx.data, fx.old, rateContextFor(fx.data, fx.old));
  const smithing = (s: typeof live) => s.skills.find((k) => k.id === 'Smithing')!;

  it('CompareTable shows the Smithing level of both sides', () => {
    const html = renderWithApp(<CompareTable mine={live} theirs={old} />, fx);
    clean(html);
    expect(html).toContain('Smithing');
    expect(html).toContain('Total level');
    expect(html).toContain(String(smithing(live).level));
    expect(html).toContain(String(smithing(old).level));
    if (smithing(live).level !== smithing(old).level) expect(html).toMatch(/class="num sep (pos|neg)"/);
  });

  it('SummaryView renders a decoded snapshot, with and without compare', async () => {
    const html = renderWithApp(<SnapshotView summary={old} mine={live} />, fx);
    clean(html);
    expect(html).toContain(old.name);
    expect(html).toContain('Compare with my current profile');
    clean(renderWithApp(<SnapshotView summary={old} mine={live} compare />, fx));
    clean(renderWithApp(<SummaryView summary={live} />, fx, { player: null }));
  });

  it('SnapshotPage renders without a save and shows no error text', async () => {
    const payload = await encodeSummary(old);
    const html = renderWithApp(<SnapshotPage payload={payload} />, fx, { player: null });
    clean(html);
    expect(html).toContain('Snapshot');
  });

  it('ComparePage and ProfilesPage render in all states', () => {
    clean(renderWithApp(<ComparePage />, fx, { player: null }));
    const profiles = [
      { id: 'a', name: 'Me', uuid: null, createdAt: 1, updatedAt: 2 },
      { id: 'b', name: 'Friend', uuid: null, createdAt: 1, updatedAt: 2 },
    ];
    const html = renderWithApp(<ComparePage />, fx, { profiles, currentProfileId: 'a' });
    clean(html);
    expect(html).toContain('#/compare/b');
    const prof = renderWithApp(<ProfilesPage />, fx, { profiles, currentProfileId: 'a' });
    clean(prof);
    expect(prof).toContain('Share snapshot link');
    expect(prof).toContain('#/compare/b');
    expect(prof).not.toContain('#/compare/a');
  });
});
