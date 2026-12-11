import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { xpForLevel } from '../src/game/experience.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { HOUR_MS } from '../src/engine/rates/common.ts';
import { forecastActions } from '../src/engine/forecast.ts';
import { progressSince } from '../src/engine/progress.ts';
import { skillGrid } from '../src/engine/skill-grid.ts';

const DATA_PATH = 'public/data/game-data.json';
const LIVE = 'saves/live-smithing.sav';
const OLD = 'saves/my-save.txt';
const SMITH = 'MelvorBase:Smithing';

const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}

const ready = [DATA_PATH, LIVE, OLD].every(existsSync);
const data: GameData | null = ready ? await loadGameDataFromFile(DATA_PATH) : null;

describe.skipIf(!ready)('dashboard engines', async () => {
  if (!ready) return; // skipped suites are still collected; don't load fixtures
  const live = await loadPlayer(LIVE);
  const old = await loadPlayer(OLD);
  const rc = createRateContext(data!, live);

  it('forecast: SteelShield run-out equals bank coverage', () => {
    const t0 = performance.now();
    const f = forecastActions(rc, { now: live.meta.timestamp + 60_000 });
    const ms = performance.now() - t0;
    expect(f.emptyReason).toBeNull();
    expect(f.actions).toHaveLength(1);
    const a = f.actions[0]!;
    const row = computeSkillRates(rc, SMITH).rows.find((r) => r.actionId === 'MelvorBase:SteelShield')!;
    expect(a.rate?.actionId).toBe('MelvorBase:SteelShield');
    expect(a.runsForMs).toBeCloseTo(row.bank.runsForMs, 3);
    expect(a.limitingInput).toBe(row.bank.limitingItem);
    expect(a.runsOutAt).toBeCloseTo(live.meta.timestamp + row.bank.runsForMs, 0);
    expect(a.inputs.filter((i) => i.limiting)).toHaveLength(1);
    expect(a.status).toBe('running');
    expect(ms).toBeLessThan(300);
    console.log('forecast ms', ms.toFixed(1), 'runs for h', (a.runsForMs / HOUR_MS).toFixed(2), 'limiting', a.limitingInput, a.statusText);
  });

  it('forecast: level-up math is consistent', () => {
    const a = forecastActions(rc, { now: live.meta.timestamp }).actions[0]!;
    const r = a.byRunout;
    const sm = r.xp.find((x) => x.skill === SMITH)!;
    // XP by run-out = total XP of the bank coverage
    expect(sm.xp).toBeCloseTo(a.rate!.bank.totalXp, 3);
    const start = live.skills[SMITH]!.xp;
    expect(sm.levelBefore).toBe(live.skills[SMITH]!.level);
    // hand check: level reached = highest L (<=99) with xpForLevel(L) <= start + gained
    let L = 1;
    while (L < 99 && xpForLevel(L + 1) <= start + sm.xp) L++;
    expect(sm.levelAfter).toBe(L);
    const ups = r.levelUps.filter((u) => u.skill === SMITH);
    expect(ups.length).toBe(L - sm.levelBefore);
    for (const u of ups) {
      expect(u.level).toBeLessThanOrEqual(99);
      expect(u.atMs).toBeGreaterThan(0);
      expect(u.atMs).toBeLessThanOrEqual(a.runsForMs + 1);
      // at the level-up time the XP equals the level threshold
      expect(start + (u.atMs / HOUR_MS) * a.xpPerHour).toBeCloseTo(xpForLevel(u.level), 3);
    }
  });

  it('forecast: stale save (now = +3 days) is likely stopped', () => {
    const f = forecastActions(rc, { now: live.meta.timestamp + 72 * HOUR_MS });
    const a = f.actions[0]!;
    if (a.runsForMs >= 72 * HOUR_MS) return; // fixture bank lasts longer than 3 days
    expect(a.status).toBe('likely-stopped');
    expect(a.stoppedAt).toBeCloseTo(live.meta.timestamp + a.runsForMs, 0);
    expect(a.stoppedAgoMs).toBeCloseTo(72 * HOUR_MS - a.runsForMs, 0);
    expect(a.statusText).toMatch(/^likely stopped ~.* ago$/);
    expect(a.sinceSave.durationMs).toBeCloseTo(a.runsForMs, 3);
  });

  it('forecast: save string without action returns empty + reason', async () => {
    const f = forecastActions(createRateContext(data!, old));
    expect(f.actions).toEqual([]);
    expect(f.emptyReason).toMatch(/no running action/);
  });

  it('progress: my-save -> live-smithing', () => {
    const t0 = performance.now();
    const p = progressSince(data!, old, live);
    const ms = performance.now() - t0;
    expect(p.elapsedMs).toBe(live.meta.timestamp - old.meta.timestamp);
    expect(p.elapsedMs).toBeGreaterThan(0);
    expect(p.notes).toEqual([]);
    const negative = p.skills.filter((s) => s.xpGained < 0);
    expect(negative.length).toBeLessThanOrEqual(Math.floor(p.skills.length / 2));
    expect(p.goldDelta).toBe(live.gold - old.gold);
    expect(p.itemsByQuantity.length).toBeLessThanOrEqual(10);
    console.log('progress ms', ms.toFixed(1), 'elapsed min', (p.elapsedMs / 60000).toFixed(1), 'xp', p.totalXpGained,
      'gold', p.goldDelta, 'levels', p.totalLevelsGained, 'mastery tasks', p.masteryTasksCompleted.length,
      'top item', p.itemsByValue[0]?.name, p.itemsByValue[0]?.delta);
    // reversed order is flagged
    expect(progressSince(data!, live, old).notes.join()).toMatch(/newer/);
  });

  it('skill grid: every skill, fractions in [0,1]', () => {
    const t0 = performance.now();
    const grid = skillGrid(data!, live);
    const ms = performance.now() - t0;
    expect(grid.map((t) => t.id)).toEqual(data!.skills.map((s) => s.id));
    for (const t of grid) {
      expect(t.fraction).toBeGreaterThanOrEqual(0);
      expect(t.fraction).toBeLessThanOrEqual(1);
      if (t.mastery) {
        expect(t.mastery.fraction).toBeGreaterThanOrEqual(0);
        expect(t.mastery.fraction).toBeLessThanOrEqual(1);
        if (t.mastery.nextRankName) expect(t.mastery.pointsToNextRank).toBeGreaterThanOrEqual(0);
      }
    }
    const sm = grid.find((t) => t.id === SMITH)!;
    expect(sm.level).toBe(live.skills[SMITH]!.level);
    expect(sm.xpIntoLevel).toBeCloseTo(sm.xp - xpForLevel(sm.level), 6);
    expect(sm.mastery).not.toBeNull();
    expect(grid.some((t) => t.isCombat)).toBe(true);
    console.log('grid ms', ms.toFixed(1), 'smithing', sm.level, sm.fraction.toFixed(3), JSON.stringify(sm.mastery));
  });
});
