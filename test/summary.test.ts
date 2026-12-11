import { describe, expect, it } from 'vitest';
import { decodeSummary, encodeSummary, summarize } from '../src/engine/summary.ts';
import { rateContextFor } from '../src/ui/state/engine.ts';
import { fixturesAvailable, loadFixtures } from './helpers/render.tsx';

describe.skipIf(!fixturesAvailable())('summary', async () => {
  if (!fixturesAvailable()) return; // skipped suites are still collected; don't load fixtures
  const fx = (await loadFixtures())!;
  for (const [label, player] of [['live', fx.live], ['old', fx.old]] as const) {
    it(`round-trips ${label}`, async () => {
      const full = summarize(fx.data, player, rateContextFor(fx.data, player));
      const bare = summarize(fx.data, player);
      const link = await encodeSummary(full);
      const bareLink = await encodeSummary(bare);
      console.log(`[summary] ${label}: full link ${link.length} chars, without rates/bank ${bareLink.length} chars`);
      expect(link.length).toBeLessThan(4000);
      expect(await decodeSummary(link)).toEqual(JSON.parse(JSON.stringify(full)));
      expect(await decodeSummary(bareLink)).toEqual(JSON.parse(JSON.stringify(bare)));
      expect(full.bankValue).toBeGreaterThanOrEqual(full.gold);
      expect(JSON.stringify(full)).not.toMatch(/NaN|undefined/);
    });
  }
  it('rejects garbage', async () => {
    await expect(decodeSummary('not a payload!')).rejects.toThrow(/Invalid snapshot link/);
    await expect(decodeSummary('AAAA')).rejects.toThrow(/Invalid snapshot link/);
    await expect(decodeSummary('')).rejects.toThrow(/Invalid snapshot link/);
    const other = await encodeSummary({ ...summarize(fx.data, fx.live), v: 99 });
    await expect(decodeSummary(other)).rejects.toThrow(/version/);
  });
});
