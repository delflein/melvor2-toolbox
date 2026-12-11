/**
 * Farming rate engine (passive skill) + Grain Mill.
 *
 * Mirrors the game's farming rules (farming stats, plots, passive growth, Grain Mill stats and timer).
 *
 * One row per crop (FarmingRecipe) = the numbers of ONE plot; one row per Grain Mill recipe.
 *   Interval        = floor((BaseInterval + FlatInterval) * (1 + PercentInterval))   (QueuedTimer -> whole ticks)
 *   RegrowInterval  = same formula with RegrowInterval; Regrows = max(0, BaseRegrows + FlatRegrows)
 *   Product         = max(1, trunc((qty + FlatProductQuantity) * (1 + PercentProductQuantity) * adj))
 *   adj             = 1 - (max(0, pest - PestProtection) + max(0, disease - DiseaseProtection)) / 100
 *   Harvest         = Product, x2 with DoublingChance, + XP (base+flat)*(1+percent) per harvest (every regrow too)
 *   Planting        = seeds * (1 - PreservationChance); compost (1 item) lost with (1 - CompostPreservationChance)
 *                     and is kept for the whole planting (regrows included); it is cleared when the plot is empty.
 * Row action = one HARVEST. Time per harvest = (grow + regrows * regrow) / (1 + regrows), harvested and replanted instantly
 * (auto harvest / auto plant). Crops with BonusesWhenGrown (flowers) are never harvested: they give no XP/items and
 * their action is a full grow + bonus cycle.
 */
import type { FarmingRecipe, GrainMillRecipe, Entry, ModifierValue } from '../../data/types.ts';
import type { FarmingPassiveState, GrainMillState } from '../../save/components.ts';
import { fillPlaceholders, type ModifierEngine, type ModifierSource, type QueryContext } from '../modifiers.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, HOUR_MS, itemName, quantizeMs, requirementsStatus, TICK_MS,
  type RateContext,
} from './common.ts';

const FA = (name: string) => ({ type: 'MelvorBase:FarmingAction', name });
const GM = (name: string) => ({ type: 'MelvorBase:GrainMill', name });
const XP = { type: 'MelvorBase:Experience', name: 'PercentXPGained' };
const XP_FLAT = { type: 'MelvorBase:Experience', name: 'FlatXPGained' };

/** FarmingGrainMillComponent._baseGrainMillInterval. */
const BASE_MILL_INTERVAL = 300_000;

interface FarmingCategory extends Entry {
  canWater?: boolean;
  canCompost?: boolean;
  attractsDisease?: boolean;
  attractsPests?: boolean;
  diseaseValueAdjuster?: number;
  pestValueAdjuster?: number;
  wateringModifierTemplate?: ModifierValue[];
  requirements?: unknown[];
}

const fmtNum = (x: number, digits = 2): string => (Number.isFinite(x) ? String(Number(x.toFixed(digits))) : String(x));
const line = (label: string, value: string, stat?: StatTotal): BreakdownLine => (stat ? { label, value, stat } : { label, value });
const short = (id: string): string => id.slice(id.indexOf(':') + 1);

/** Game formula for intervals: floor((base + flat) * (1 + percent)), at least one tick (QueuedTimer.WaitTime throws below). */
function modInterval(base: number, flat: number, percent: number): number {
  return Math.max(TICK_MS, Math.floor((base + flat) * (1 + percent)));
}

// ------------------------------------------------------------------------------------------------ crop maths

export interface CropIntervals {
  /** Unquantized stat values in ms. */
  growMs: number;
  regrowMs: number;
  regrows: number;
}

/** Interval stats of a crop on a plot for `engine` (default: the live engine, i.e. with the plot's own compost/water). */
export function cropIntervals(rc: RateContext, skill: string, recipeId: string, plotId?: string, engine: ModifierEngine = rc.engine): CropIntervals {
  const r = rc.ix.recipe(skill, recipeId) as FarmingRecipe | undefined;
  if (!r) throw new Error(`Unknown farming recipe ${recipeId}`);
  const ctx = engine.ctx('FarmingAction', { skill, recipe: recipeId, plot: plotId });
  const flat = engine.stat(FA('FlatInterval'), ctx).total;
  const pct = engine.stat(FA('PercentInterval'), ctx).total;
  const flatRegrows = engine.stat(FA('FlatRegrows'), ctx).total;
  return {
    growMs: modInterval(r.baseInterval, flat, pct),
    regrowMs: modInterval(r.regrowInterval ?? 0, flat, pct),
    regrows: Math.trunc(Math.max(0, (r.regrows ?? 0) + flatRegrows)),
  };
}

interface Passive {
  state: FarmingPassiveState | undefined;
  /** plot id -> state (locked = not purchased). */
  purchased(plotId: string): boolean;
}

function passiveOf(rc: RateContext, skill: string): Passive {
  const state = rc.player.skillExtras[skill]?.passive as FarmingPassiveState | undefined;
  return { state, purchased: (id) => !!state && !!state.plots[id] && state.plots[id]!.state !== 'locked' };
}

interface CropCalc {
  ctx: QueryContext;
  stats: Record<string, StatTotal>;
  growMs: number;
  regrowMs: number;
  grownMs: number;
  regrows: number;
  /** Harvests per planting (0 for crops that are not harvested). */
  harvests: number;
  cycleMs: number;
  timePerActionMs: number;
  baseQty: number;
  qty: number;
  diseaseValue: number;
  pestValue: number;
  /** Fraction of the yield lost to disease and pests. */
  lossFrac: number;
  doubling: number;
  xp: number;
  seeds: ItemAmount[];
  seedPreservation: number;
  compostPreservation: number;
  isBonusCrop: boolean;
}

function calcCrop(rc: RateContext, eng: ModifierEngine, skill: string, r: FarmingRecipe, cat: FarmingCategory | undefined, plotId: string | undefined): CropCalc {
  const ctx = eng.ctx('FarmingAction', { skill, recipe: r.id, plot: plotId });
  const xpCtx = eng.ctx('Experience', { skill });
  const stats: Record<string, StatTotal> = {};
  for (const n of ['FlatInterval', 'PercentInterval', 'DoublingChance', 'PreservationChance', 'CompostPreservationChance',
    'FlatProductQuantity', 'PercentProductQuantity', 'PercentIngredientCost', 'FlatDiseaseProtection', 'FlatPestProtection', 'FlatRegrows']) {
    stats[n] = eng.stat(FA(n), ctx);
  }
  stats.XpPercent = eng.stat(XP, xpCtx, ctx);
  stats.XpFlat = eng.stat(XP_FLAT, xpCtx, ctx);

  const isBonusCrop = (r.bonusesWhenGrown?.length ?? 0) > 0;
  const growMs = modInterval(r.baseInterval, stats.FlatInterval!.total, stats.PercentInterval!.total);
  const regrowMs = modInterval(r.regrowInterval ?? 0, stats.FlatInterval!.total, stats.PercentInterval!.total);
  const grownMs = r.grownInterval ?? 0;
  const regrows = isBonusCrop ? 0 : Math.trunc(Math.max(0, (r.regrows ?? 0) + stats.FlatRegrows!.total));
  const harvests = isBonusCrop ? 0 : 1 + regrows;
  const cycleMs = quantizeMs(growMs) + regrows * quantizeMs(regrowMs) + (isBonusCrop && grownMs > 0 ? quantizeMs(grownMs) : 0);

  const diseaseValue = cat?.attractsDisease ? (r.diseaseValueAdjuster ?? 0) + (cat.diseaseValueAdjuster ?? 0) : 0;
  const pestValue = cat?.attractsPests ? (r.pestValueAdjuster ?? 0) + (cat.pestValueAdjuster ?? 0) : 0;
  const lossPct = Math.max(0, pestValue - stats.FlatPestProtection!.total) + Math.max(0, diseaseValue - stats.FlatDiseaseProtection!.total);
  const adj = 1 - lossPct / 100;
  const baseQty = r.product?.quantity ?? 0;
  const qty = isBonusCrop ? 0 : Math.max(1, Math.trunc((baseQty + stats.FlatProductQuantity!.total) * (1 + stats.PercentProductQuantity!.total) * adj));

  const seeds: ItemAmount[] = (r.ingredients?.items ?? []).map((i) => ({
    item: i.item,
    quantity: Math.max(1, Math.trunc(i.quantity * (1 + stats.PercentIngredientCost!.total))),
  }));

  return {
    ctx, stats, growMs, regrowMs, grownMs, regrows, harvests, cycleMs,
    timePerActionMs: harvests > 0 ? cycleMs / harvests : cycleMs,
    baseQty, qty, diseaseValue, pestValue, lossFrac: lossPct / 100,
    doubling: clamp01(stats.DoublingChance!.total),
    xp: isBonusCrop ? 0 : (r.baseExperience! + stats.XpFlat!.total) * (1 + stats.XpPercent!.total),
    seeds,
    seedPreservation: clamp01(stats.PreservationChance!.total),
    compostPreservation: clamp01(stats.CompostPreservationChance!.total),
    isBonusCrop,
  };
}

/** Engine for a hypothetical plot state: the plot's own compost/water sources are replaced by the assumed ones. */
function plotEngine(rc: RateContext, plotId: string, cat: FarmingCategory | undefined, compost: string | null, watered: boolean, cache: Map<string, ModifierEngine>): ModifierEngine {
  const key = `${plotId}|${compost ?? ''}|${watered}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const add: ModifierSource[] = [];
  const tpl = cat?.wateringModifierTemplate;
  if (watered && tpl?.length) {
    add.push({ id: `farming:water:${plotId}`, kind: 'farming', label: 'Watering', values: fillPlaceholders(tpl, { Plot: plotId }), multiplier: 1 });
  }
  if (compost) {
    const item = rc.ix.items.get(compost);
    const t = item?.capabilities?.compost?.compostModifierTemplate;
    if (t?.length) add.push({ id: `farming:compost:${plotId}`, kind: 'farming', label: `${item?.name ?? short(compost)} (compost)`, values: fillPlaceholders(t, { Plot: plotId }), multiplier: 1 });
  }
  const eng = rc.engine.withChanges(add, [`farming:water:${plotId}`, `farming:compost:${plotId}`]);
  cache.set(key, eng);
  return eng;
}

// ------------------------------------------------------------------------------------------------ rows

export function rates(rc: RateContext, skill: string): SkillRates {
  const { data, ix } = rc;
  const farming = data.recipes.farming;
  const categories = new Map(farming.categories.map((c) => [c.id, c as FarmingCategory]));
  const plotsByCat = new Map<string, string[]>();
  for (const p of farming.plots) {
    const c = (p.category as string | undefined) ?? '';
    const list = plotsByCat.get(c);
    if (list) list.push(p.id); else plotsByCat.set(c, [p.id]);
  }
  const passive = passiveOf(rc, skill);
  const composts = data.items.filter((i) => i.capabilities?.compost).map((i) => i.id);
  const engines = new Map<string, ModifierEngine>();
  const rows: ActionRate[] = [];

  for (const r of farming.recipes) {
    const cat = categories.get(r.category ?? '');
    const catPlots = plotsByCat.get(r.category ?? '') ?? [];
    const owned = catPlots.filter((p) => passive.purchased(p));
    const growingThis = owned.filter((p) => passive.state!.plots[p]!.recipe === r.id);
    // Reference plot: one planted with this crop, else any purchased plot, else the first plot of the category.
    const refPlot = growingThis[0] ?? owned[0] ?? catPlots[0];
    const refState = refPlot ? passive.state?.plots[refPlot] : undefined;
    const compost = cat?.canCompost ? (refState?.selectedCompost ?? null) : null;
    const watered = !!cat?.canWater;
    const eng = refPlot ? plotEngine(rc, refPlot, cat, compost, watered, engines) : rc.engine;
    const c = calcCrop(rc, eng, skill, r, cat, refPlot);

    const harvests = Math.max(1, c.harvests);
    const inputs: ItemAmount[] = c.seeds.map((s) => ({ item: s.item, quantity: (s.quantity * (1 - c.seedPreservation)) / harvests }));
    if (compost) inputs.push({ item: compost, quantity: (1 - c.compostPreservation) / harvests });
    const outputs: ItemAmount[] = c.isBonusCrop ? [] : [{ item: r.product.item, quantity: c.qty * (1 + c.doubling) }];

    const req = requirementsStatus(rc, [...(cat?.requirements ?? []), ...(r.requirements ?? [])]);
    const refName = refPlot ? (farming.plots.find((p) => p.id === refPlot)?.name ?? short(refPlot)) : 'none';

    // ---- breakdown
    const bd: BreakdownLine[] = [];
    bd.push(line('Assumed plot', `${refName}: ${watered ? 'watered' : 'not watered'}, ${compost ? itemName(ix, compost) : 'no compost'}`));
    bd.push(line('Grow time', `${fmtMs(quantizeMs(c.growMs))} (base ${fmtMs(r.baseInterval)})`, c.stats.PercentInterval));
    if (c.isBonusCrop) {
      bd.push(line('Bonus phase', `${fmtMs(quantizeMs(c.grownMs))} providing bonuses, then the plot is empty again`));
    } else if (c.regrows > 0) {
      bd.push(line('Regrows', `${c.regrows} x ${fmtMs(quantizeMs(c.regrowMs))} -> ${c.harvests} harvests per planting`, c.stats.FlatRegrows));
    }
    bd.push(line('Time per ' + (c.isBonusCrop ? 'cycle' : 'harvest'), fmtMs(c.timePerActionMs)));
    if (!c.isBonusCrop) {
      bd.push(line('Yield per harvest', `${c.baseQty} base -> ${c.qty}`, c.stats.PercentProductQuantity));
      const loss = c.diseaseValue || c.pestValue
        ? `${fmtNum(c.lossFrac * 100)}% (disease ${c.diseaseValue}, pest ${c.pestValue} vs protection ${fmtNum(c.stats.FlatDiseaseProtection!.total)} / ${fmtNum(c.stats.FlatPestProtection!.total)})`
        : 'none (category is immune)';
      bd.push(line('Disease / pest loss', loss, c.stats.FlatPestProtection));
      bd.push(line('Doubling chance', fmtPct(c.doubling), c.stats.DoublingChance));
      bd.push(line('XP per harvest', fmtNum(c.xp), c.stats.XpPercent));
    } else {
      bd.push(line('Bonuses while grown', `${r.bonusesWhenGrown!.length} modifier(s) for all farming (no product or XP)`));
    }
    bd.push(line('Seed preservation', fmtPct(c.seedPreservation), c.stats.PreservationChance));

    // ---- plots: how many the player has, totals across them
    const perHourXp = c.isBonusCrop ? 0 : (c.xp * HOUR_MS) / c.timePerActionMs;
    const perHourItems = c.isBonusCrop ? 0 : (c.qty * (1 + c.doubling) * HOUR_MS) / c.timePerActionMs;
    if (passive.state) {
      const n = owned.length;
      bd.push(line(`${cat?.name ?? 'Category'} plots`, `${n} of ${catPlots.length} purchased, ${growingThis.length} planted with ${r.name}`));
      if (n > 0 && !c.isBonusCrop) {
        bd.push(line(`All ${n} plots on ${r.name}`, `${fmtNum(perHourXp * n, 1)} XP/h, ${fmtNum(perHourItems * n, 1)} ${itemName(ix, r.product.item)}/h`));
      }
    } else {
      bd.push(line('Plots', 'unknown (no Farming plot data in the save)'));
    }

    // ---- compost options
    if (cat?.canCompost && refPlot && !c.isBonusCrop) {
      const opts: string[] = [];
      for (const comp of [null, ...composts]) {
        const e = plotEngine(rc, refPlot, cat, comp, watered, engines);
        const k = calcCrop(rc, e, skill, r, cat, refPlot);
        opts.push(`${comp ? itemName(ix, comp) : 'none'}: ${k.qty} items, ${fmtNum(k.xp, 1)} XP, ${fmtMs(k.timePerActionMs)}`);
      }
      bd.push(line('Compost options (per harvest)', opts.join(' | ')));
      const dry = calcCrop(rc, plotEngine(rc, refPlot, cat, compost, false, engines), skill, r, cat, refPlot);
      if (cat.canWater) bd.push(line('Without watering', `${dry.qty} items per harvest (${fmtNum(dry.lossFrac * 100)}% loss)`));
    }

    const notes = [
      'Passive skill: the rates are for ONE plot and run in parallel with whatever you are doing in other skills.',
      'Assumes the crop is harvested and replanted the moment it is ready (auto harvest / auto plant).',
    ];
    if (r.automationCosts?.items?.length) notes.push('Farmhand automation costs (e.g. Wine) are not included.');
    if (cat?.canWater) notes.push('Assumes the plot is watered (free with Sprinklers, otherwise manual / automation cost).');
    if (c.isBonusCrop) notes.push('Flowers are not harvested: no XP or items, they only grant the listed bonuses while grown.');
    if (passive.state && owned.length === 0) notes.push(`You have no ${cat?.name ?? 'matching'} plot yet.`);

    rows.push(finishRow(rc, {
      skill, actionId: r.id, name: r.name, icon: r.icon, category: r.category,
      levelRequired: req.levelRequired, unlocked: req.unlocked, lockedReason: req.reason,
      timePerActionMs: c.timePerActionMs, xpPerAction: c.xp,
      inputsPerAction: inputs, outputsPerAction: outputs,
      breakdown: bd, notes,
    }, [
      { type: 'MelvorBase:FarmingRecipePlanted', perAction: 1 },
      { type: 'MelvorBase:FarmingRecipeGrown', perAction: 1 },
      { type: 'MelvorBase:FarmingRecipeHarvested', perAction: 1 },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]));
  }

  rows.push(...millRows(rc, skill));

  // ---- skill-wide bonuses (neutral context)
  const ctx = rc.engine.ctx('FarmingAction', { skill });
  const xpCtx = rc.engine.ctx('Experience', { skill });
  const mctx = rc.engine.ctx('GrainMill', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Growth interval %': rc.engine.stat(FA('PercentInterval'), ctx),
    'Flat interval (ms)': rc.engine.stat(FA('FlatInterval'), ctx),
    'Product quantity %': rc.engine.stat(FA('PercentProductQuantity'), ctx),
    'Flat product quantity': rc.engine.stat(FA('FlatProductQuantity'), ctx),
    'Doubling chance': rc.engine.stat(FA('DoublingChance'), ctx),
    'Seed preservation chance': rc.engine.stat(FA('PreservationChance'), ctx),
    'Compost preservation chance': rc.engine.stat(FA('CompostPreservationChance'), ctx),
    'Disease protection': rc.engine.stat(FA('FlatDiseaseProtection'), ctx),
    'Pest protection': rc.engine.stat(FA('FlatPestProtection'), ctx),
    'Extra regrows': rc.engine.stat(FA('FlatRegrows'), ctx),
    'XP %': rc.engine.stat(XP, xpCtx, ctx),
    'Grain Mill interval %': rc.engine.stat(GM('PercentInterval'), mctx),
    'Grain Mill flat interval (ms)': rc.engine.stat(GM('FlatInterval'), mctx),
    'Grain Mill product quantity %': rc.engine.stat(GM('PercentProductQuantity'), mctx),
  };
  return { skill, rows, skillBonuses };
}

// ------------------------------------------------------------------------------------------------ grain mill

function millRows(rc: RateContext, skill: string): ActionRate[] {
  const { data, ix, engine: eng } = rc;
  const extras = rc.player.skillExtras[skill] ?? {};
  const mill = extras.grainMill as GrainMillState | undefined;
  const stock = (extras.grainMillInventory as Record<string, number> | undefined) ?? {};
  // The mill consumes from its own inventory, not from the bank.
  const millRc: RateContext = { ...rc, player: { ...rc.player, bank: { ...rc.player.bank, totals: stock } } };
  const xpCtx = eng.ctx('Experience', { skill });
  const rows: ActionRate[] = [];

  for (const r of data.recipes.grainMill.recipes as GrainMillRecipe[]) {
    const ctx = eng.ctx('GrainMill', { skill, recipe: r.id });
    const flat = eng.stat(GM('FlatInterval'), ctx);
    const pct = eng.stat(GM('PercentInterval'), ctx);
    const flatQ = eng.stat(GM('FlatProductQuantity'), ctx);
    const pctQ = eng.stat(GM('PercentProductQuantity'), ctx);
    const cost = eng.stat(GM('PercentIngredientCost'), ctx);
    const xpPct = eng.stat(XP, xpCtx, ctx);
    const xpFlat = eng.stat(XP_FLAT, xpCtx, ctx);

    const intervalMs = modInterval(BASE_MILL_INTERVAL, flat.total, pct.total);
    const timeMs = quantizeMs(intervalMs);
    const qty = Math.max(1, Math.trunc((r.product.quantity + flatQ.total) * (1 + pctQ.total)));
    const inputs: ItemAmount[] = (r.ingredients?.items ?? []).map((i) => ({ item: i.item, quantity: Math.max(1, Math.trunc(i.quantity * (1 + cost.total))) }));
    const xp = (r.baseExperience! + xpFlat.total) * (1 + xpPct.total);
    const req = requirementsStatus(rc, r.requirements);

    const bd: BreakdownLine[] = [
      line('Milling time', `${fmtMs(timeMs)} (base ${fmtMs(BASE_MILL_INTERVAL)})`, pct),
      line('Product per run', `${r.product.quantity} base -> ${qty} ${itemName(ix, r.product.item)}`, pctQ),
      line('Inputs per run', inputs.map((i) => `${i.quantity} ${itemName(ix, i.item)}`).join(', '), cost),
      line('XP per run', fmtNum(xp), xpPct),
      line('Mill stock', inputs.map((i) => `${stock[i.item] ?? 0} ${itemName(ix, i.item)}`).join(', ') + ' (inputs come from the Grain Mill storage, not the bank)'),
    ];
    if (mill?.selectedRecipe === r.id) {
      bd.push(line('Saved timer', `${mill.timer.waitTicks} ticks, mill ${mill.isActive ? 'running' : 'stopped'}`));
    }

    rows.push(finishRow(millRc, {
      skill, actionId: r.id, name: r.name, icon: r.icon, category: r.category,
      levelRequired: req.levelRequired, unlocked: req.unlocked, lockedReason: req.reason,
      timePerActionMs: timeMs, xpPerAction: xp,
      inputsPerAction: inputs, outputsPerAction: [{ item: r.product.item, quantity: qty }],
      breakdown: bd,
      notes: [
        'Passive: the Grain Mill runs one recipe at a time next to other skills, fed from its own storage.',
        'The mill ignores doubling and preservation chances.',
      ],
    }));
  }
  return rows;
}
