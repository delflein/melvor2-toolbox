import { afterEach, describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { clearViewState, getViewState, setViewState } from '../src/ui/state/viewState.ts';
import { LootTab } from '../src/ui/pages/skill/loot/LootTab.tsx';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';

afterEach(() => clearViewState());

describe('view state', () => {
  it('stores and clears values', () => {
    setViewState('a', { x: 1 });
    expect(getViewState('a')).toEqual({ x: 1 });
    setViewState('a', undefined);
    expect(getViewState('a')).toBeUndefined();
  });
});

describe.skipIf(!fixturesAvailable())('pages reopen where the user left them', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  it('Loot tab: the remembered target opens its detail', () => {
    expect(renderWithApp(<LootTab />, fx)).not.toContain('loot-detail-row');
    setViewState('skill:MelvorBase:Thieving:loot:selected', 'MelvorBase:Citizen');
    expect(renderWithApp(<LootTab />, fx)).toContain('loot-detail-row');
  });
  it('skill page: remembered tab and selected row', () => {
    const skill = 'MelvorBase:Smithing';
    const row = computeSkillRates(createRateContext(fx.data, fx.live), skill).rows.find((r) => r.unlocked)!;
    setViewState(`skill:${skill}:tab`, 'gold');
    setViewState(`skill:${skill}:selected`, row.actionId);
    const html = renderWithApp(<SkillPage skillId={skill} />, fx);
    expect(html).toContain('skillpage-detail');
    expect(html).toMatch(/aria-selected="true"[^>]*>Gold/);
  });
  it('explicit values (route / test hooks) win over remembered ones', () => {
    setViewState('skill:MelvorBase:Smithing:tab', 'gold');
    const html = renderWithApp(<SkillPage skillId="MelvorBase:Smithing" initialTab="improve" />, fx);
    expect(html).toMatch(/aria-selected="true"[^>]*>Improve/);
  });
});
