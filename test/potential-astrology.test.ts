import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';
import { createRateContext } from '../src/engine/rates/index.ts';
import { missingBonuses } from '../src/engine/potential.ts';
import { requirementsStatus } from '../src/engine/rates/common.ts';

describe.skipIf(!fixturesAvailable())('astrology nodes in missing bonuses', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  const rc = createRateContext(fx.data, fx.live);
  const entries = Object.values(missingBonuses(rc, 'MelvorBase:Thieving').stats).flatMap((s) => s.missing);
  const astro = entries.filter((m) => m.kind === 'astrology');

  it('names the study requirement for constellations that cannot be studied, knowledge otherwise', () => {
    expect(astro.length).toBeGreaterThan(0);
    for (const c of fx.data.recipes.astrology.constellations) {
      const mine = astro.filter((m) => m.label.startsWith(`${c.name} `));
      if (!mine.length) continue;
      const open = requirementsStatus(rc, [...(c.requirements ?? []), ...(c.secondaryRequirements ?? [])]).unlocked;
      // eslint-disable-next-line no-console
      console.log(c.name, open ? 'open' : 'locked', mine.map((m) => `${m.label} [${m.requirement}]`));
      for (const m of mine) {
        if (open) expect(m.requirement).not.toMatch(/Astrology level/);
        else {
          expect(m.requirement).toMatch(/Astrology level/);
          expect(m.requirement).not.toMatch(/knowledge|minor nodes/);
        }
      }
    }
  });
});
