/**
 * Herblore rate engine. Mirrors the game's herblore action rules, active recipe state and herblore stats.
 *
 * A brew is a state machine on one timer: Preparing -> Heating -> Stirring -> Bottling x10 (MaxBottledCount).
 * Every Bottling timer fire is one "bottle": ingredients are paid (PreservationChance can save them), the potion
 * product is added (quantity modifiers, DoublingChance) and the recipe XP is granted. The first three stages are
 * paid once per batch of 10 bottles. HerbloreActionStats.Interval = prep + heat + stir + 10 x bottling.
 *
 * Row = one bottle (one reward / XP grant): timePerActionMs = (quantized prep + heat + stir) / 10 + quantized bottling.
 */
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, itemName, msToTicks, quantizeMs, requirementsStatus, type RateContext,
} from './common.ts';
import { productPickProbabilities } from './cooking.ts';

const HERB = 'MelvorBase:HerbloreAction';
const XP = 'MelvorBase:Experience';
const st = (type: string, name: string) => ({ type, name });

/** ActiveHerbloreRecipe.MaxBottledCount */
export const BOTTLES_PER_BATCH = 10;

const STAGES = [
  ['Preparing', 'basePreparingInterval'],
  ['Heating', 'baseHeatingInterval'],
  ['Stirring', 'baseStirringInterval'],
  ['Bottling', 'baseBottlingInterval'],
] as const;

/** Per-stage interval in ms (game floor formula), before tick quantization. */
export function stageIntervalMs(base: number, pct: number, flat: number): number {
  return Math.floor(base * (1 + pct) + flat);
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { ix, data, engine: eng } = rc;
  const rows: ActionRate[] = [];
  const xpCtx = eng.ctx('Experience', { skill });
  const groups = new Map(data.recipes.potionGroups.map((g) => [g.id, g]));
  const potencies = new Map(data.recipes.potionPotencies.map((p) => [p.id, p]));
  const classes = new Map(data.recipes.potionClasses.map((p) => [p.id, p]));

  for (const r of data.recipes.herblore) {
    const ctx = eng.ctx('HerbloreAction', { skill, recipe: r.id });
    const q = (name: string) => eng.stat(st(HERB, name), ctx);

    const stageMs: number[] = [];
    const stageLines: BreakdownLine[] = [];
    for (const [stage, key] of STAGES) {
      const pct = q(`Percent${stage}Interval`);
      const flat = q(`Flat${stage}Interval`);
      const base = r[key];
      const interval = stageIntervalMs(base, pct.total, flat.total);
      stageMs.push(quantizeMs(interval));
      stageLines.push({
        label: `${stage} (base ${fmtMs(base)})`,
        value: `${interval} ms = ${msToTicks(interval)} ticks`,
        stat: pct.sources.length || flat.sources.length ? { total: pct.total, sources: [...pct.sources, ...flat.sources] } : undefined,
      });
    }
    const setupMs = stageMs[0]! + stageMs[1]! + stageMs[2]!;
    const batchMs = setupMs + stageMs[3]! * BOTTLES_PER_BATCH;
    const timePerBottleMs = batchMs / BOTTLES_PER_BATCH;

    const pres = q('PreservationChance');
    const dbl = q('DoublingChance');
    const costPct = q('PercentIngredientCost');
    const flatQ = q('FlatProductQuantity');
    const pctQ = q('PercentProductQuantity');
    const keep = 1 - clamp01(pres.total);

    const inputs: ItemAmount[] = [];
    for (const it of r.ingredients?.items ?? []) {
      inputs.push({ item: it.item, quantity: Math.max(1, Math.trunc(it.quantity * (1 + costPct.total))) * keep });
    }
    let currencyCost: Record<string, number> | undefined;
    for (const c of r.ingredients?.currencies ?? []) {
      (currencyCost ??= {})[c.currency] = Math.max(1, Math.trunc(c.quantity * (1 + costPct.total))) * keep;
    }

    const pick = productPickProbabilities(r.products.map((p) => p.chance));
    const outputs: ItemAmount[] = [];
    const productLines: BreakdownLine[] = [];
    r.products.forEach((p, i) => {
      const qty = Math.trunc(Math.max(1, (p.quantity + flatQ.total) * (1 + pctQ.total)));
      outputs.push({ item: p.item, quantity: pick[i]! * qty * (1 + clamp01(dbl.total)) });
      productLines.push({ label: `${itemName(ix, p.item)} per bottle`, value: `${qty}${qty !== p.quantity ? ` (base ${p.quantity})` : ''}` });
    });

    const flatXp = eng.stat(st(XP, 'FlatXPGained'), xpCtx, ctx);
    const pctXp = eng.stat(st(XP, 'PercentXPGained'), xpCtx, ctx);
    const xp = ((r.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);

    const group = groups.get(r.potionGroup);
    const req = requirementsStatus(rc, [...(r.requirements ?? []), ...((group?.requirements as unknown[] | undefined) ?? [])]);

    const breakdown: BreakdownLine[] = [
      ...stageLines,
      { label: 'Batch time (prep + heat + stir + 10 bottles)', value: fmtMs(batchMs) },
      { label: 'Time per bottle (batch / 10)', value: fmtMs(timePerBottleMs) },
      { label: 'Preservation chance (rolled per bottle)', value: fmtPct(pres.total), stat: pres },
      { label: 'Doubling chance', value: fmtPct(dbl.total), stat: dbl },
      ...productLines,
      { label: 'XP per bottle', value: xp.toFixed(2).replace(/\.?0+$/, ''), stat: pctXp },
      {
        label: 'Potion',
        value: `${group?.name ?? r.potionGroup} / ${potencies.get(r.potency)?.name ?? r.potency} / class ${classes.get(r.potionClass)?.name ?? r.potionClass}`,
      },
    ];

    rows.push(finishRow(rc, {
      skill,
      actionId: r.id,
      name: r.name,
      icon: r.icon,
      category: r.category,
      levelRequired: req.levelRequired,
      unlocked: req.unlocked,
      lockedReason: req.reason,
      timePerActionMs: timePerBottleMs,
      xpPerAction: xp,
      inputsPerAction: inputs,
      outputsPerAction: outputs,
      ...(currencyCost ? { currencyCostPerAction: currencyCost } : {}),
      breakdown,
      notes: [
        `One action = one bottle; a batch is ${BOTTLES_PER_BATCH} bottles and the preparing/heating/stirring time is shared between them.`,
        'Ingredients are paid for every bottle, not once per batch.',
      ],
    }, [{ type: 'MelvorBase:GainExperience', perAction: 1 }]));
  }

  const nctx = eng.ctx('HerbloreAction', { skill });
  const nq = (name: string): StatTotal => eng.stat(st(HERB, name), nctx);
  const skillBonuses: Record<string, StatTotal> = {
    'Preparing interval %': nq('PercentPreparingInterval'),
    'Flat preparing interval (ms)': nq('FlatPreparingInterval'),
    'Heating interval %': nq('PercentHeatingInterval'),
    'Flat heating interval (ms)': nq('FlatHeatingInterval'),
    'Stirring interval %': nq('PercentStirringInterval'),
    'Flat stirring interval (ms)': nq('FlatStirringInterval'),
    'Bottling interval %': nq('PercentBottlingInterval'),
    'Flat bottling interval (ms)': nq('FlatBottlingInterval'),
    'Doubling chance': nq('DoublingChance'),
    'Preservation chance': nq('PreservationChance'),
    'Ingredient cost %': nq('PercentIngredientCost'),
    'Flat product quantity': nq('FlatProductQuantity'),
    'Product quantity %': nq('PercentProductQuantity'),
    'XP %': eng.stat(st(XP, 'PercentXPGained'), xpCtx, nctx),
    'Flat XP': eng.stat(st(XP, 'FlatXPGained'), xpCtx, nctx),
  };
  return { skill, rows, skillBonuses };
}
