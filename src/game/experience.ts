/**
 * StandardExperienceTable from the game (scaling 0.25, exponentScaling 300, base 2^(1/7)).
 * Level 99 = 13,034,431 XP.
 */
const SCALING = 0.25;
const EXPONENT_SCALING = 300;
const BASE = Math.pow(2, 1 / 7);

const cache: number[] = [0];
let xpSum = 0;

export function xpForLevel(level: number): number {
  if (level < 1) return 0;
  for (let i = cache.length; i < level; i++) {
    xpSum += Math.floor(i + EXPONENT_SCALING * Math.pow(BASE, i));
    cache.push(Math.floor(SCALING * xpSum));
  }
  return cache[level - 1]!;
}

export function levelFromXp(xp: number, levelCap = 120): number {
  if (xp <= 0) return 1;
  let level = 1;
  while (level < levelCap && xp >= xpForLevel(level + 1)) level++;
  return level;
}

/** Every skill uses `new BaseExperience(table, 99)` and nothing in the game ever calls SetLevelCap. */
export const SKILL_LEVEL_CAP = 99;
