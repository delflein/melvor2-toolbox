import { describe, expect, it } from 'vitest';
import { fixturesAvailable, loadFixtures, renderWithApp } from './helpers/render.tsx';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { computeMastery } from '../src/engine/mastery.ts';
import { MasteryTab } from '../src/ui/pages/skill/MasteryTab.tsx';
import { chainRows } from '../src/ui/pages/skill/mastery/logic.ts';

const SKILLS = ['MelvorBase:Smithing', 'MelvorBase:Runecrafting', 'MelvorBase:Woodcutting'];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const clean = (html: string) => {
  expect(html).not.toMatch(/NaN|undefined|Infinity|∞/);
};

describe.skipIf(!fixturesAvailable())('mastery tab render', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  for (const [fname, player] of [['live', fx.live], ['old', fx.old]] as const) {
    const rc = rateContextFor(fx.data, player);
    for (const skill of SKILLS) {
      describe(`${fname} ${skill}`, () => {
        const render = (props: Record<string, unknown> = {}) => renderWithApp(<MasteryTab skillId={skill} {...props} />, fx, { player });
        const view = computeMastery(rc, skill)!;
        it('header shows next rank and points needed', () => {
          const html = render();
          clean(html);
          const nr = view.header.nextRank;
          if (nr) {
            expect(html).toContain(esc(nr.name));
            expect(html).toContain(`>${nr.missing.toLocaleString('en-US')}<`);
          } else expect(html).toContain('Top rank reached');
        });
        it('craft combos section lists crafts that push several tasks', () => {
          const html = render();
          clean(html);
          if (view.combos.length === 0) {
            expect(html).not.toContain('One craft, several tasks');
            return;
          }
          expect(html).toContain('One craft, several tasks');
          expect(html).toContain(esc(view.combos[0]!.rowName));
          expect(html).toContain('less time');
        });
        for (const sort of ['time', 'pph', 'done'] as const) {
          it(`sort ${sort}: first task is the engine-derived one`, () => {
            const { rows } = chainRows(view, sort);
            const html = render({ initialSort: sort });
            clean(html);
            if (rows.length === 0) return;
            const first = rows[0]!;
            const pool = rows.some((r) => !r.est.locked && !r.infeasible) ? rows.filter((r) => !r.est.locked && !r.infeasible) : rows;
            const best = pool.reduce((m, r) => {
              const k = (x: typeof r) => (sort === 'time' ? x.est.hoursToFinish : sort === 'pph' ? -x.est.pointsPerHour : -x.task.fraction);
              return k(r) < k(m) ? r : m;
            });
            const kf = sort === 'time' ? first.est.hoursToFinish : sort === 'pph' ? -first.est.pointsPerHour : -first.task.fraction;
            const kb = sort === 'time' ? best.est.hoursToFinish : sort === 'pph' ? -best.est.pointsPerHour : -best.task.fraction;
            expect(kf).toBe(kb);
            const names = [...html.matchAll(/class="mastery-row-head"[^>]*>.*?<span>([^<]*)</g)].map((m) => m[1]);
            expect(names[0]).toBe(esc(first.task.name));
            expect(names.length).toBe(rows.length);
          });
        }
        it('bank-only state renders', () => {
          const html = render({ initialBankOnly: true });
          clean(html);
          const bv = computeMastery(rc, skill, { bankOnly: true })!;
          const { rows } = chainRows(bv, 'time');
          expect((html.match(/class="mastery-row-head"/g) ?? []).length).toBe(rows.length);
          if (rows.some((r) => r.infeasible && !r.est.locked)) expect(html).toContain('if available');
        });
        it('expanded chain shows later tiers', () => {
          const { rows } = chainRows(view, 'time');
          const multi = rows.find((r) => r.chain.tiers.length > 1);
          if (!multi) return;
          const html = render({ openChains: [multi.chain.id] });
          clean(html);
          expect(html).toContain('mastery-tiers');
          for (const t of multi.chain.tiers) expect(html).toContain(esc(t.name));
        });
        it('expanded task lists the other chains its craft also advances', () => {
          const { rows } = chainRows(view, 'time');
          const chainOf = new Map(view.chains.flatMap((c) => c.tiers.map((t) => [t.id, c.id] as const)));
          const r = rows.find((x) => !x.est.locked && (view.rowTasks[x.est.rowId] ?? []).some((a) => !x.chain.tiers.some((t) => t.id === a.taskId)));
          if (!r) return;
          const others = view.rowTasks[r.est.rowId]!.filter((a) => !r.chain.tiers.some((t) => t.id === a.taskId));
          const chains = new Set(others.map((a) => chainOf.get(a.taskId) ?? a.taskId));
          const html = render({ openChains: [r.chain.id] });
          clean(html);
          expect(html).toContain(`also advances ${chains.size} other task chain`);
          expect(html).toContain(`${esc(r.est.rowName)} also advances`);
          expect(html.split('mastery-also-row').length - 1).toBe(chains.size);
        });
      });
    }
  }
  it('no save', () => {
    const html = renderWithApp(<MasteryTab skillId={SKILLS[0]!} />, fx, { player: null });
    expect(html).toContain('No save loaded');
  });
  it('skill without a guild', () => {
    const html = renderWithApp(<MasteryTab skillId="MelvorBase:NoSuchSkill" />, fx);
    expect(html).toContain('no Mastery Guild');
  });
});

describe.skipIf(!fixturesAvailable())('cheapest path render', async () => {
  if (!fixturesAvailable()) return;
  const fx = (await loadFixtures())!;
  const rc = rateContextFor(fx.data, fx.live);
  for (const skill of ['MelvorBase:Thieving', 'MelvorBase:Woodcutting']) {
    it(`${skill}: one block per action, random drops with a range`, () => {
      const path = computeMastery(rc, skill)!.header.path!;
      const html = renderWithApp(<MasteryTab skillId={skill} />, fx, { player: fx.live });
      clean(html);
      for (const l of path.legs) expect(html).toContain(esc(l.rowName));
      expect(html.match(/class="mastery-leg"/g)?.length).toBe(path.legs.length);
      if (path.spread) {
        expect(html).toContain('Drops are random');
        expect(html).toContain('class="mastery-range"');
      }
      if (path.oneByOneHours > path.totalHours * 1.02) expect(html).toContain('One task at a time instead');
    });
  }
});
