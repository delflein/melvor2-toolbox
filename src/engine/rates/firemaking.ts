/**
 * Firemaking rate engine. Mirrors the game's firemaking action rules, firemaking stats and
 * bonfire behaviour.
 *
 * One timer fire burns one log: ingredients are paid (PreservationChance saves them), each by-product rolls its own
 * chance (ProductChances: base + flat + base * increased, clamped; quantity + flat; DoublingChance doubles), the optional
 * currency reward (Prayer Points for blessed logs) is paid, XP is granted and every Firemaking event rolls
 * (reward quantity = max(floor(reward * interval seconds), 1)).
 * Bonfire bonuses are ordinary modifier sources (active bonfire with time left, see the modifier engine); each burned
 * log adds 5 x its base interval of burn time to the bonfire when the bonfire is unlocked.
 */
import type { ActionRate, BreakdownLine, CurrencyAmount, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, itemName, msToTicks, quantizeMs, requirementStatus, requirementsStatus, type RateContext,
} from './common.ts';

const FM = 'MelvorBase:FiremakingAction';
const XP = 'MelvorBase:Experience';
const st = (type: string, name: string) => ({ type, name });

/** FiremakingActionStats.Interval */
export function firemakingIntervalMs(base: number, flat: number, pct: number): number {
  return Math.floor((base + flat) * (1 + pct));
}

/** FiremakingActionStats.ProductChances for one product. */
export function productChance(base: number, flatChance: number, increased: number): number {
  return clamp01(base + flatChance + base * increased);
}

/** Event requirements: Astrology major-node requirements are evaluated from the save, the rest via requirementStatus. */
function eventUnlocked(rc: RateContext, requirements: readonly unknown[] | undefined): boolean {
  const consts = (rc.player.skillExtras['MelvorBase:Astrology']?.action as
    { constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined)?.constellations ?? {};
  for (const r of (requirements ?? []) as { type: string; majorNode?: string; minorNode?: string }[]) {
    if (r.type === 'MelvorBase:AstrologyMajorNodeUnlocked') {
      if (!Object.values(consts).some((c) => c.unlockedMajorNodes.includes(String(r.majorNode)))) return false;
    } else if (r.type === 'MelvorBase:AstrologyMinorNodeUnlocked') {
      if (!Object.values(consts).some((c) => c.unlockedMinorNodes.includes(String(r.minorNode)))) return false;
    } else if (requirementStatus(rc, r).met === false) return false;
  }
  return true;
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { ix, data, engine: eng } = rc;
  const rows: ActionRate[] = [];
  const xpCtx = eng.ctx('Experience', { skill });
  const events = data.recipes.firemakingEvents.map((e) => ({ e, unlocked: eventUnlocked(rc, e.requirements as unknown[] | undefined) }));
  let anyBigIncrease = false;

  for (const r of data.recipes.firemaking) {
    const ctx = eng.ctx('FiremakingAction', { skill, recipe: r.id });
    const q = (name: string) => eng.stat(st(FM, name), ctx);

    const pct = q('PercentInterval');
    const flat = q('FlatInterval');
    const interval = firemakingIntervalMs(r.baseInterval, flat.total, pct.total);
    const timeMs = quantizeMs(interval);

    const pres = q('PreservationChance');
    const dbl = q('DoublingChance');
    const costPct = q('PercentIngredientCost');
    const keep = 1 - clamp01(pres.total);
    const dblMult = 1 + clamp01(dbl.total);

    const inputs: ItemAmount[] = [];
    for (const it of r.ingredients?.items ?? []) {
      inputs.push({ item: it.item, quantity: Math.max(1, Math.trunc(it.quantity * (1 + costPct.total))) * keep });
    }
    let currencyCost: Record<string, number> | undefined;
    for (const c of r.ingredients?.currencies ?? []) {
      (currencyCost ??= {})[c.currency] = Math.max(1, Math.trunc(c.quantity * (1 + costPct.total))) * keep;
    }

    const outputs: ItemAmount[] = [];
    const lines: BreakdownLine[] = [];
    for (const p of r.products ?? []) {
      const ictx = eng.ctx('FiremakingAction', { skill, recipe: r.id, item: p.item });
      const flatQ = eng.stat(st(FM, 'FlatProductQuantity'), ictx);
      const flatC = eng.stat(st(FM, 'FlatProductChance'), ictx);
      const incC = eng.stat(st(FM, 'IncreasedProductChance'), ictx);
      if (incC.total >= 1) anyBigIncrease = true;
      const chance = productChance(p.chance, flatC.total, incC.total);
      const qty = p.quantity + Math.trunc(flatQ.total);
      outputs.push({ item: p.item, quantity: chance * qty * dblMult });
      lines.push({
        label: `${itemName(ix, p.item)}: chance x quantity`,
        value: `${fmtPct(chance)} x ${qty}${chance !== p.chance ? ` (base ${fmtPct(p.chance)})` : ''}`,
        stat: incC.sources.length ? incC : flatC.sources.length ? flatC : undefined,
      });
    }

    // Currency reward (Prayer Points of blessed logs): currencyPerAction.
    const cr = r.currencyReward as { currency: string; quantity: number } | undefined;
    const currencyOut: CurrencyAmount[] = [];
    const notes: string[] = [];
    if (cr) {
      const cctx = eng.ctx('FiremakingAction', { skill, recipe: r.id, currency: cr.currency });
      const flatR = eng.stat(st(FM, 'FlatCurrencyReward'), cctx);
      const pctR = eng.stat(st(FM, 'PercentCurrencyReward'), cctx);
      const qty = Math.max(1, Math.trunc(cr.quantity * (1 + pctR.total) + flatR.total));
      const name = cr.currency.replace(/^.*:/, '');
      lines.push({ label: `${name} per log`, value: `${(qty * dblMult).toFixed(1).replace(/\.0$/, '')} (reward ${qty}, doubling applies)`, stat: pctR.sources.length ? pctR : undefined });
      currencyOut.push({ currency: cr.currency, amount: qty * dblMult });
      notes.push(`Also pays ${(qty * dblMult).toFixed(1).replace(/\.0$/, '')} ${name} per log (a currency: see currencyPerAction).`);
    }

    // Events: rolled once per action; reward = max(floor(reward * timer seconds), 1) with the tick-quantized WaitTime
    for (const { e, unlocked } of events) {
      if (!unlocked || (e.category != null && e.category !== r.category)) continue;
      const rw = e.reward as { item: string; quantity: number };
      const each = Math.max(Math.trunc(rw.quantity * (timeMs / 1000)), 1);
      outputs.push({ item: rw.item, quantity: (e.chance as number) * each });
      lines.push({ label: `Event: ${e.name} (${+((e.chance as number) * 100).toPrecision(3)}% per burn)`, value: `${each} x ${itemName(ix, rw.item)}` });
    }

    const flatXp = eng.stat(st(XP, 'FlatXPGained'), xpCtx, ctx);
    const pctXp = eng.stat(st(XP, 'PercentXPGained'), xpCtx, ctx);
    const xp = ((r.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);

    notes.push(`Each log adds ${fmtMs(r.baseInterval * 5)} of burn time to an unlocked bonfire.`);

    const req = requirementsStatus(rc, r.requirements);
    const breakdown: BreakdownLine[] = [
      { label: 'Base burn time', value: fmtMs(r.baseInterval) },
      { label: 'Flat interval modifier', value: `${flat.total} ms`, stat: flat },
      { label: 'Interval % modifier', value: fmtPct(pct.total), stat: pct },
      { label: 'Burn time (floor((base + flat) x (1 + %)), 60 Hz ticks)', value: `${interval} ms = ${msToTicks(interval)} ticks = ${fmtMs(timeMs)}` },
      { label: 'Preservation chance', value: fmtPct(pres.total), stat: pres },
      { label: 'Doubling chance', value: fmtPct(dbl.total), stat: dbl },
      ...lines,
      { label: 'XP per log', value: xp.toFixed(2).replace(/\.?0+$/, ''), stat: pctXp },
      { label: 'Bonfire burn time added per log (5 x base burn time)', value: fmtMs(r.baseInterval * 5) },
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
      xpPerAction: xp,
      inputsPerAction: inputs,
      outputsPerAction: outputs,
      ...(currencyCost ? { currencyCostPerAction: currencyCost } : {}),
      ...(currencyOut.length ? { currencyPerAction: currencyOut } : {}),
      breakdown,
      notes,
    }, [
      { type: 'MelvorBase:FiremakingBurnRecipe', perAction: 1, props: { recipe: r.id, category: r.category } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
      ...currencyOut.map((c) => ({ type: 'MelvorBase:ActionGainCurrency', perAction: 1, props: { currency: c.currency } })),
    ]));
  }

  if (anyBigIncrease) {
    for (const row of rows) row.notes?.push('Bonfire by-product bonuses are huge in the game data (e.g. +1000% chance); by-product chances are capped at 100%.');
  }

  const nctx = eng.ctx('FiremakingAction', { skill });
  const nq = (name: string): StatTotal => eng.stat(st(FM, name), nctx);
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': nq('PercentInterval'),
    'Flat interval (ms)': nq('FlatInterval'),
    'Doubling chance': nq('DoublingChance'),
    'Preservation chance': nq('PreservationChance'),
    'Ingredient cost %': nq('PercentIngredientCost'),
    'XP %': eng.stat(st(XP, 'PercentXPGained'), xpCtx, nctx),
    'Flat XP': eng.stat(st(XP, 'FlatXPGained'), xpCtx, nctx),
  };
  return { skill, rows, skillBonuses };
}
