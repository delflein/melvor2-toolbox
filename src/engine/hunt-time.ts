/**
 * Crafting with the hunt included (Beastcrafting): for N crafts of a recipe, which materials the bank lacks, which animals
 * give them and how long everything takes together.
 *
 *   const plan = huntPlan(rc, row, 100);
 *   plan.xpPerHour       // the recipe's own XP over crafting + tanning + hunting
 *   plan.animals[0]      // { name: 'Swamp Snake', catches, ms, ... }
 *
 * Rules:
 *   - The bank is used first; only what is missing is hunted. Hides are tanned on the way (leather from hides), which counts too.
 *   - Each material comes from the unlocked animal that gives most of it per hour (locked animals only when there is no other).
 *     Materials of the same animal are hunted together.
 *   - Missing materials that no animal gives (bars, gems, string) are listed, not timed.
 *   - Gold: products minus materials at sell value for every step, so hunted materials cancel out and surplus drops count.
 */
import { getBankIndex } from './bank.ts';
import { HUNTING } from './rates/hunting.ts';
import { HOUR_MS, itemName, type RateContext } from './rates/common.ts';
import type { ActionRate } from './types.ts';

export interface HuntMaterial {
  item: string;
  name: string;
  icon?: string;
  needed: number;
  fromBank: number;
  missing: number;
  /** Where the missing part comes from. 'craft': made on the way (its inputs follow in the list). 'none': no animal gives it. */
  source: 'hunt' | 'craft' | 'none';
  /** The animal or recipe. */
  via?: { skill: string; actionId: string; name: string; method?: string; unlocked: boolean; lockedReason?: string };
  /** Time for the missing part of this material alone. */
  ms: number;
}

export interface HuntAnimal {
  actionId: string;
  name: string;
  icon?: string;
  method?: string;
  unlocked: boolean;
  lockedReason?: string;
  catches: number;
  ms: number;
  /** Traps used up. */
  traps: { item: string; quantity: number }[];
}

export interface HuntPlan {
  crafts: number;
  craftMs: number;
  /** Making materials on the way (tanning). */
  prepMs: number;
  huntMs: number;
  totalMs: number;
  /** huntMs / totalMs. */
  huntShare: number;
  /** The recipe's own skill XP over the whole time. */
  xpPerHour: number;
  netGpPerHour: number;
  /** Hunting XP gained on the way. */
  huntingXp: number;
  materials: HuntMaterial[];
  animals: HuntAnimal[];
  /** First animal or tanning recipe that is still locked, as text ("Griffin: Requires Hunting level 87"). */
  blocked?: string;
}

const MAX_DEPTH = 3;
/** Skill whose recipes are done on the way (tanning, string). Farming and ranching run by themselves and are not timed. */
const PREP_SKILL = 'MelvorBase:Crafting';

const perHour = (row: ActionRate, quantity: number): number => quantity * row.actionsPerHour;

type Ref = { row: ActionRate; quantity: number };

/** Unlocked first, then by `score` (higher is better). */
function bestRef(refs: readonly Ref[], score: (r: Ref) => number): Ref | undefined {
  let best: Ref | undefined;
  for (const r of refs) {
    if (!best || Number(r.row.unlocked) > Number(best.row.unlocked) || (r.row.unlocked === best.row.unlocked && score(r) > score(best))) best = r;
  }
  return best;
}

/** The animal that gives most of `item` per hour. */
export function bestAnimalFor(rc: RateContext, item: string): Ref | undefined {
  const refs = (getBankIndex(rc).producedBy.get(item) ?? []).filter((r) => r.row.skill === HUNTING && r.quantity > 0 && r.row.actionsPerHour > 0);
  return bestRef(refs, (r) => (r.row.unlocked ? perHour(r.row, r.quantity) : -r.row.levelRequired));
}

/** A recipe that makes `item` out of hunted materials. */
function prepRecipe(rc: RateContext, item: string, depth: number): Ref | undefined {
  if (depth <= 0) return undefined;
  const refs = (getBankIndex(rc).producedBy.get(item) ?? []).filter(({ row, quantity }) =>
    row.skill === PREP_SKILL && quantity > 0 && row.timePerActionMs > 0 && row.inputsPerAction.length > 0 && !row.inputsPerAction.some((i) => i.item === item)
    && row.inputsPerAction.some((i) => bestAnimalFor(rc, i.item) !== undefined || prepRecipe(rc, i.item, depth - 1) !== undefined));
  return bestRef(refs, (r) => (r.row.unlocked ? perHour(r.row, r.quantity) : -r.row.levelRequired));
}

export function huntPlan(rc: RateContext, row: ActionRate, crafts: number): HuntPlan {
  const n = Math.max(1, crafts);
  const stock = new Map(Object.entries(rc.player.bank.totals));
  const materials: HuntMaterial[] = [];
  const hunts = new Map<string, { row: ActionRate; catches: number }>();
  let prepMs = 0;
  let gp = (row.netGpPerHour / HOUR_MS) * row.timePerActionMs * n;
  let blocked: string | undefined;
  const lock = (r: ActionRate): void => {
    if (!r.unlocked) blocked ??= `${r.name}: ${r.lockedReason ?? `requires level ${r.levelRequired}`}`;
  };
  const viaOf = (r: ActionRate): HuntMaterial['via'] => ({
    skill: r.skill, actionId: r.actionId, name: r.name, method: r.method?.label, unlocked: r.unlocked, lockedReason: r.lockedReason,
  });

  const need = (item: string, quantity: number, path: readonly string[]): void => {
    const have = stock.get(item) ?? 0;
    const fromBank = Math.min(have, quantity);
    stock.set(item, have - fromBank);
    const missing = quantity - fromBank;
    // A material needed at several steps is one line.
    let m = materials.find((x) => x.item === item);
    if (!m) materials.push((m = { item, name: itemName(rc.ix, item), icon: rc.ix.items.get(item)?.icon, needed: 0, fromBank: 0, missing: 0, source: 'none', ms: 0 }));
    m.needed += quantity;
    m.fromBank += fromBank;
    m.missing += missing;
    const animal = bestAnimalFor(rc, item);
    if (animal) {
      m.source = 'hunt';
      m.via = viaOf(animal.row);
      if (missing <= 1e-9) return;
      const catches = m.missing / animal.quantity;
      m.ms = catches * animal.row.timePerActionMs;
      const h = hunts.get(animal.row.actionId);
      if (h) h.catches = Math.max(h.catches, catches);
      else hunts.set(animal.row.actionId, { row: animal.row, catches });
      lock(animal.row);
      return;
    }
    const recipe = path.includes(item) ? undefined : prepRecipe(rc, item, MAX_DEPTH - path.length);
    if (!recipe) return;
    m.source = 'craft';
    m.via = viaOf(recipe.row);
    if (missing <= 1e-9) return;
    const runs = missing / recipe.quantity;
    const ms = runs * recipe.row.timePerActionMs;
    m.ms += ms;
    prepMs += ms;
    gp += (recipe.row.netGpPerHour / HOUR_MS) * ms;
    lock(recipe.row);
    for (const i of recipe.row.inputsPerAction) need(i.item, i.quantity * runs, [...path, item]);
  };
  for (const i of row.inputsPerAction) if (i.quantity > 0) need(i.item, i.quantity * n, []);

  let huntMs = 0, huntingXp = 0;
  const animals: HuntAnimal[] = [];
  for (const { row: a, catches } of hunts.values()) {
    const ms = catches * a.timePerActionMs;
    huntMs += ms;
    huntingXp += catches * a.xpPerAction;
    gp += (a.netGpPerHour / HOUR_MS) * ms;
    animals.push({
      actionId: a.actionId, name: a.name, icon: a.icon, method: a.method?.label, unlocked: a.unlocked, lockedReason: a.lockedReason,
      catches, ms, traps: a.inputsPerAction.map((i) => ({ item: i.item, quantity: i.quantity * catches })),
    });
  }
  animals.sort((x, y) => y.ms - x.ms);
  const craftMs = row.timePerActionMs * n;
  const totalMs = craftMs + prepMs + huntMs;
  const rate = totalMs > 0 ? HOUR_MS / totalMs : 0;
  return {
    crafts: n, craftMs, prepMs, huntMs, totalMs, huntShare: totalMs > 0 ? huntMs / totalMs : 0,
    xpPerHour: row.xpPerAction * n * rate, netGpPerHour: gp * rate, huntingXp, materials, animals, ...(blocked ? { blocked } : {}),
  };
}
