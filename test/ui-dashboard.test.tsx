import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { DashboardPage } from '../src/ui/pages/DashboardPage.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { suggestedGoals } from '../src/engine/goals.ts';

const clean = (html: string) => {
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
};

describe.skipIf(!fixturesAvailable())('dashboard', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;

  it('live fixture: forecast shows action and runs-out text', () => {
    const html = renderWithApp(<DashboardPage syncGoals />, fx, { player: fx.live });
    expect(html).toContain('Steel Shield');
    expect(html).toContain('Steel Bar');
    expect(html).toMatch(/runs out in|likely stopped|runs until stopped/);
    expect(html).toContain('Skills');
    clean(html);
  });

  it('old fixture: shows the empty reason with an import link', () => {
    const html = renderWithApp(<DashboardPage syncGoals />, fx, { player: fx.old });
    expect(html).toContain('no running action');
    expect(html).toContain('#/import');
    expect(html).toContain('after your next import');
    clean(html);
  });

  it('progress block shows Smithing XP gained', () => {
    const html = renderWithApp(<DashboardPage syncGoals />, fx, { player: fx.live, previous: fx.old });
    expect(html).toContain('Since previous import');
    expect(html).toMatch(/Smithing[\s\S]*?\+[\d.,kM]+ XP/);
    clean(html);
  });

  it('goals: at most 3, dismissed id not rendered', () => {
    const rc = rateContextFor(fx.data, fx.live);
    const all = suggestedGoals(rc, { max: 3 });
    const html = renderWithApp(<DashboardPage syncGoals />, fx, { player: fx.live });
    expect((html.match(/class="dash-goal"/g) ?? []).length).toBeLessThanOrEqual(3);
    if (all.length) {
      const html2 = renderWithApp(<DashboardPage syncGoals initialDismissed={[all[0]!.id]} />, fx, { player: fx.live });
      expect(html2).toContain('reset dismissed');
      expect(html2).not.toContain(`Dismiss ${all[0]!.title}`);
      expect((html2.match(/class="dash-goal"/g) ?? []).length).toBeLessThanOrEqual(3);
      clean(html2);
    }
  });

  it('no player: import link', () => {
    const html = renderWithApp(<DashboardPage syncGoals />, fx, { player: null });
    expect(html).toContain('#/import');
    clean(html);
  });
});
