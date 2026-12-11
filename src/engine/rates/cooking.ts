/**
 * Cooking rate engine. Mirrors the game's cooking action rules and cooking stats.
 *
 * One timer fire = one cook: costs are paid (unless preserved), a success roll
 * (69 + proficiency) / (69 + difficulty) clamped to 0..1 decides whether the product and the XP are granted.
 * A failed cook only loses the ingredients (there is no burnt item or perfect-cook mechanic in Melvor 2).
 * PreservationChance saves the ingredients on any cook; PreservationChanceOnFail only on failed cooks.
 */
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, itemName, levelOf, msToTicks, quantizeMs, requirementsStatus, type RateContext,
} from './common.ts';

const COOKING = 'MelvorBase:CookingAction';
const XP = 'MelvorBase:Experience';
const st = (type: string, name: string) => ({ type, name });

/** Product pick of AddPrimaryProductReward: products sorted by ascending chance, one roll against the running sum. */
export function productPickProbabilities(chances: readonly number[]): number[] {
  const order = chances.map((c, i) => [c, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Array<number>(chances.length).fill(0);
  let cum = 0;
  for (const [c, i] of order) {
    const p = Math.max(0, Math.min(c, 1 - cum));
    out[i] = p;
    cum += c;
  }
  return out;
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { ix, data, engine: eng, player } = rc;
  const level = levelOf(player, skill);
  const xpCtx = eng.ctx('Experience', { skill });
  const rows: ActionRate[] = [];

  for (const r of data.recipes.cooking) {
    const ctx = eng.ctx('CookingAction', { skill, recipe: r.id });
    const q = (name: string) => eng.stat(st(COOKING, name), ctx);

    const pctInt = q('PercentInterval');
    const flatInt = q('FlatInterval');
    const interval = Math.floor(r.baseInterval * (1 + pctInt.total) + flatInt.total);
    const timeMs = quantizeMs(interval);

    const flatProf = q('FlatProficiency');
    const flatDiff = q('FlatDifficulty');
    const proficiency = Math.max(0, level + flatProf.total);
    const difficulty = Math.max((r.difficulty ?? 1) + flatDiff.total, 0);
    const success = clamp01((69 + proficiency) / (69 + difficulty));

    const pres = q('PreservationChance');
    const presFail = q('PreservationChanceOnFail');
    const pPreserved = clamp01(pres.total) + (1 - clamp01(pres.total)) * (1 - success) * clamp01(presFail.total);
    const costPct = q('PercentIngredientCost');
    const dbl = q('DoublingChance');

    const inputs: ItemAmount[] = [];
    for (const it of r.ingredients?.items ?? []) {
      const qty = Math.max(1, Math.trunc(it.quantity * (1 + costPct.total)));
      inputs.push({ item: it.item, quantity: qty * (1 - pPreserved) });
    }
    let currencyCost: Record<string, number> | undefined;
    for (const c of r.ingredients?.currencies ?? []) {
      (currencyCost ??= {})[c.currency] = Math.max(1, Math.trunc(c.quantity * (1 + costPct.total))) * (1 - pPreserved);
    }

    const pick = productPickProbabilities(r.products.map((p) => p.chance));
    const outputs: ItemAmount[] = [];
    const productLines: BreakdownLine[] = [];
    r.products.forEach((p, i) => {
      const ictx = eng.ctx('CookingAction', { skill, recipe: r.id, item: p.item });
      const flatQ = eng.stat(st(COOKING, 'FlatProductQuantity'), ictx);
      const pctQ = eng.stat(st(COOKING, 'PercentProductQuantity'), ictx);
      const qty = Math.trunc(Math.max(1, (p.quantity + flatQ.total) * (1 + pctQ.total)));
      const expected = success * pick[i]! * qty * (1 + clamp01(dbl.total));
      outputs.push({ item: p.item, quantity: expected });
      productLines.push({
        label: `${itemName(ix, p.item)} per successful cook`,
        value: `${qty}${pctQ.total || flatQ.total ? ` (base ${p.quantity})` : ''}`,
      });
    });

    const baseXp = r.baseExperience ?? 0;
    const flatXp = eng.stat(st(XP, 'FlatXPGained'), xpCtx, ctx);
    const pctXp = eng.stat(st(XP, 'PercentXPGained'), xpCtx, ctx);
    const xpOnSuccess = (baseXp + flatXp.total) * (1 + pctXp.total);

    const req = requirementsStatus(rc, r.requirements);
    const notes: string[] = [];
    if (success < 1) notes.push(`Failed cooks (${fmtPct(1 - success)}) lose the ingredients and give no product or XP.`);
    if ((r.steps ?? 0) > 0) notes.push('Recipe has steps in the data; the Cooking timer ignores them.');

    const breakdown: BreakdownLine[] = [
      { label: 'Base cook time', value: fmtMs(r.baseInterval) },
      { label: 'Interval % modifier', value: fmtPct(pctInt.total), stat: pctInt },
      { label: 'Flat interval modifier', value: `${flatInt.total} ms`, stat: flatInt },
      { label: 'Cook time (floor, 60 Hz ticks)', value: `${interval} ms = ${msToTicks(interval)} ticks = ${fmtMs(timeMs)}` },
      { label: `Success chance (proficiency ${proficiency} vs difficulty ${difficulty})`, value: fmtPct(success) },
      { label: 'Flat proficiency', value: String(flatProf.total), stat: flatProf },
      { label: 'Preservation chance', value: fmtPct(pres.total), stat: pres },
      { label: 'Preservation chance on fail', value: fmtPct(presFail.total), stat: presFail },
      { label: 'Doubling chance', value: fmtPct(dbl.total), stat: dbl },
      ...productLines,
      { label: 'XP per successful cook', value: xpOnSuccess.toFixed(2).replace(/\.?0+$/, ''), stat: pctXp },
      { label: 'Expected XP per cook', value: (success * xpOnSuccess).toFixed(2).replace(/\.?0+$/, '') },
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
      timePerActionMs: timeMs,
      xpPerAction: success * xpOnSuccess,
      inputsPerAction: inputs,
      outputsPerAction: outputs,
      ...(currencyCost ? { currencyCostPerAction: currencyCost } : {}),
      breakdown,
      ...(notes.length ? { notes } : {}),
    }, [
      // RecipeCreated fires on every cook (also failures); XP is only granted on success.
      { type: 'MelvorBase:CookRecipe', perAction: 1, props: { recipe: r.id, category: r.category } },
      { type: 'MelvorBase:GainExperience', perAction: success },
    ]));
  }

  const nctx = eng.ctx('CookingAction', { skill });
  const nq = (name: string): StatTotal => eng.stat(st(COOKING, name), nctx);
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': nq('PercentInterval'),
    'Flat interval (ms)': nq('FlatInterval'),
    'Doubling chance': nq('DoublingChance'),
    'Preservation chance': nq('PreservationChance'),
    'Preservation chance on fail': nq('PreservationChanceOnFail'),
    'Ingredient cost %': nq('PercentIngredientCost'),
    'Flat proficiency': nq('FlatProficiency'),
    'Flat difficulty': nq('FlatDifficulty'),
    'XP %': eng.stat(st(XP, 'PercentXPGained'), xpCtx, nctx),
    'Flat XP': eng.stat(st(XP, 'FlatXPGained'), xpCtx, nctx),
  };
  return { skill, rows, skillBonuses };
}
