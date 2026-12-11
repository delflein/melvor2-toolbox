/**
 * Mining rate engine. Mirrors MiningActionComponent.ActionTimerFiredHandler + MiningActionStats.
 *
 * There is no rock HP or respawn in this game version. Every timer tick ("hit", interval =
 * floor((base + flat) * (1 + percent)), quantized to 60 Hz ticks):
 *   - on-hit items, the stone item and the essence items each roll their chance (qty doubled by DoublingChance)
 *   - with probability p (= clamp(baseProductChance * (1 + PercentIncreaseRockBreakChance))) the rock "breaks early"
 *     and yields; otherwise progress += p and the rock yields once progress >= 0.9999. After a yield progress is
 *     reset to FlatMinimumProspecting.
 *   - a yield gives product (ProductQuantity, +1 with AdditionalProductQuantityChance, x2 with DoublingChance,
 *     x3 with ShatterChance which also doubles the XP), XP, and a bar with BarItemChance.
 * An "action" here is one yield.
 */
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { clamp01, finishRow, fmtMs, fmtPct, itemName, quantizeMs, requirementsStatus, type RateContext } from './common.ts';

const MN = 'MelvorBase:MiningAction';
const XP = 'MelvorBase:Experience';
const st = (name: string) => ({ type: MN, name });

/** MiningActionComponent.Config.StoneItems / EssenceItems (entity config, not part of game-data.json). */
export const STONE_ITEMS = ['MelvorBase:Stone'];
export const ESSENCE_ITEMS = ['MelvorBase:RuneEssence', 'MelvorBase:PureEssence'];

/** Expected hits per yield: a rock that yields early with chance p per hit, otherwise when progress reaches 0.9999. */
export function expectedHitsPerYield(p: number, minProgress: number): number {
  if (p >= 1) return 1;
  if (p <= 0) return Infinity;
  let progress = minProgress;
  let survive = 1;
  let hits = 0;
  for (let i = 0; i < 100000; i++) {
    hits += survive; // this hit happens
    if (progress + p >= 0.9999) break; // yields at this hit for sure (early break or progress complete)
    survive *= 1 - p;
    progress += p;
  }
  return hits;
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { data, ix, engine } = rc;
  const rocks = data.recipes.mining.filter((r) => !r.skill || r.skill === skill);
  const rows: ActionRate[] = [];

  for (const rock of rocks) {
    const ctx = engine.ctx('MiningAction', { skill, recipe: rock.id });
    const stats: Record<string, StatTotal> = {};
    const g = (name: string) => (stats[name] = engine.stat(st(name), ctx));

    const intervalMs = Math.max(0, Math.floor((rock.baseInterval + g('FlatInterval').total) * (1 + g('PercentInterval').total)));
    const hitMs = quantizeMs(intervalMs);
    const p = Math.min(1, Math.max(0, rock.baseProductChance * (1 + g('PercentIncreaseRockBreakChance').total)));
    const minProgress = g('FlatMinimumProspecting').total;
    const hitsPerYield = expectedHitsPerYield(p, minProgress);
    const doubling = clamp01(g('DoublingChance').total);
    const extraQty = clamp01(g('AdditionalProductQuantityChance').total);
    const shatter = clamp01(g('ShatterChance').total);
    const bar = clamp01(g('BarItemChance').total);
    const stone = clamp01(g('StoneItemChance').total);
    const essence = clamp01(g('EssenceItemChance').total);
    g('FlatProductQuantity');

    const out = new Map<string, number>();
    const add = (item: string, q: number) => { if (q > 0) out.set(item, (out.get(item) ?? 0) + q); };
    // per hit
    for (const x of rock.randomProductsPerHit ?? []) {
      const ic = engine.ctx('MiningAction', { skill, recipe: rock.id, item: x.item });
      const chance = clamp01((x.chance + engine.stat(st('FlatOnHitItemChance'), ic).total) * (1 + engine.stat(st('PercentOnHitItemChance'), ic).total));
      add(x.item, hitsPerYield * chance * x.quantity * (1 + doubling));
    }
    for (const item of STONE_ITEMS) if (ix.items.has(item)) add(item, hitsPerYield * stone * (1 + doubling));
    for (const item of ESSENCE_ITEMS) if (ix.items.has(item)) add(item, hitsPerYield * essence * (1 + doubling));
    // per yield
    const baseQty = rock.product.quantity + Math.trunc(stats.FlatProductQuantity!.total);
    add(rock.product.item, (baseQty + extraQty) * (1 + doubling) * (1 + 2 * shatter));
    if (rock.barItem) add(rock.barItem, bar * (1 + doubling));
    const outputs: ItemAmount[] = [...out].map(([item, quantity]) => ({ item, quantity }));

    const xpCtx = engine.ctx('Experience', { skill });
    const flatXp = engine.stat({ type: XP, name: 'FlatXPGained' }, xpCtx, ctx);
    const pctXp = engine.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, ctx);
    const xpOnce = ((rock.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);
    const xpPerAction = xpOnce * (1 + shatter);

    const req = requirementsStatus(rc, rock.requirements);
    const timePerActionMs = hitsPerYield * hitMs;
    const lines: BreakdownLine[] = [
      { label: 'Hit interval', value: `${fmtMs(rock.baseInterval)} base -> ${fmtMs(hitMs)}`, stat: stats.PercentInterval },
      { label: 'Flat interval', value: `${stats.FlatInterval!.total} ms`, stat: stats.FlatInterval },
      { label: 'Yield chance per hit', value: `${fmtPct(rock.baseProductChance)} base -> ${fmtPct(p)}`, stat: stats.PercentIncreaseRockBreakChance },
      { label: 'Progress after a yield', value: `${(minProgress * 100).toFixed(0)}% (rock yields at 100%, each miss adds the yield chance)`, stat: stats.FlatMinimumProspecting },
      { label: 'Hits per yield', value: hitsPerYield.toFixed(2) },
      { label: 'Time per yield', value: fmtMs(timePerActionMs) },
      { label: 'Doubling chance', value: fmtPct(doubling), stat: stats.DoublingChance },
      { label: 'Extra product / shatter', value: `+1 ${fmtPct(extraQty)}, x3 ${fmtPct(shatter)} (shatter doubles XP)`, stat: stats.ShatterChance },
      { label: 'XP per yield', value: `${xpPerAction.toFixed(2)} (${rock.baseExperience} base, flat ${flatXp.total}, +${fmtPct(pctXp.total)})`, stat: pctXp },
    ];
    if (stone > 0 || essence > 0) lines.push({ label: 'Stone / essence per hit', value: `${fmtPct(stone)} / ${fmtPct(essence)} each`, stat: stats.StoneItemChance });
    if (rock.barItem) lines.push({ label: `${itemName(ix, rock.barItem)} per yield`, value: fmtPct(bar), stat: stats.BarItemChance });

    rows.push(finishRow(rc, {
      skill,
      actionId: rock.id,
      name: rock.name,
      icon: rock.icon,
      category: rock.category,
      levelRequired: req.levelRequired,
      unlocked: req.unlocked,
      lockedReason: req.reason,
      timePerActionMs,
      xpPerAction,
      inputsPerAction: [],
      outputsPerAction: outputs,
      breakdown: lines,
      notes: ['Rocks never deplete or respawn in this version; expected values assume continuous mining.'],
    }, [
      // RockMined fires on every hit (yield or not); XP is granted once per yield.
      { type: 'MelvorBase:MiningMineRock', perAction: hitsPerYield, props: { recipe: rock.id, category: rock.category } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]));
  }

  const nctx = engine.ctx('MiningAction', { skill });
  const sb = (name: string) => engine.stat(st(name), nctx);
  const xctx = engine.ctx('Experience', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': sb('PercentInterval'),
    'Flat interval (ms)': sb('FlatInterval'),
    'Doubling chance': sb('DoublingChance'),
    'Rock break chance %': sb('PercentIncreaseRockBreakChance'),
    'Minimum prospecting': sb('FlatMinimumProspecting'),
    'Extra product chance': sb('AdditionalProductQuantityChance'),
    'Shatter chance': sb('ShatterChance'),
    'Bar chance': sb('BarItemChance'),
    'Stone chance': sb('StoneItemChance'),
    'Essence chance': sb('EssenceItemChance'),
    'Flat product quantity': sb('FlatProductQuantity'),
    'XP %': engine.stat({ type: XP, name: 'PercentXPGained' }, xctx),
    'Flat XP': engine.stat({ type: XP, name: 'FlatXPGained' }, xctx),
  };
  return { skill, rows, skillBonuses };
}
