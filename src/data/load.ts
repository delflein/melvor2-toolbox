import type { GameData, Entry, Item, Skill, Recipes } from "./types.ts";

/** Browser: fetches `${BASE_URL}data/game-data.json` (or `url`). */
export async function loadGameData(url?: string): Promise<GameData> {
  const base: string = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  const res = await fetch(url ?? `${base}data/game-data.json`);
  if (!res.ok) throw new Error(`Failed to load game data: ${res.status} ${res.statusText}`);
  return (await res.json()) as GameData;
}

/** Node (tests, tools): reads a game-data.json file. */
export async function loadGameDataFromFile(path: string): Promise<GameData> {
  const mod = "node:fs/promises";
  const { readFile } = (await import(/* @vite-ignore */ mod)) as typeof import("node:fs/promises");
  return JSON.parse(await readFile(path, "utf8")) as GameData;
}

export interface GameIndex {
  data: GameData;
  items: Map<string, Item>;
  skills: Map<string, Skill>;
  /**
   * Recipe-like rows (artisan, cooking, mining, hunting animals, ...) per owning skill id, then by row id.
   * Recipe ids are only unique within one skill (Woodcutting "OakTree" vs Farming "OakTree"), so there is
   * deliberately NO flat id -> recipe map; use {@link GameIndex.recipe}.
   */
  recipesBySkill: Map<string, Map<string, Entry>>;
  /** The recipe row `id` of `skill`. */
  recipe(skill: string, id: string): Entry | undefined;
  masteryTasks: Map<string, GameData["mastery"]["tasks"][number]>;
  masteryRanks: Map<string, GameData["mastery"]["ranks"][number]>;
  purchases: Map<string, GameData["shop"]["purchases"][number]>;
  pets: Map<string, GameData["pets"][number]>;
  enemies: Map<string, GameData["combat"]["enemies"][number]>;
  toolbeltSlots: Map<string, GameData["toolbelt"]["slots"][number]>;
}

export function indexById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const m = new Map<string, T>();
  for (const r of rows) m.set(r.id, r);
  return m;
}

/** All recipe tables whose rows are "things a skill does" (have requirements / XP), flattened. */
export function allRecipeRows(r: Recipes): Entry[] {
  return [
    ...r.artisan, ...r.cooking, ...r.woodcutting, ...r.mining, ...r.fishing, ...r.firemaking, ...r.herblore,
    ...r.thieving, ...r.hunting.animals, ...r.agility.courses, ...r.astrology.constellations,
    ...r.farming.recipes, ...r.ranching.animals, ...r.grainMill.recipes,
  ];
}

export function buildIndex(data: GameData): GameIndex {
  const recipesBySkill = new Map<string, Map<string, Entry>>();
  for (const row of allRecipeRows(data.recipes)) {
    if (!row.skill) continue; // unowned (unlisted) rows are not addressable by skill
    let m = recipesBySkill.get(row.skill);
    if (!m) recipesBySkill.set(row.skill, (m = new Map()));
    m.set(row.id, row);
  }
  return {
    data,
    items: indexById(data.items),
    skills: indexById(data.skills),
    recipesBySkill,
    recipe: (skill, id) => recipesBySkill.get(skill)?.get(id),
    masteryTasks: indexById(data.mastery.tasks),
    masteryRanks: indexById(data.mastery.ranks),
    purchases: indexById(data.shop.purchases),
    pets: indexById(data.pets),
    enemies: indexById(data.combat.enemies),
    toolbeltSlots: indexById(data.toolbelt.slots),
  };
}
