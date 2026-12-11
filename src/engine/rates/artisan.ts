/**
 * Rate engine for the ArtisanAction skills: Smithing, Crafting, Fletching, Runecrafting, Beastcrafting.
 *
 * Mirrors the game's artisan action rules (artisan stats, action timer, Sacrificial Anvil and
 * Astral Offerings reward modes).
 *
 *   interval  = floor(base * (1 + PercentInterval) + FlatInterval) ms, timer rounded to 60 Hz ticks
 *   steps     = max(1, recipeSteps + FlatSteps)
 *   per tick  : one step, or two when steps remain > 1 and SkipStepChance rolls  -> expectedStepTicks
 *   on finish : PreservationChance roll skips the ingredient cost; each product rolls its chance, then
 *               DoublingChance doubles it; XP (once per craft) = (base + FlatXPGained) * (1 + PercentXPGained)
 *   cost      = max(1, trunc(qty * (1 + PercentIngredientCost)))
 *   product   = max(1, trunc((qty + FlatProductQuantity) * (1 + PercentProductQuantity)))   (per product item context)
 */
import type { ArtisanRecipe } from '../../data/types.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import type { StatRef } from '../modifiers/registry.ts';
import {
  clamp01, expectedStepTicks, finishRow, fmtMs, fmtPct, GOLD, itemName, msToTicks, quantizeMs, requirementsStatus,
  unsupported, type RateContext,
} from './common.ts';

const ART = 'MelvorBase:ArtisanAction';
const EXP = 'MelvorBase:Experience';
const stat = (name: string): StatRef => ({ type: ART, name });
const xpStat = (name: string): StatRef => ({ type: EXP, name });

interface RewardModeData {
  id: string;
  name: string;
  skill?: string;
  allowedCategories?: string[];
  disallowedCategories?: string[];
  // Sacrificial Anvil
  bonusXpWeight?: number;
  bonusXpMultiplier?: number;
  bonusSaleValueWeight?: number;
  bonusSaleValueMultiplier?: number;
  collectableWeight?: number;
  collectables?: { item: string; minQuantity: number; maxQuantity: number; weight: number }[];
  // Astral Offerings
  rewards?: { item: string; quantity: number; minLevel: number; maxLevel: number }[];
}

const num = (x: number | undefined, d = 0): number => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const isAllowed = (m: RewardModeData, category: string | undefined): boolean => {
  if (category && m.disallowedCategories?.includes(category)) return false;
  if (m.allowedCategories) return !!category && m.allowedCategories.includes(category);
  return true;
};

function addTo(list: ItemAmount[], item: string, quantity: number): void {
  if (!(quantity > 0)) return;
  const e = list.find((x) => x.item === item);
  if (e) e.quantity += quantity;
  else list.push({ item, quantity });
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { ix, data, engine, player } = rc;
  const table = ix.recipesBySkill.get(skill);
  if (!table) return unsupported(skill, 'No artisan recipes for this skill');
  const recipes = [...table.values()] as ArtisanRecipe[];

  const modes = (data.recipes.rewardModes as unknown as RewardModeData[]).filter((m) => !m.skill || m.skill === skill);
  const action = player.skillExtras[skill]?.action as { rewardModes?: Record<string, string> } | undefined;
  const savedModes = action?.rewardModes ?? {};

  const aCtx = (recipe?: string, item?: string) => engine.ctx('ArtisanAction', { skill, recipe, item });
  const xpCtx = engine.ctx('Experience', { skill });

  const rows: ActionRate[] = recipes.map((r): ActionRate => {
    const ctx = aCtx(r.id);
    const pctInt = engine.stat(stat('PercentInterval'), ctx);
    const flatInt = engine.stat(stat('FlatInterval'), ctx);
    const flatSteps = engine.stat(stat('FlatSteps'), ctx);
    const skip = engine.stat(stat('SkipStepChance'), ctx);
    const pres = engine.stat(stat('PreservationChance'), ctx);
    const dbl = engine.stat(stat('DoublingChance'), ctx);
    const costPct = engine.stat(stat('PercentIngredientCost'), ctx);

    const intervalMs = Math.floor(r.baseInterval * (1 + pctInt.total) + flatInt.total);
    const tickMs = quantizeMs(intervalMs);
    const steps = Math.max(1, Math.trunc(r.steps + flatSteps.total));
    const skipP = clamp01(skip.total);
    const ticks = expectedStepTicks(steps, skipP);
    const timePerActionMs = ticks * tickMs;
    const presP = clamp01(pres.total);
    const dblP = clamp01(dbl.total);

    // XP: Experience stats with the action context as FromContext
    const fromCtx = ctx;
    const flatXp = engine.stat(xpStat('FlatXPGained'), xpCtx, fromCtx);
    const pctXp = engine.stat(xpStat('PercentXPGained'), xpCtx, fromCtx);
    let xpPerAction = ((r.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);

    // Ingredients (consumed unless preserved)
    const inputs: ItemAmount[] = [];
    const costFactor = 1 - presP;
    for (const ing of r.ingredients?.items ?? []) {
      const q = Math.max(1, Math.trunc(ing.quantity * (1 + costPct.total)));
      addTo(inputs, ing.item, q * costFactor);
    }
    let currencyCost: Record<string, number> | undefined;
    for (const c of r.ingredients?.currencies ?? []) {
      const q = Math.max(1, Math.trunc(c.quantity * (1 + costPct.total)));
      (currencyCost ??= {})[c.currency] = (currencyCost[c.currency] ?? 0) + q * costFactor;
    }

    // Products
    const products = r.products.map((p) => {
      const pc = aCtx(r.id, p.item);
      const flatQ = engine.stat(stat('FlatProductQuantity'), pc);
      const pctQ = engine.stat(stat('PercentProductQuantity'), pc);
      const quantity = Math.max(1, Math.trunc((p.quantity + flatQ.total) * (1 + pctQ.total)));
      return { item: p.item, chance: p.chance, quantity, flatQ, pctQ };
    });

    // Alternative reward mode currently selected in the save for this recipe
    const modeId = savedModes[r.id];
    const mode = modeId ? modes.find((m) => m.id === modeId) : undefined;
    const modeActive = !!mode && isAllowed(mode, r.category);
    const outputs: ItemAmount[] = [];
    let extraGold = 0; // currency produced by the Sacrificial Anvil (currencyPerAction)
    const extraBreakdown: BreakdownLine[] = [];
    const notes: string[] = [];
    const normalOutputs = (weight: number): void => {
      for (const p of products) addTo(outputs, p.item, weight * p.chance * p.quantity * (1 + dblP));
    };

    if (modeActive && mode!.bonusXpWeight !== undefined) {
      // Sacrificial Anvil: products are sold instead (sale multiplier), collectables, XP multiplier
      const wX = num(mode!.bonusXpWeight), wS = num(mode!.bonusSaleValueWeight), wC = num(mode!.collectableWeight);
      const total = wX + wS + wC || 1;
      const xpMult = 1 + (wX / total) * (num(mode!.bonusXpMultiplier, 1) - 1);
      const saleMult = 1 + (wS / total) * (num(mode!.bonusSaleValueMultiplier, 1) - 1);
      let gold = 0;
      for (const p of products) {
        const sells = ix.items.get(p.item)?.sellsFor;
        if (sells?.currency === GOLD) gold += p.chance * p.quantity * (1 + dblP) * sells.quantity;
      }
      extraGold = gold * saleMult;
      const colls = mode!.collectables ?? [];
      const wSum = colls.reduce((s, c) => s + c.weight, 0) || 1;
      const rolls = r.steps * (wC / total); // one reward roll per base recipe step
      for (const c of colls) addTo(outputs, c.item, rolls * (c.weight / wSum) * ((c.minQuantity + c.maxQuantity) / 2));
      xpPerAction *= xpMult;
      extraBreakdown.push({ label: `Reward mode: ${mode!.name}`, value: `XP x${xpMult.toFixed(3)}, sale value x${saleMult.toFixed(3)}, ${rolls.toFixed(3)} collectables` });
      notes.push(`${mode!.name} active in the save: products are sold for GP instead of produced; the bonus XP / sale value only counts when the first of the recipe's steps rolls it.`);
    } else if (modeActive && mode!.rewards) {
      // Astral Offerings: with chance 1 - 0.99^steps the products are replaced by a gift item (XP still granted)
      const q = 1 - Math.pow(0.99, r.steps);
      normalOutputs(1 - q);
      for (const rew of mode!.rewards) {
        if (levelOfRecipe(r) >= rew.minLevel && levelOfRecipe(r) <= rew.maxLevel) addTo(outputs, rew.item, q * rew.quantity);
      }
      extraBreakdown.push({ label: `Reward mode: ${mode!.name}`, value: `${fmtPct(q)} chance to give a gift instead of products` });
      notes.push(`${mode!.name} active in the save: ${fmtPct(q)} of crafts give a gift instead of the products.`);
    } else {
      normalOutputs(1);
    }
    if (modes.length && !modeActive) {
      const avail = modes.filter((m) => isAllowed(m, r.category)).map((m) => m.name);
      if (avail.length) notes.push(`Alternative reward modes (${avail.join(', ')}) exist for this recipe; the save has none selected, so normal rewards are assumed.`);
    }

    const st = requirementsStatus(rc, r.requirements);

    const stepLine = (label: string, s: StatTotal, value: string): BreakdownLine => ({ label, value, stat: s });
    const breakdown: BreakdownLine[] = [
      { label: 'Base step time', value: `${fmtMs(r.baseInterval)} x ${r.steps} steps` },
      stepLine('Step interval', pctInt, `floor(${r.baseInterval} x (1 ${pctInt.total >= 0 ? '+' : '-'} ${Math.abs(pctInt.total).toFixed(3)}) ${flatInt.total >= 0 ? '+' : '-'} ${Math.abs(flatInt.total)}) = ${intervalMs} ms -> ${fmtMs(tickMs)} (${Math.round(tickMs / (1000 / 60))} ticks)`),
      stepLine('Flat interval', flatInt, `${flatInt.total} ms`),
      stepLine('Steps', flatSteps, `${steps}`),
      stepLine('Skip step chance', skip, `${fmtPct(skipP)} -> ${ticks.toFixed(3)} ticks per craft`),
      { label: 'Time per craft', value: fmtMs(timePerActionMs) },
      stepLine('Preservation chance', pres, fmtPct(presP)),
      stepLine('Doubling chance', dbl, fmtPct(dblP)),
      stepLine('Ingredient cost', costPct, `${costPct.total >= 0 ? '+' : ''}${(costPct.total * 100).toFixed(1)}%`),
      { label: 'XP per craft', value: `(${r.baseExperience ?? 0} + ${flatXp.total}) x (1 + ${pctXp.total.toFixed(3)}) = ${xpPerAction.toFixed(2)}`, stat: pctXp },
      ...extraBreakdown,
    ];
    for (const p of products) {
      if (p.flatQ.total || p.pctQ.total) {
        breakdown.push({ label: `${itemName(ix, p.item)} quantity`, value: `${p.quantity}`, stat: p.pctQ.total ? p.pctQ : p.flatQ });
      }
    }

    return finishRow(rc, {
      skill,
      actionId: r.id,
      name: r.name,
      icon: r.icon,
      category: r.category,
      levelRequired: st.levelRequired,
      unlocked: st.unlocked,
      lockedReason: st.reason,
      timePerActionMs,
      xpPerAction,
      inputsPerAction: inputs,
      outputsPerAction: outputs,
      currencyCostPerAction: currencyCost,
      ...(extraGold > 0 ? { currencyPerAction: [{ currency: GOLD, amount: extraGold }] } : {}),
      breakdown,
      notes: notes.length ? notes : undefined,
    }, [
      // StepPerformed fires once per timer tick (a skipped step shares the tick); the recipe-created events once per craft.
      { type: 'MelvorBase:ArtisanPerformStep', perAction: ticks, steps, props: { recipe: r.id, category: r.category, subcategory: r.subcategory } },
      { type: 'MelvorBase:ArtisanCreateRecipe', perAction: 1, props: { recipe: r.id, category: r.category, subcategory: r.subcategory } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]);
  });

  const neutral = aCtx();
  const skillBonuses: Record<string, StatTotal> = {
    'Action interval %': engine.stat(stat('PercentInterval'), neutral),
    'Flat interval (ms)': engine.stat(stat('FlatInterval'), neutral),
    'Skip step chance': engine.stat(stat('SkipStepChance'), neutral),
    'Flat steps': engine.stat(stat('FlatSteps'), neutral),
    'Preservation chance': engine.stat(stat('PreservationChance'), neutral),
    'Doubling chance': engine.stat(stat('DoublingChance'), neutral),
    'Ingredient cost %': engine.stat(stat('PercentIngredientCost'), neutral),
    'XP %': engine.stat(xpStat('PercentXPGained'), xpCtx),
    'Flat XP': engine.stat(xpStat('FlatXPGained'), xpCtx),
  };

  return { skill, rows, skillBonuses };

  function levelOfRecipe(r: ArtisanRecipe): number {
    let lvl = 1;
    for (const q of (r.requirements ?? []) as { type: string; level?: number; component?: string }[]) {
      if (q.type === 'MelvorBase:Level' && String(q.component ?? '').startsWith(skill)) lvl = Math.max(lvl, Number(q.level ?? 1));
    }
    return lvl;
  }
}

/** Ticks of one step timer for a recipe (what the save's Action timer `waitTicks` holds while crafting it). */
export function stepIntervalTicks(rc: RateContext, skill: string, recipeId: string): number {
  const r = rc.ix.recipe(skill, recipeId) as ArtisanRecipe | undefined;
  if (!r) throw new Error(`Unknown recipe ${recipeId}`);
  const ctx = rc.engine.ctx('ArtisanAction', { skill, recipe: recipeId });
  const pct = rc.engine.stat(stat('PercentInterval'), ctx).total;
  const flat = rc.engine.stat(stat('FlatInterval'), ctx).total;
  return msToTicks(Math.floor(r.baseInterval * (1 + pct) + flat));
}
