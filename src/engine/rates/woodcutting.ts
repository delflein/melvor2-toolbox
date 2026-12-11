/**
 * Woodcutting rate engine. Mirrors WoodcuttingActionComponent.ActionTimerFiredHandler + WoodcuttingActionStats.
 *
 * Per timer tick ("hit", interval = floor((base + flat) * (1 + percent)), quantized to 60 Hz ticks):
 *   - every on-hit item rolls its chance (qty doubled by DoublingChance)
 *   - damage: tree health > 1: InstantCutChance -> damage = current health (cut at once); otherwise
 *     WeakSpotChance -> 3 + floor(0.1 * maxHealth) instead of 1, DoubleDamageChance -> x2. Health 1 always takes 1.
 *   - when health reaches 0: on-cut items, product (ProductQuantity, x2 with DoublingChance), XP, health reset.
 * An "action" here is one full cut (all hits). Overgrowth stacks are consumed one per cut.
 */
import type { ModifierValue } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { fillPlaceholders, type ModifierEngine, type ModifierSource, type QueryContext } from '../modifiers.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, quantizeMs, requirementsStatus, type RateContext,
} from './common.ts';

const WC = 'MelvorBase:WoodcuttingAction';
const XP = 'MelvorBase:Experience';
const st = (name: string) => ({ type: WC, name });

interface TreeCore {
  maxHealth: number;
  hitsPerCut: number;
  intervalMs: number;
  /** quantized hit interval */
  hitMs: number;
  xpPerCut: number;
  outputs: ItemAmount[];
  stats: Record<string, StatTotal>;
}

/** Expected hits to fell a tree with `maxHealth` HP (Markov chain over remaining health). */
export function expectedHitsPerCut(maxHealth: number, instant: number, weak: number, dbl: number): number {
  const H = Math.max(1, maxHealth);
  const W = 3 + Math.floor(0.1 * H);
  const e = new Array<number>(H + 1).fill(0);
  e[1] = 1;
  const outcomes: [number, number][] = [
    [1, (1 - weak) * (1 - dbl)], [2, (1 - weak) * dbl], [W, weak * (1 - dbl)], [2 * W, weak * dbl],
  ];
  for (let h = 2; h <= H; h++) {
    let v = 1;
    for (const [dmg, p] of outcomes) v += (1 - instant) * p * e[Math.max(0, h - dmg)]!;
    e[h] = v;
  }
  return e[H]!;
}

function addTo(map: Map<string, number>, item: string, q: number) {
  if (q > 0) map.set(item, (map.get(item) ?? 0) + q);
}

function computeTree(rc: RateContext, eng: ModifierEngine, skill: string, tree: (typeof rc.data.recipes.woodcutting)[number]): TreeCore {
  const ctx = eng.ctx('WoodcuttingAction', { skill, recipe: tree.id });
  const get = (name: string, c: QueryContext = ctx) => eng.stat(st(name), c);
  const stats: Record<string, StatTotal> = {};
  const g = (name: string) => (stats[name] = get(name));

  const flatInt = g('FlatInterval').total;
  const pctInt = g('PercentInterval').total;
  const intervalMs = Math.max(0, Math.floor((tree.baseInterval + flatInt) * (1 + pctInt)));
  const hitMs = quantizeMs(intervalMs);

  const maxHealth = Math.max(1, Math.ceil((tree.baseMaxHealth + g('FlatMaxHealth').total) * (1 + g('PercentMaxHealth').total)));
  const instant = clamp01(g('InstantCutChance').total);
  const weak = clamp01(g('WeakSpotChance').total);
  const dbl = clamp01(g('DoubleDamageChance').total);
  const doubling = clamp01(g('DoublingChance').total);
  const hitsPerCut = expectedHitsPerCut(maxHealth, instant, weak, dbl);

  const out = new Map<string, number>();
  const rolls = (list: typeof tree.randomProductsPerHit, kind: 'Hit' | 'Cut', times: number) => {
    for (const p of list ?? []) {
      const ic = eng.ctx('WoodcuttingAction', { skill, recipe: tree.id, item: p.item });
      const chance = clamp01((p.chance + get(`FlatOn${kind}ItemChance`, ic).total) * (1 + get(`PercentOn${kind}ItemChance`, ic).total));
      const qty = p.quantity + Math.trunc(get(`FlatOn${kind}ItemQuantity`, ic).total);
      addTo(out, p.item, times * chance * qty * (1 + doubling));
    }
  };
  rolls(tree.randomProductsPerHit, 'Hit', hitsPerCut);
  rolls(tree.randomProductsPerCut, 'Cut', 1);
  const productQty = tree.product.quantity + Math.trunc(g('FlatProductQuantity').total);
  addTo(out, tree.product.item, productQty * (1 + doubling));

  const xpCtx = eng.ctx('Experience', { skill });
  const flatXp = eng.stat({ type: XP, name: 'FlatXPGained' }, xpCtx, ctx);
  const pctXp = eng.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, ctx);
  stats.XpFlat = flatXp;
  stats.XpPercent = pctXp;
  const xpPerCut = ((tree.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);

  return {
    maxHealth, hitsPerCut, intervalMs, hitMs, xpPerCut, stats,
    outputs: [...out].map(([item, quantity]) => ({ item, quantity })),
  };
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { data, engine } = rc;
  const trees = data.recipes.woodcutting.filter((t) => !t.skill || t.skill === skill);
  const categories = new Map((data.recipes.woodcuttingCategories ?? []).map((c) => [c.id, c.name ?? c.id]));
  const effects = data.recipes.overgrowthEffects as unknown as { id: string; name: string; appliesToCategory: string; bonuses?: ModifierValue[] }[];
  const savedTrees = (rc.player.skillExtras[skill]?.action as { trees?: Record<string, { effects: Record<string, number> }> } | undefined)?.trees ?? {};

  const rows: ActionRate[] = [];
  for (const tree of trees) {
    const core = computeTree(rc, engine, skill, tree);
    const req = requirementsStatus(rc, tree.requirements);
    const timePerActionMs = core.hitsPerCut * core.hitMs;
    const lines: BreakdownLine[] = [];
    const notes: string[] = [
      'Steady state: tree health resets after each cut; regrowth/respawn is not part of the game loop.',
    ];

    lines.push({ label: 'Hit interval', value: `${fmtMs(tree.baseInterval)} base -> ${fmtMs(core.hitMs)}`, stat: core.stats.PercentInterval });
    lines.push({ label: 'Flat interval', value: `${core.stats.FlatInterval!.total} ms`, stat: core.stats.FlatInterval });
    lines.push({ label: 'Tree health', value: `${tree.baseMaxHealth} base -> ${core.maxHealth} HP` });
    lines.push({
      label: 'Hits per cut',
      value: `${core.hitsPerCut.toFixed(2)} (instant ${fmtPct(core.stats.InstantCutChance!.total)}, weak spot ${fmtPct(core.stats.WeakSpotChance!.total)}, double damage ${fmtPct(core.stats.DoubleDamageChance!.total)})`,
      stat: core.stats.InstantCutChance,
    });
    lines.push({ label: 'Time per cut', value: fmtMs(timePerActionMs) });
    lines.push({ label: 'Doubling chance', value: fmtPct(core.stats.DoublingChance!.total), stat: core.stats.DoublingChance });
    lines.push({ label: 'XP per cut', value: `${core.xpPerCut.toFixed(2)} (${tree.baseExperience} base, flat ${core.stats.XpFlat!.total}, +${fmtPct(core.stats.XpPercent!.total)})`, stat: core.stats.XpPercent });

    // Overgrowth: effects this tree's category receives / applies.
    const active = Object.entries(savedTrees[tree.id]?.effects ?? {}).filter(([, n]) => n > 0);
    for (const eff of effects) {
      if (eff.appliesToCategory === tree.category && eff.bonuses?.length) {
        const key = `overgrowth:${tree.id}:${eff.id}`;
        const isActive = engine.sources.some((s) => s.id === key);
        const without = engine.withChanges([], [key]);
        const source: ModifierSource = { id: key, kind: 'overgrowth', label: `${eff.name} on ${tree.name}`, values: fillPlaceholders(eff.bonuses, { Recipe: tree.id }), multiplier: 1 };
        const withEff = engine.withChanges([source]);
        const a = computeTree(rc, without, skill, tree);
        const b = computeTree(rc, withEff, skill, tree);
        const total = (c: TreeCore) => c.outputs.reduce((s, o) => s + o.quantity, 0);
        const stacks = active.find(([id]) => id === eff.id)?.[1] ?? 0;
        lines.push({ label: `${eff.name} (one stack per cut)`, value: `items per cut ${total(a).toFixed(2)} without -> ${total(b).toFixed(2)} with${isActive ? `; ${stacks} stacks active now (included above)` : ''}` });
        notes.push(isActive
          ? `${eff.name}: the ${stacks} saved stacks are included in these rates until they are used up (one per cut).`
          : `${eff.name}: rates exclude it because no stacks are active in the save (see the breakdown for the boosted yield).`);
      }
      const app = applicationChance(engine, skill, tree.id, eff.id);
      if (app > 0) {
        lines.push({ label: `Applies ${eff.name} to all ${categories.get(eff.appliesToCategory) ?? 'bush'}es`, value: `${fmtPct(app)} per hit = ${(app * core.hitsPerCut).toFixed(2)} stacks per cut` });
      }
    }

    rows.push(finishRow(rc, {
      skill,
      actionId: tree.id,
      name: tree.name,
      icon: tree.icon,
      category: tree.category,
      levelRequired: req.levelRequired,
      unlocked: req.unlocked,
      lockedReason: req.reason,
      timePerActionMs,
      xpPerAction: core.xpPerCut,
      inputsPerAction: [],
      outputsPerAction: core.outputs,
      breakdown: lines,
      notes,
    }, [
      { type: 'MelvorBase:WoodcuttingDamageTree', perAction: core.hitsPerCut, props: { recipe: tree.id, category: tree.category } },
      { type: 'MelvorBase:WoodcuttingCutTree', perAction: 1, props: { recipe: tree.id, category: tree.category } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]));
  }

  const nctx = engine.ctx('WoodcuttingAction', { skill });
  const xctx = engine.ctx('Experience', { skill });
  const sb = (name: string) => engine.stat(st(name), nctx);
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': sb('PercentInterval'),
    'Flat interval (ms)': sb('FlatInterval'),
    'Doubling chance': sb('DoublingChance'),
    'Max health %': sb('PercentMaxHealth'),
    'Flat max health': sb('FlatMaxHealth'),
    'Instant cut chance': sb('InstantCutChance'),
    'Weak spot chance': sb('WeakSpotChance'),
    'Double damage chance': sb('DoubleDamageChance'),
    'Flat product quantity': sb('FlatProductQuantity'),
    'XP %': engine.stat({ type: XP, name: 'PercentXPGained' }, xctx),
    'Flat XP': engine.stat({ type: XP, name: 'FlatXPGained' }, xctx),
  };
  return { skill, rows, skillBonuses };
}

/** ApplicationChance of an overgrowth effect while hitting `tree` (stacks added to the effect's category per hit). */
function applicationChance(engine: ModifierEngine, skill: string, tree: string, effect: string): number {
  return engine.stat(st('ApplicationChance'), engine.ctx('WoodcuttingAction', { skill, recipe: tree, effect })).total;
}
