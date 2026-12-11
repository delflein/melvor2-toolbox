import { describe, expect, it } from 'vitest';
import { applyPlan, planSnapshot, WATCH_REPLACE_WINDOW_MS as W, HISTORY_LIMIT } from '../src/ui/state/history.ts';
import { createQueue } from '../src/ui/state/queue.ts';
import { parseHash } from '../src/ui/state/router.ts';

describe('planSnapshot', () => {
  it('skips duplicates', () => {
    expect(planSnapshot([1, 2], 2, 'manual').kind).toBe('skip');
  });
  it('manual always appends', () => {
    const p = planSnapshot([1000], 2000, 'manual');
    expect(p).toMatchObject({ kind: 'add', timestamps: [1000, 2000], removed: [], isLatest: true });
  });
  it('watch replaces the newest within the window', () => {
    const p = planSnapshot([0, 10_000], 20_000, 'watch');
    expect(p).toMatchObject({ kind: 'add', timestamps: [0, 20_000], removed: [10_000] });
  });
  it('watch appends once the newest is old enough, keeping previous kept snapshot', () => {
    const p = planSnapshot([0], W, 'watch');
    expect(p).toMatchObject({ kind: 'add', timestamps: [0, W], removed: [] });
  });
  it('watch appends into an empty history', () => {
    expect(planSnapshot([], 5, 'watch')).toMatchObject({ timestamps: [5], removed: [] });
  });
  it('caps at the limit and reports evictions', () => {
    const ts = Array.from({ length: HISTORY_LIMIT }, (_, i) => i * W * 2);
    const p = planSnapshot(ts, HISTORY_LIMIT * W * 2, 'manual');
    if (p.kind !== 'add') throw new Error();
    expect(p.timestamps).toHaveLength(HISTORY_LIMIT);
    expect(p.removed).toEqual([0]);
  });
  it('applyPlan mirrors the plan in memory', () => {
    const mk = (t: number) => ({ meta: { timestamp: t } });
    const hist = [mk(0), mk(10)];
    const plan = planSnapshot([0, 10], 20, 'watch');
    expect(applyPlan(hist, mk(20), plan).map((h) => h.meta.timestamp)).toEqual([0, 20]);
  });
});

describe('createQueue', () => {
  it('runs tasks serially and survives failures', async () => {
    const q = createQueue();
    const log: string[] = [];
    const a = q.run(async () => {
      log.push('a1');
      await new Promise((r) => setTimeout(r, 20));
      log.push('a2');
    });
    const b = q.run(async () => {
      log.push('b');
      throw new Error('x');
    });
    const c = q.run(async () => {
      log.push('c');
      return 3;
    });
    expect(q.pending).toBe(3);
    await a;
    await expect(b).rejects.toThrow('x');
    expect(await c).toBe(3);
    expect(log).toEqual(['a1', 'a2', 'b', 'c']);
    await Promise.resolve();
    expect(q.pending).toBe(0);
  });
});

describe('parseHash', () => {
  it('parses routes', () => {
    expect(parseHash('')).toEqual({ name: 'dashboard' });
    expect(parseHash('#/skill/melvorD:Woodcutting')).toEqual({ name: 'skill', skillId: 'melvorD:Woodcutting' });
    expect(parseHash('#/skill/a%3Ab')).toEqual({ name: 'skill', skillId: 'a:b' });
  });
  it('malformed escapes give notfound instead of throwing', () => {
    expect(parseHash('#/skill/%')).toEqual({ name: 'notfound', path: '/skill/%' });
  });
});
