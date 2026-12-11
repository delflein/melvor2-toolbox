import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { SearchBox, SearchResults, groupResults } from '../src/ui/components/SearchBox.tsx';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { buildSearchIndex, search } from '../src/engine/search.ts';

const SMITH = 'MelvorBase:Smithing';
const bad = (h: string) => expect(h).not.toMatch(/NaN|undefined|Infinity/);

describe.skipIf(!fixturesAvailable())('search UI', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const rc = rateContextFor(fx.data, fx.live);
  const index = buildSearchIndex(rc);

  it('results state: groups, hints, links', () => {
    const results = groupResults(search(index, 'steel', { limit: 12 }));
    const h = renderWithApp(<SearchResults results={results} query="steel" hasPlayer active={0} />, fx);
    expect(h).toContain('Items');
    expect(h).toContain('Actions');
    expect(h).toContain('Steel Bar');
    expect(h).toContain('Smithing · lvl');
    expect(h).toContain('#/item/');
    bad(h);
  });

  it('empty and no-save states', () => {
    expect(renderWithApp(<SearchResults results={[]} query="zzz" hasPlayer />, fx)).toContain('No matches');
    expect(renderWithApp(<SearchResults results={[]} query="x" hasPlayer={false} />, fx)).toContain('Import a save to search');
  });

  it('search box renders with placeholder', () => {
    const h = renderWithApp(<SearchBox />, fx);
    expect(h).toContain('Search items and actions  (Ctrl+K)');
    bad(h);
  });

  it('skill page query shows SteelShield and locked rows beyond the limit', () => {
    const base = renderWithApp(<SkillPage skillId={SMITH} />, fx);
    const h = renderWithApp(<SkillPage skillId={SMITH} initialQuery="steel" />, fx);
    expect(h).toContain('Steel Shield');
    const lockedBase = (base.match(/class="clickable locked/g) ?? []).length;
    const locked = (h.match(/class="clickable locked/g) ?? []).length;
    expect(locked).toBeGreaterThan(lockedBase);
    bad(h);
  });

  it('query with no hits shows one muted line', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} initialQuery="zzzzqq" />, fx);
    expect(h).toContain('No actions match');
    bad(h);
  });

  it('actionId opens the row detail', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} actionId="MelvorBase:SteelShield" />, fx);
    expect(h).toContain('Mastery tasks this advances');
    expect(h).toContain('id="skillrow-MelvorBase:SteelShield"');
    bad(h);
  });
});
