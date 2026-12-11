import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { SkillPage } from '../src/ui/pages/SkillPage.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { computeSkillRates } from '../src/engine/rates/index.ts';
import { fmtRate } from '../src/ui/format.ts';
import { cleanLabel, cleanValue, isNoise } from '../src/ui/pages/skill/RowDetail.tsx';

const SMITH = 'MelvorBase:Smithing';
const bad = (h: string) => expect(h).not.toMatch(/NaN|undefined|Infinity/);

describe.skipIf(!fixturesAvailable())('skill page', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  const rc = rateContextFor(fx.data, fx.live);
  const rates = computeSkillRates(rc, SMITH);
  const shield = rates.rows.find((r) => r.actionId === 'MelvorBase:SteelShield')!;

  it('XP tab: SteelShield row, locked rows dimmed and capped', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} />, fx);
    expect(h).toContain('Steel Shield');
    expect(h).toContain(fmtRate(shield.xpPerHour));
    const locked = h.match(/class="clickable locked/g) ?? [];
    expect(locked.length).toBeGreaterThan(0);
    expect(locked.length).toBeLessThanOrEqual(3);
    expect(h).toContain('Only what my bank can make');
    expect(h).not.toContain('Time per craft');
    bad(h);
  });

  it('bank filter ON shows runs for and total XP', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} initialBankOnly />, fx);
    expect(h).toContain('Runs for');
    expect(h).toContain('Total XP');
    expect(h).not.toContain('locked');
    bad(h);
  });

  it('row detail shows breakdown and inputs', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} initialSelected="MelvorBase:SteelShield" />, fx);
    const shown = shield.breakdown.filter((l) => !isNoise(l));
    expect(shown.length).toBeGreaterThan(3);
    for (const l of shown) expect(h).toContain(cleanLabel(l.label).replace(/&/g, '&amp;'));
    expect(h).not.toContain('ticks)');
    expect(h).toContain('Time per action');
    expect(h).toContain('Steel Bar');
    expect(h).toContain('Mastery tasks this advances');
    bad(h);
  });

  it('Gold tab shows gp/h', () => {
    const h = renderWithApp(<SkillPage skillId={SMITH} initialTab="gold" />, fx);
    expect(h).toContain('Net gold/h');
    expect(h).toMatch(/gp\/h|\/h/);
    bad(h);
  });

  it('other skills render cleanly', () => {
    for (const id of ['MelvorBase:Woodcutting', 'MelvorBase:Farming', 'MelvorBase:Ranching']) {
      for (const tab of ['xp', 'gold'] as const) {
        for (const player of [fx.live, fx.old]) {
          bad(renderWithApp(<SkillPage skillId={id} initialTab={tab} />, fx, { player }));
        }
      }
    }
  });

  it('combat shows the muted line; no save shows import link', () => {
    const h = renderWithApp(<SkillPage skillId="MelvorBase:Attack" />, fx);
    expect(h).toContain('Combat');
    expect(h).not.toContain('role="tablist"');
    expect(renderWithApp(<SkillPage skillId={SMITH} />, fx, { player: null })).toContain('Import');
  });
});

describe('row detail helpers', () => {
  it('reduces engine formulas to their result', () => {
    expect(cleanValue('floor(2000 x (1 - 0.050) - 100) = 1800 ms -> 1.80 s (108 ticks)')).toBe('1.80 s');
    expect(cleanValue('16% -> 4.429 ticks per craft')).toBe('16%');
    expect(cleanValue('3000 ms = 180 ticks = 3 s')).toBe('3 s');
    expect(cleanLabel('Cook time (floor, 60 Hz ticks)')).toBe('Cook time');
    expect(isNoise({ label: 'Interval % modifier', value: '0%' })).toBe(true);
  });
});
