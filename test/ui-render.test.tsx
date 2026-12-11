import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';

describe.skipIf(!fixturesAvailable())('render helper smoke', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  it('renders a page inside the fake app context', () => {
    const html = renderWithApp(<SkillPage skillId="MelvorBase:Smithing" />, fx);
    expect(html).toContain('Smithing');
  });
});
