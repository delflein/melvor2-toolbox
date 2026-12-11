/**
 * Player stats shared by the skill engines and, later, the combat pages: maximum hitpoints and the food / auto-eat numbers.
 *
 * Rules:
 *   - Max hitpoints = max(1, floor(base * (1 + PercentMaxHitpoints) + FlatMaxHitpoints)) with base = 10 x the modified Hitpoints
 *     level (the plain level plus the FlatCombatLevel modifiers of that level, truncated).
 *   - Selected food: healing = max(trunc(baseHealing * (1 + PercentHealing) + FlatHealing), 1); the healing of an auto-eat is
 *     max(trunc(healing * efficiency), 1). Threshold = clamp(0.25 + FlatAutoEatThreshold, 0, 1), limit = clamp(1 + FlatAutoEatLimit, 0, 1),
 *     efficiency = max(1 + FlatAutoEatEfficiency, 0.01).
 *   - Auto-eat triggers after every hit that leaves 1 or more hitpoints and takes the player to round(threshold x max) or less
 *     (round-half-even: halves go to the even number). It eats floor((limit x max - current) / autoEatHealing) pieces, at least 1 and at most
 *     the quantity in stock; every piece is kept with the food preservation chance.
 *   - Global hitpoints do not regenerate outside combat: they only go up by eating (or by combat effects), and dying while
 *     thieving restores them to the maximum.
 *   - The player's combat style is not stored in the save, so modifiers bound to one combat style / stance only apply when they have no
 *     such restriction.
 */
import type { StatTotal } from './types.ts';
import { levelOf, roundHalfEven, type RateContext } from './rates/common.ts';

const CHARACTER = 'MelvorBase:Character';
const FOOD_STATS = 'MelvorBase:CombatFood';
const PLAYER_ENTITY = 'MelvorBase:Combat';
const HITPOINTS = 'MelvorBase:Hitpoints';

export interface MaxHitpoints {
  /** Maximum hitpoints (what the game shows). */
  total: number;
  /** 10 x the modified Hitpoints level. */
  base: number;
  /** Hitpoints level from the save and the level after FlatCombatLevel modifiers. */
  level: number;
  modifiedLevel: number;
  /** PercentMaxHitpoints (fraction) and FlatMaxHitpoints with their sources. */
  percent: StatTotal;
  flat: StatTotal;
  /** FlatCombatLevel of the Hitpoints level. */
  levelBonus: StatTotal;
}

/** Maximum hitpoints of the player (see the module comment for the formula). */
export function maxHitpoints(rc: RateContext): MaxHitpoints {
  const { engine } = rc;
  const level = levelOf(rc.player, HITPOINTS);
  const levelCtx = engine.ctx('Character', { skill: PLAYER_ENTITY, combatLevel: HITPOINTS });
  const levelBonus = engine.stat({ type: CHARACTER, name: 'FlatCombatLevel' }, levelCtx);
  const modifiedLevel = Math.trunc(level + levelBonus.total);
  const ctx = engine.ctx('Character', { skill: PLAYER_ENTITY });
  const percent = engine.stat({ type: CHARACTER, name: 'PercentMaxHitpoints' }, ctx);
  const flat = engine.stat({ type: CHARACTER, name: 'FlatMaxHitpoints' }, ctx);
  const base = modifiedLevel * 10;
  const total = Math.max(1, Math.floor(base * (1 + percent.total) + flat.total));
  return { total, base, level, modifiedLevel, percent, flat, levelBonus };
}

export interface FoodStats {
  item: string;
  baseHealing: number;
  /** Healing of one piece eaten by hand. */
  healing: number;
  /** Healing of one piece eaten automatically (healing x efficiency). */
  autoEatHealing: number;
  /** Fractions of the maximum hitpoints. */
  threshold: number;
  limit: number;
  efficiency: number;
  /** Chance that an eaten piece is not used up. */
  preservation: number;
  /** Quantity in the bank (food is taken from the bank). */
  inBank: number;
  stats: {
    percentHealing: StatTotal; flatHealing: StatTotal; threshold: StatTotal; limit: StatTotal; efficiency: StatTotal; preservation: StatTotal;
  };
}

/** Food numbers of `item` as eaten by the food component of `skill` (default: Thieving). */
export function foodStats(rc: RateContext, item: string, skill = 'MelvorBase:Thieving'): FoodStats | undefined {
  const base = rc.ix.items.get(item)?.capabilities?.food?.baseHealing;
  if (base === undefined) return undefined;
  const ctx = rc.engine.ctx('CombatFood', { skill, item });
  const s = (name: string): StatTotal => rc.engine.stat({ type: FOOD_STATS, name }, ctx);
  const percentHealing = s('PercentHealing');
  const flatHealing = s('FlatHealing');
  const threshold = s('FlatAutoEatThreshold');
  const limit = s('FlatAutoEatLimit');
  const efficiencyStat = s('FlatAutoEatEfficiency');
  const preservation = s('FoodPreservationChance');
  const healing = Math.max(Math.trunc(base * (1 + percentHealing.total) + flatHealing.total), 1);
  const efficiency = Math.max(1 + efficiencyStat.total, 0.01);
  return {
    item,
    baseHealing: base,
    healing,
    autoEatHealing: Math.max(Math.trunc(healing * efficiency), 1),
    threshold: Math.min(1, Math.max(0, 0.25 + threshold.total)),
    limit: Math.min(1, Math.max(0, 1 + limit.total)),
    efficiency,
    preservation: Math.min(1, Math.max(0, preservation.total)),
    inBank: rc.player.bank.totals[item] ?? 0,
    stats: { percentHealing, flatHealing, threshold, limit, efficiency: efficiencyStat, preservation },
  };
}

/** The food selected for thieving, or undefined when none is selected (or the item is not food). */
export function thievingFoodStats(rc: RateContext): FoodStats | undefined {
  const item = rc.player.thievingFood;
  return item ? foodStats(rc, item) : undefined;
}

/** Hitpoints at or below which the auto-eat fires (after a hit that leaves at least 1 hitpoint). */
export function autoEatTrigger(maxHp: number, threshold: number): number {
  return roundHalfEven(threshold * maxHp);
}

/** Pieces eaten by one auto-eat at `hp` hitpoints (before the stock limit). */
export function autoEatPieces(maxHp: number, hp: number, limit: number, autoEatHealing: number): number {
  return Math.max(1, Math.floor((limit * maxHp - hp) / autoEatHealing));
}
