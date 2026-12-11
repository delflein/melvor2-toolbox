/**
 * Fishing rate engine. Mirrors FishingActionComponent.ActionTimerFiredHandler + FishingActionStats.
 *
 * Every catch (one timer run, interval rolled uniformly in [min, max] ms and quantized to 60 Hz ticks):
 *   - priority product (saved per fish, needs the mastery rank): fish roll (FishChance) + weighted pick; hit only if it
 *     is the priority item, otherwise the normal roll below happens
 *   - normal: junk if !FishChance && !JunkRerollChance, else a weighted random product with qty in [min,max];
 *     every item quantity doubles with DoublingChance. Junk becomes GP when JunkToGP > 0 (sell value * qty * JunkToGP)
 *   - special items: sorted by ascending chance, each rolled in turn, the first success is given (qty + flat, doubling);
 *     with SecondSpecialItemChance a second pass is rolled after a success
 *   - XP for every catch, bait: one unit per catch unless FishingBait PreservationChance triggers
 * An "action" is one catch.
 */
import type { ActionRate, BreakdownLine, CurrencyAmount, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import {
  clamp01, finishRow, fmtMs, fmtPct, itemName, msToTicks, requirementsStatus, TICK_MS, type RateContext,
} from './common.ts';

const FS = 'MelvorBase:FishingAction';
const BAIT = 'MelvorBase:FishingBait';
const XP = 'MelvorBase:Experience';
const st = (name: string) => ({ type: FS, name });

/** E[max(1, round(X))] in ticks for X uniform on [a, b] ticks (TickTimer.MSToTicks of a uniformly rolled interval). */
export function expectedUniformTicks(aTicks: number, bTicks: number): number {
  if (bTicks <= aTicks) return msToTicks(aTicks * TICK_MS);
  // G(x) = integral_0^x round(t) dt, round half up (measure-zero ties do not matter)
  const G = (x: number) => {
    const m = Math.floor(x + 0.5);
    return m <= 0 ? 0 : (m * (m - 1)) / 2 + m * (x - (m - 0.5));
  };
  let integral = G(bTicks) - G(aTicks);
  if (aTicks < 0.5) integral += Math.min(0.5, bTicks) - Math.max(0, aTicks); // max(1, round) lifts the 0-tick part to 1
  return integral / (bTicks - aTicks);
}

interface Special { item: string; chance: number; quantity: number }

/** Probability / expected quantity per item of one special-item pass (items sorted by ascending chance). */
function specialPass(specials: Special[]): { perItem: Map<string, number>; anyChance: number } {
  const sorted = [...specials].sort((x, y) => x.chance - y.chance);
  const perItem = new Map<string, number>();
  let none = 1;
  for (const s of sorted) {
    perItem.set(s.item, (perItem.get(s.item) ?? 0) + none * s.chance);
    none *= 1 - s.chance;
  }
  return { perItem, anyChance: 1 - none };
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { data, ix, engine, player } = rc;
  const fishes = data.recipes.fishing.filter((r) => !r.skill || r.skill === skill);
  const locations = new Map(data.recipes.fishingLocations.map((l) => [l.id, l]));
  const extras = player.skillExtras[skill] ?? {};
  const savedRecipes = (extras.action as { recipes?: Record<string, { priorityProduct: string | null }> } | undefined)?.recipes ?? {};

  // Bait: bonuses are only active while at least one is in the bank (collectModifierSources); one is consumed per catch.
  const bait = (extras.bait as string | null | undefined) ?? null;
  const baitActive = !!bait && (player.bank.totals[bait] ?? 0) >= 1;
  const baitPreserve = baitActive
    ? engine.stat({ type: BAIT, name: 'PreservationChance' }, engine.ctx('FishingBait', { skill, item: bait }))
    : undefined;

  const rows: ActionRate[] = [];
  for (const fish of fishes) {
    const loc = locations.get(fish.location);
    const ctx = engine.ctx('FishingAction', { skill, recipe: fish.id });
    const stats: Record<string, StatTotal> = {};
    const g = (name: string) => (stats[name] = engine.stat(st(name), ctx));

    // Interval = uniform [min, max], each end floor((base + flat) * (1 + percent)); max is lifted to min if smaller.
    const minMs = Math.max(0, Math.floor((fish.baseMinInterval + g('FlatMinInterval').total) * (1 + g('PercentMinInterval').total)));
    const maxMs = Math.max(minMs, Math.floor((fish.baseMaxInterval + g('FlatMaxInterval').total) * (1 + g('PercentMaxInterval').total)));
    const timePerActionMs = expectedUniformTicks(minMs / TICK_MS, maxMs / TICK_MS) * TICK_MS;

    const fishChance = clamp01((fish.fishChance + g('FlatFishChance').total) * (1 + g('IncreasedFishChance').total));
    const junkReroll = clamp01(g('JunkRerollChance').total);
    const doubling = clamp01(g('DoublingChance').total);
    const junkToGp = Math.max(0, g('JunkToGP').total);
    const secondSpecial = clamp01(g('SecondSpecialItemChance').total);
    const flatSpecialQty = Math.trunc(g('FlatSpecialProductQuantity').total);
    const flatSpecialChance = g('FlatSpecialProductChance').total;
    const incSpecialChance = g('IncreasedSpecialProductChance').total;

    const totalWeight = fish.randomProducts.reduce((s, p) => s + p.weight, 0);
    const out = new Map<string, number>();
    const add = (item: string, q: number) => { if (q > 0) out.set(item, (out.get(item) ?? 0) + q); };

    // Priority product (only meaningful with a saved priority)
    const priority = savedRecipes[fish.id]?.priorityProduct ?? null;
    const priorityProduct = priority ? fish.randomProducts.find((p) => p.item === priority) : undefined;
    let normalWeight = 1;
    if (priorityProduct && totalWeight > 0) {
      const hit = fishChance * (priorityProduct.weight / totalWeight);
      add(priorityProduct.item, hit * ((priorityProduct.minQuantity + priorityProduct.maxQuantity) / 2) * (1 + doubling));
      normalWeight = 1 - hit;
    }

    // Normal roll
    const junkChance = (1 - fishChance) * (1 - junkReroll);
    const fishRoll = 1 - junkChance;
    for (const p of fish.randomProducts) {
      const avg = (p.minQuantity + p.maxQuantity) / 2;
      add(p.item, normalWeight * fishRoll * (totalWeight > 0 ? p.weight / totalWeight : 0) * avg * (1 + doubling));
    }
    // Junk: 1 item, 2 with the doubling roll. With JunkToGP > 0 the junk is not added to the bank; the wallet gets
    // (uint)(SellsFor.Quantity * quantity * JunkToGP) per catch (FishingActionComponent: Wallet.AddQuantity).
    const junkSells = ix.items.get(fish.junkItem)?.sellsFor;
    const junkRoll = normalWeight * junkChance;
    const currencyOut: CurrencyAmount[] = [];
    if (junkToGp > 0) {
      const sells = junkSells?.quantity ?? 0;
      const gold = junkRoll * ((1 - doubling) * Math.trunc(sells * 1 * junkToGp) + doubling * Math.trunc(sells * 2 * junkToGp));
      if (junkSells && gold > 0) currencyOut.push({ currency: junkSells.currency, amount: gold });
    } else {
      add(fish.junkItem, junkRoll * (1 + doubling));
    }

    // Special items
    const specials: Special[] = (fish.specialProducts ?? []).map((s) => ({
      item: s.item,
      chance: clamp01(s.chance + flatSpecialChance + s.chance * incSpecialChance),
      quantity: s.quantity + flatSpecialQty,
    }));
    const pass = specialPass(specials);
    const qtyOf = new Map(specials.map((s) => [s.item, s.quantity]));
    for (const [item, prob] of pass.perItem) add(item, prob * (qtyOf.get(item) ?? 1) * (1 + doubling) * (1 + pass.anyChance * secondSpecial));

    const xpCtx = engine.ctx('Experience', { skill });
    const flatXp = engine.stat({ type: XP, name: 'FlatXPGained' }, xpCtx, ctx);
    const pctXp = engine.stat({ type: XP, name: 'PercentXPGained' }, xpCtx, ctx);
    const xpPerAction = ((fish.baseExperience ?? 0) + flatXp.total) * (1 + pctXp.total);

    const inputs: ItemAmount[] = bait && baitActive ? [{ item: bait, quantity: 1 - clamp01(baitPreserve!.total) }] : [];

    const req = requirementsStatus(rc, [...((loc?.requirements as unknown[] | undefined) ?? []), ...(fish.requirements ?? [])]);
    const lines: BreakdownLine[] = [
      { label: 'Catch time', value: `${fmtMs(fish.baseMinInterval)} - ${fmtMs(fish.baseMaxInterval)} base -> ${fmtMs(minMs)} - ${fmtMs(maxMs)}; average ${fmtMs(timePerActionMs)}`, stat: stats.PercentMinInterval },
      { label: 'Flat interval (min / max)', value: `${stats.FlatMinInterval!.total} / ${stats.FlatMaxInterval!.total} ms`, stat: stats.FlatMinInterval },
      { label: 'Fish chance', value: `${fmtPct(fish.fishChance)} base -> ${fmtPct(fishChance)}; junk ${fmtPct(junkChance)}`, stat: stats.IncreasedFishChance },
      { label: 'Doubling chance', value: fmtPct(doubling), stat: stats.DoublingChance },
      { label: 'XP per catch', value: `${xpPerAction.toFixed(2)} (${fish.baseExperience} base, flat ${flatXp.total}, +${fmtPct(pctXp.total)})`, stat: pctXp },
    ];
    if (specials.length) {
      lines.push({
        label: 'Special items',
        value: specials.map((s) => `${itemName(ix, s.item)} ${fmtPct(s.chance)}`).join(', ') + (secondSpecial > 0 ? `; second roll ${fmtPct(secondSpecial)}` : ''),
        stat: stats.IncreasedSpecialProductChance,
      });
    }
    if (junkToGp > 0) lines.push({ label: 'Junk to GP', value: fmtPct(junkToGp), stat: stats.JunkToGP });
    if (priorityProduct) lines.push({ label: 'Priority product', value: itemName(ix, priorityProduct.item) });
    if (baitActive) lines.push({ label: `Bait: ${itemName(ix, bait!)}`, value: `${(1 - clamp01(baitPreserve!.total)).toFixed(2)} per catch (${fmtPct(baitPreserve!.total)} preserved)`, stat: baitPreserve });

    const notes: string[] = [];
    if (junkToGp > 0) notes.push(`Junk is converted to gold at once (${fmtPct(junkToGp)} of its sell value, truncated per catch); it is listed in currencyPerAction, not as an item.`);
    if (bait && !baitActive) notes.push(`Selected bait (${itemName(ix, bait)}) is not in the bank: no bait bonuses, nothing consumed.`);
    notes.push('Catch time is the average of a uniformly rolled interval; individual catches vary.');

    const outputs: ItemAmount[] = [...out].map(([item, quantity]) => ({ item, quantity }));
    rows.push(finishRow(rc, {
      skill,
      actionId: fish.id,
      name: fish.name,
      icon: fish.icon,
      category: fish.location,
      levelRequired: req.levelRequired,
      unlocked: req.unlocked,
      lockedReason: req.reason,
      timePerActionMs,
      xpPerAction,
      inputsPerAction: inputs,
      outputsPerAction: outputs,
      ...(currencyOut.length ? { currencyPerAction: currencyOut } : {}),
      breakdown: lines,
      notes,
    }, [
      { type: 'MelvorBase:FishingFishRecipe', perAction: 1, props: { recipe: fish.id, location: fish.location } },
      { type: 'MelvorBase:GainExperience', perAction: 1 },
    ]));
  }

  const nctx = engine.ctx('FishingAction', { skill });
  const sb = (name: string) => engine.stat(st(name), nctx);
  const xctx = engine.ctx('Experience', { skill });
  const skillBonuses: Record<string, StatTotal> = {
    'Min interval %': sb('PercentMinInterval'),
    'Max interval %': sb('PercentMaxInterval'),
    'Flat min interval (ms)': sb('FlatMinInterval'),
    'Flat max interval (ms)': sb('FlatMaxInterval'),
    'Doubling chance': sb('DoublingChance'),
    'Flat fish chance': sb('FlatFishChance'),
    'Increased fish chance': sb('IncreasedFishChance'),
    'Junk reroll chance': sb('JunkRerollChance'),
    'Junk to GP': sb('JunkToGP'),
    'Flat special chance': sb('FlatSpecialProductChance'),
    'Increased special chance': sb('IncreasedSpecialProductChance'),
    'Second special chance': sb('SecondSpecialItemChance'),
    'Flat special quantity': sb('FlatSpecialProductQuantity'),
    'XP %': engine.stat({ type: XP, name: 'PercentXPGained' }, xctx),
    'Flat XP': engine.stat({ type: XP, name: 'FlatXPGained' }, xctx),
  };
  if (baitPreserve) skillBonuses['Bait preservation chance'] = baitPreserve;
  return { skill, rows, skillBonuses };
}
