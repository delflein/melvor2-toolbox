import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { fmtStat } from '../src/ui/pages/skill/improve/format.ts';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { computeSkillRates as skillRates } from '../src/engine/rates/index.ts';
import { ImproveTab } from '../src/ui/pages/skill/ImproveTab.tsx';

const SMITHING = 'MelvorBase:Smithing';
const clean = (html: string) => {
  expect(html).not.toMatch(/NaN|undefined|Infinity/);
};

describe.skipIf(!fixturesAvailable())('Improve tab', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  for (const name of ['live', 'old'] as const) {
    describe(name, () => {
      const player = fx[name];
      const html = renderWithApp(<ImproveTab skillId={SMITHING} />, fx, { player });
      it('smithing sections', () => {
        clean(html);
        expect(html).toContain('Bonus breakdown');
        expect(html).toContain('Hobforge Gloves');
        expect(html).toContain('Best XP/h');
        expect(html).toContain('Obtainable upgrades');
        expect(html).toContain('Gear check');
      });
      it('upgrades with tongs and thieving how-to', () => {
        expect(html).toContain("Blacksmith's Tongs");
        expect(html).toMatch(/\+\d+(\.\d+)?%/);
        expect(html).toMatch(/thieving/i);
      });
      it('gloves slot is best owned equipped', () => {
        expect(html).toContain('best owned equipped');
      });
      it('collapsed: max possible next to totals, no missing block yet', () => {
        expect(html).toMatch(/improve-stat-max[^>]*>max [+-]/);
        expect(html).not.toContain('improve-miss');
      });
      it('expanded: missing block greyed with requirement text', () => {
        const open = renderWithApp(<ImproveTab skillId={SMITHING} initial={{ stats: 'all' }} />, fx, { player });
        clean(open);
        expect(open).toContain('Missing');
        expect(open).toContain('improve-miss');
        expect(open).toContain('guild points');
        expect(open).toContain('Apprentice Smith');
        expect(open).toMatch(/Smithing level \d+/);
        // slot groups collapsed: one line per slot with a 'more' hint
        expect(open).toMatch(/Smithing Potion:/);
        expect(open).toMatch(/\+\d+ more/);
      });
      it('slot sub-expansion lists every item of the slot', () => {
        const collapsed = renderWithApp(<ImproveTab skillId={SMITHING} initial={{ stats: 'all' }} />, fx, { player });
        const sub = renderWithApp(<ImproveTab skillId={SMITHING} initial={{ stats: 'all', slots: true }} />, fx, { player });
        clean(sub);
        expect(sub).toContain('improve-miss-sub');
        expect(collapsed).not.toContain('improve-miss-sub');
        expect(sub).toContain('Smithing Gloves II');
        expect(sub.length).toBeGreaterThan(collapsed.length);
      });
      it('other skills render expanded without junk', () => {
        for (const id of ['MelvorBase:Woodcutting', 'MelvorBase:Fishing', 'MelvorBase:Agility']) {
          clean(renderWithApp(<ImproveTab skillId={id} initial={{ stats: 'all', slots: true }} />, fx, { player }));
        }
      });
      it('combat / unsupported / empty render gracefully', () => {
        for (const id of ['MelvorBase:Attack', 'MelvorBase:Hitpoints', 'MelvorBase:Township', 'MelvorBase:Nope']) {
          clean(renderWithApp(<ImproveTab skillId={id} />, fx, { player }));
        }
      });
    });
  }
  it('no save', () => {
    const html = renderWithApp(<ImproveTab skillId={SMITHING} />, fx, { player: null });
    clean(html);
    expect(html).toContain('No save loaded');
  });
  it('empty upgrades line', () => {
    let found = false;
    for (const id of fx.data.skills.map((s) => s.id)) {
      const html = renderWithApp(<ImproveTab skillId={id} />, fx);
      clean(html);
      if (html.includes('No upgrade obtainable right now')) found = true;
    }
    expect(found).toBe(true);
  });
});

describe('fmtStat units', () => {
  it('fractions become percents, flat intervals ms', () => {
    expect(fmtStat('Skip step chance', 0.16)).toBe('+16%');
    expect(fmtStat('XP %', 0.06)).toBe('+6%');
    expect(fmtStat('Flat interval (ms)', -100)).toBe('-100 ms');
    expect(fmtStat('Flat steps', 2)).toBe('+2');
    expect(fmtStat('x', -100, { type: 'MelvorBase:ArtisanAction', name: 'FlatInterval' })).toBe('-100 ms');
    expect(fmtStat('x', 0.08, { type: 'MelvorBase:ArtisanAction', name: 'DoublingChance' })).toBe('+8%');
  });
  it.skipIf(!fixturesAvailable())('uses the real engine totals', async () => {
    const fx = (await loadFixtures())!;
    const rc = rateContextFor(fx.data, fx.live)!;
    const sm = skillRates(rc, SMITHING).skillBonuses['Skip step chance']!;
    expect(sm.total).toBeLessThan(1);
    expect(fmtStat('Skip step chance', sm.total)).toBe(`+${+(sm.total * 100).toFixed(2)}%`);
    const cr = skillRates(rc, 'MelvorBase:Crafting').skillBonuses['Flat interval (ms)']!;
    expect(fmtStat('Flat interval (ms)', cr.total)).toMatch(/ ms$/);
  });
});
