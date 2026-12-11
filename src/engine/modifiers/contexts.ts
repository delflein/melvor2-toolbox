/**
 * Query contexts: the set of "context objects" a stat is queried with. Mirrors the game's *ModifierContext classes.
 * Matching rule (ModifierQuery.Matches): a modifier entry applies iff its own object set is a subset of the query's set.
 *
 * Objects are strings `Key=<namespaced id>`: the key keeps recipe/item/category ids that happen to be equal apart
 * (e.g. Recipe=MelvorBase:SteelShield vs Item=MelvorBase:SteelShield), like the game's distinct objects.
 * The component object is `Component=MelvorBase:Smithing/Action` (the "Entity/Component" string used in the data).
 */
import type { GameData, ModifierValue } from '../../data/types.ts';

export interface QueryContext { objects: Set<string> }

export const obj = (key: string, id: string): string => `${key}=${id}`;

/** The object set of one modifier value: LocalContext + FromContext (ComponentModifierValue.GetCombinedContext). */
export function valueObjects(v: ModifierValue, extra?: readonly string[]): Set<string> {
  const set = new Set<string>();
  if (v.component) set.add(obj('Component', v.component));
  for (const [k, id] of Object.entries(v.context ?? {})) set.add(obj(k, id));
  const f = v.fromContext;
  if (f) {
    if (f.component) set.add(obj('Component', f.component));
    for (const [k, id] of Object.entries(f.context ?? {})) set.add(obj(k, id));
  }
  if (extra) for (const e of extra) set.add(e);
  return set;
}

export function combineContexts(a: QueryContext, b?: QueryContext): QueryContext {
  if (!b) return a;
  return { objects: new Set([...a.objects, ...b.objects]) };
}

// ---------------------------------------------------------------- context classes

/**
 * Object keys of each *ModifierContext class (the constructor arguments of the game's context, in PascalCase).
 * `Runtime` is the per-instance ContextObject (hunting animal, agility obstacle, ranching animal).
 */
export const CONTEXT_KEYS = {
  ArtisanAction: ['Component', 'Category', 'Recipe', 'Subcategory', 'Item'],
  CookingAction: ['Component', 'Category', 'Recipe', 'Item'],
  HerbloreAction: ['Component', 'Category', 'Recipe', 'Item'],
  MiningAction: ['Component', 'Category', 'Recipe', 'Item'],
  WoodcuttingAction: ['Component', 'Recipe', 'Category', 'Item', 'Effect'],
  FishingAction: ['Component', 'Recipe', 'Location', 'Item'],
  FiremakingAction: ['Component', 'Recipe', 'Item', 'Currency'],
  ThievingAction: ['Component', 'Recipe', 'RecipeType', 'Category'],
  HuntingAction: ['Component', 'Animal', 'Location', 'Tool', 'TrapType', 'Item', 'Runtime'],
  AgilityAction: ['Component', 'Course', 'Location', 'Path', 'Obstacle', 'Technique', 'Item', 'Runtime'],
  AstrologyAction: ['Component', 'Constellation', 'Event'],
  FarmingAction: ['Component', 'Recipe', 'Plot', 'Category', 'Item'],
  RanchingAction: ['Component', 'Animal', 'Item', 'Runtime'],
  GrainMill: ['Component', 'Recipe', 'Item'],
  GrainMillInventory: ['Component'],
  FiremakingBonfire: ['Component'],
  FishingBait: ['Component', 'Item'],
  BankInventory: ['Component'],
  Toolbelt: ['Component', 'SlotType', 'SlotCategory', 'Item'],
  ItemBurying: ['Component', 'Item', 'Currency'],
  ItemSale: ['Component', 'Item', 'Currency'],
  OfflineProgress: ['Component'],
  Experience: ['Component'],
  /** Food stats (healing, auto eat, preservation): the food component and the selected item. */
  CombatFood: ['Component', 'Item'],
  /** Character stats (max hitpoints, combat levels, ...). Component of the player is "MelvorBase:Combat/Player". */
  Character: ['Component', 'CombatStyle', 'AttackStance', 'CombatLevel', 'CombatStat', 'DamageType', 'Effect', 'Element'],
} as const;

export type ContextKind = keyof typeof CONTEXT_KEYS;

/** camelCase args keyed like the game's context constructor parameters, e.g. { component, recipe, category, item }. */
export type ContextArgs = Partial<Record<string, string | null | undefined>>;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Low-level builder: exactly the objects given, nothing derived (like the game's nullable constructors).
 * Unknown arg names throw so typos do not silently produce non-matching contexts.
 */
export function contextFor(kind: ContextKind, args: ContextArgs): QueryContext {
  const allowed: readonly string[] = CONTEXT_KEYS[kind];
  const objects = new Set<string>();
  for (const [k, v] of Object.entries(args)) {
    if (v == null || k === 'skill') continue;
    const key = cap(k);
    if (!allowed.includes(key)) throw new Error(`contextFor(${kind}): unknown argument "${k}" (allowed: ${allowed.join(', ')})`);
    objects.add(obj(key, v));
  }
  return { objects };
}

// ---------------------------------------------------------------- derivation from game data

/** Component of each context kind, relative to the skill entity id. */
const COMPONENT_SUFFIX: Partial<Record<ContextKind, string>> = {
  ArtisanAction: 'Action', CookingAction: 'Action', HerbloreAction: 'Action', MiningAction: 'Action',
  WoodcuttingAction: 'Action', FishingAction: 'Action', FiremakingAction: 'Action', ThievingAction: 'Action',
  HuntingAction: 'Action', AgilityAction: 'Action', AstrologyAction: 'Action',
  FarmingAction: 'Passive', RanchingAction: 'Passive', Experience: 'Experience', Toolbelt: 'Toolbelt',
  FiremakingBonfire: 'Bonfire', FishingBait: 'BaitComponent', CombatFood: 'Food', Character: 'Player', GrainMill: 'GrainMill', GrainMillInventory: 'GrainMillInventory',
};

interface Lookup { [id: string]: Record<string, unknown> | undefined }
const cache = new WeakMap<GameData, Record<string, Lookup>>();

function lookups(data: GameData): Record<string, Lookup> {
  let l = cache.get(data);
  if (l) return l;
  const idx = (rows: readonly { id: string }[]): Lookup => {
    const m: Lookup = {};
    for (const r of rows) m[r.id] = r as unknown as Record<string, unknown>;
    return m;
  };
  const r = data.recipes;
  l = {
    artisan: idx(r.artisan), cooking: idx(r.cooking), herblore: idx(r.herblore), mining: idx(r.mining),
    woodcutting: idx(r.woodcutting), fishing: idx(r.fishing), firemaking: idx(r.firemaking), thieving: idx(r.thieving),
    animals: idx(r.hunting.animals), courses: idx(r.agility.courses), obstacles: idx(r.agility.obstacles),
    farming: idx(r.farming.recipes), plots: idx(r.farming.plots),
  };
  cache.set(data, l);
  return l;
}

/**
 * Builds the context the game's stats classes use for an action, deriving the dependent objects from the data the same
 * way the game's local-context rules do:
 *   Artisan/Cooking/Herblore/Mining/Woodcutting/Farming: recipe -> category (+ Artisan: subcategory)
 *   Fishing: recipe -> location        Thieving: recipe -> recipeType + category(location)
 *   Hunting: animal -> location, tool, trapType (+ Runtime = the animal)
 *   Agility: course -> location; obstacle -> technique (+ Runtime = the obstacle)
 *   Astrology: constellation; Farming: plot
 * `skill` (entity id) replaces `component` (default `<skill>/Action`, Farming/Ranching `/Passive`, Experience `/Experience`).
 * `item` adds the product item (use with stats whose variant is "item", see StatDef.variant); `currency` likewise.
 */
export function deriveContext(data: GameData, kind: ContextKind, args: ContextArgs): QueryContext {
  const a: Record<string, string | null | undefined> = { ...args };
  const L = lookups(data);
  const suffix = COMPONENT_SUFFIX[kind];
  if (!a.component && a.skill && suffix) a.component = `${a.skill}/${suffix}`;
  const recipe = (table: string) => (a.recipe ? (L[table]?.[a.recipe] as Record<string, string | undefined> | undefined) : undefined);
  switch (kind) {
    case 'ArtisanAction': { const r = recipe('artisan'); a.category ??= r?.category; a.subcategory ??= r?.subcategory; break; }
    case 'CookingAction': a.category ??= recipe('cooking')?.category; break;
    case 'HerbloreAction': a.category ??= recipe('herblore')?.category; break;
    case 'MiningAction': a.category ??= recipe('mining')?.category; break;
    case 'WoodcuttingAction': a.category ??= recipe('woodcutting')?.category; break;
    case 'FarmingAction': a.category ??= recipe('farming')?.category; break;
    case 'FishingAction': a.location ??= recipe('fishing')?.location; break;
    case 'ThievingAction': { const r = recipe('thieving'); a.recipeType ??= r?.recipeType; a.category ??= r?.category; break; }
    case 'HuntingAction': {
      const r = a.animal ? (L.animals?.[a.animal] as Record<string, string | undefined> | undefined) : undefined;
      a.location ??= r?.location; a.tool ??= r?.tool; a.trapType ??= r?.trapType;
      if (a.animal) a.runtime ??= runtimeObjectId('hunting', a.animal);
      break;
    }
    case 'AgilityAction': {
      const c = a.course ? (L.courses?.[a.course] as Record<string, string | undefined> | undefined) : undefined;
      a.location ??= c?.location;
      const o = a.obstacle ? (L.obstacles?.[a.obstacle] as Record<string, string | undefined> | undefined) : undefined;
      a.technique ??= o?.technique;
      if (a.obstacle) a.runtime ??= runtimeObjectId('agility', a.obstacle);
      break;
    }
    default: break;
  }
  return contextFor(kind, a);
}

/** Id of the per-instance runtime ContextObject of hunting animals / agility obstacles (value of the `Runtime` key). */
export const runtimeObjectId = (what: 'hunting' | 'agility', id: string): string => `${what}:${id}`;
