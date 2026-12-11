import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { fmtChance, fmtDropChance } from '../src/ui/pages/skill/loot/format.ts';
import { BellCurve } from '../src/ui/pages/skill/loot/LuckPanel.tsx';
import { LootTab } from '../src/ui/pages/skill/loot/LootTab.tsx';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';
import { luck } from '../src/engine/thieving-loot.ts';
import { renderToString } from 'preact-render-to-string';

const THIEVING = 'MelvorBase:Thieving';
const clean = (html: string) => expect(html).not.toMatch(/NaN|undefined|Infinity/);

describe('loot formatting', () => {
  it('formats chances', () => {
    expect(fmtChance(0)).toBe('0%');
    expect(fmtChance(0.0004)).toBe('<0.1%');
    expect(fmtChance(0.25)).toBe('25%');
    expect(fmtDropChance(0.00001)).toBe('<0.01%');
  });
  it('bell curve renders an SVG with the actual count marked', () => {
    const r = luck(0.04, 120, 9);
    const html = renderToString(<BellCurve curve={r.curve} mean={r.mean} actual={9} />);
    expect(html).toContain('<svg');
    expect(html).toContain('var(--accent)');
    clean(html);
  });
});

describe.skipIf(!fixturesAvailable())('Thieving Loot tab', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  for (const name of ['live', 'old'] as const) {
    describe(name, () => {
      const player = fx[name];
      it('overview lists targets and a hint', () => {
        const html = renderWithApp(<LootTab />, fx, { player });
        clean(html);
        expect(html).toContain('Best ever');
        expect(html).toContain('Death/h');
        expect(html).toContain('Citizen');
        expect(html).toContain('right below it');
        expect(html).not.toContain('loot-detail-row');
      });
      it('detail sections', () => {
        const html = renderWithApp(<LootTab initialSelected="MelvorBase:Citizen" />, fx, { player });
        clean(html);
        for (const s of ['Drops', 'Survival', 'Stealth', 'Chance per success', 'First drop · 90 %']) expect(html).toContain(s);
        expect(html).not.toContain('Luck check');
        expect(html).toContain('Death chance per hour');
        // The detail sits in the row right after Citizen, not below the whole table.
        const row = html.indexOf('loot-detail-row');
        expect(row).toBeGreaterThan(html.indexOf('Citizen'));
        expect(html.indexOf('</tr>', html.indexOf('Citizen'))).toBeLessThan(row);
        expect(html.slice(html.indexOf('</tr>', html.indexOf('Citizen')) + 5, row)).toMatch(/^<tr[^>]*$/);
      });
      it('drop table carries the luck columns when the save has a history', () => {
        const id = 'MelvorBase:Citizen';
        const html = renderWithApp(<LootTab initialSelected={id} />, fx, { player });
        clean(html);
        if (player.thievingHistory?.[id]) {
          expect(html).toContain('successful steals');
          expect(html).toContain('Players with fewer · same · more');
          expect(html).toContain('loot-stand');
        } else expect(html).toContain('No loot history in this save for this target');
      });
      it('a picked drop shows its distribution below the table', () => {
        const id = 'MelvorBase:Citizen';
        if (!player.thievingHistory?.[id]) return;
        const html = renderWithApp(<LootTab initialSelected={id} initialDrop="MelvorBase:GoldPieces" />, fx, { player });
        clean(html);
        expect(html).toContain('loot-bell');
        expect(html).toContain('of players would have fewer');
      });
      it('every target renders its detail', () => {
        const ids = Object.keys(player.thievingHistory ?? {});
        for (const id of ids) {
          const html = renderWithApp(<LootTab initialSelected={id} />, fx, { player });
          clean(html);
          expect(html).toContain('Players with fewer · same · more');
        }
      });
    });
  }
  it('skill page shows the Loot tab for thieving only', () => {
    const t = renderWithApp(<SkillPage skillId={THIEVING} />, fx);
    expect(t).toContain('>Loot<');
    const s = renderWithApp(<SkillPage skillId="MelvorBase:Smithing" />, fx);
    expect(s).not.toContain('>Loot<');
    const l = renderWithApp(<SkillPage skillId={THIEVING} initialTab="loot" />, fx);
    expect(l).toContain('Best now');
  });
});
