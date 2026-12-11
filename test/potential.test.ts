import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';
import { createRateContext } from '../src/engine/rates/index.ts';
import { baseRates } from '../src/engine/upgrades.ts';
import { getStatDef } from '../src/engine/modifiers.ts';
import { missingBonuses } from '../src/engine/potential.ts';

const SMITHING = 'MelvorBase:Smithing';
const SKILLS = [SMITHING, 'MelvorBase:Woodcutting', 'MelvorBase:Fishing'];

describe.skipIf(!fixturesAvailable())('missing bonuses (potential)', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  for (const name of ['live', 'old'] as const) {
    describe(name, () => {
      const rc = createRateContext(fx.data, fx[name]);
      const activeIds = new Set(rc.engine.sources.map((s) => s.id));
      const timings: Record<string, number> = {};
      const pots = Object.fromEntries(SKILLS.map((s) => {
        const t0 = performance.now();
        const p = missingBonuses(rc, s);
        timings[s] = performance.now() - t0;
        return [s, p];
      }));

      it('timings (cold, per skill) < 100 ms', () => {
        // eslint-disable-next-line no-console
        console.log(`potential timings ${name}:`, Object.entries(timings).map(([k, v]) => `${k.replace(/^.*:/, '')} ${v.toFixed(1)}ms`).join(', '));
        for (const v of Object.values(timings)) expect(v).toBeLessThan(100);
        const t0 = performance.now();
        missingBonuses(rc, SMITHING);
        expect(performance.now() - t0).toBeLessThan(1);
      });

      it('smithing: guild ranks with guild points requirement, e.g. XP %', () => {
        const xp = pots[SMITHING]!.stats['XP %']!;
        // eslint-disable-next-line no-console
        console.log(name, 'smithing XP %', xp.total, '->', xp.maxPossible, xp.missing.map((m) => `${m.kind}:${m.label}=${m.value} [${m.requirement}]`));
        const ranks = xp.missing.filter((m) => m.kind === 'mastery-rank');
        if (ranks.length) {
          expect(ranks.some((r) => /guild points/.test(r.requirement))).toBe(true);
          expect(ranks.some((r) => Math.abs(r.value - 0.1) < 1e-9)).toBe(true);
        }
      });

      it('smithing toolbelt slot lists several items, best first', () => {
        const stats = Object.values(pots[SMITHING]!.stats);
        const groups = stats.flatMap((s) => s.slots);
        // eslint-disable-next-line no-console
        console.log(name, 'smithing slot groups', groups.map((g) => `${g.slot.name}:${g.all.length}`).join(' '));
        expect(groups.length).toBeGreaterThan(0);
        const multi = groups.find((g) => g.all.length >= 2);
        expect(multi).toBeTruthy();
        const st = stats.find((s) => s.slots.includes(multi!))!;
        const neg = getStatDef(st.statRef!)?.kind === 'Negative';
        const ben = (v: number) => (neg ? -v : v);
        expect(multi!.best).toBe(multi!.all[0]);
        for (let i = 1; i < multi!.all.length; i++) expect(ben(multi!.all[i - 1]!.value)).toBeGreaterThanOrEqual(ben(multi!.all[i]!.value));
        for (const e of multi!.all) { expect(e.slot?.id).toBe(multi!.slot.id); expect(e.requirement.length).toBeGreaterThan(0); }
      });

      it('maxPossible is at least the total (in benefit terms); no active source is listed', () => {
        for (const skill of SKILLS) {
          for (const st of Object.values(pots[skill]!.stats)) {
            const neg = st.statRef && getStatDef(st.statRef)?.kind === 'Negative';
            const d = st.maxPossible - st.total;
            expect(neg ? -d : d).toBeGreaterThanOrEqual(-1e-9);
            for (const e of [...st.missing, ...st.slots.flatMap((g) => g.all)]) {
              expect(activeIds.has(e.id)).toBe(false);
              expect(Number.isFinite(e.value) && e.value !== 0).toBe(true);
              expect(e.requirement).toBeTruthy();
            }
            expect(Number.isFinite(st.maxPossible)).toBe(true);
          }
        }
      });

      it('totals match the rate engine', () => {
        const rates = baseRates(rc, SMITHING).rates;
        for (const [k, st] of Object.entries(rates.skillBonuses)) expect(pots[SMITHING]!.stats[k]!.total).toBe(st.total);
      });
    });
  }
});
