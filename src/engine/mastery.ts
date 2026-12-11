/**
 * Mastery tab view model (SPEC: Skill page -> Mastery tab).
 *
 * `computeMastery(rc, skill, { bankOnly })` turns the skill's Mastery Guild tasks into:
 *  - a header: points, rank, the next rank with its readable bonuses and the cheapest path to it,
 *  - chains (Novice -> Expert tiers linked by `linkedTask`) with the current tier and later tiers,
 *  - per open task: how its goal progress accrues on the skill's ActionRate rows -> best action, progress/hour,
 *    time to finish, points/hour (the UI sorts by time / points per hour / fraction done),
 *  - bank-only mode (best action limited to rows the bank can make, with how far the bank gets),
 *  - `rowTasks`: for every ActionRate row the open tasks it advances (row detail "every task this craft advances"),
 *  - `other`: tasks without a time estimate (unlock X, reach level, pets, quests ...) with requirement text and status.
 *  - `combos`: crafts that advance several open tasks at once. Since all matching tasks progress in parallel, sticking to
 *    one craft finishes them together; each combo shows the stopping point (the k quickest of its tasks) with the most
 *    points per hour, and the time the same tasks take one by one (each with its own best craft).
 *
 * Task completion and points come from `taskState` / `guildStatus` (src/engine/modifiers/guild.ts); nothing is
 * re-derived here. Rates come from `computeSkillRates` (rows are never recomputed).
 *
 * Game rules used (ActiveMasteryGuildTask / MasteryGuildComponent):
 *  - Every task's goal progresses in parallel (one craft advances all matching tasks at once).
 *  - A task whose `linkedTask` progresses raises its own progress to at least the linked task's (shared counter along a
 *    chain), so the time to reach tier k is the time for its own remaining count, not the sum of lower tiers.
 *
 * Cheapest path (see `CheapestPath`): tasks are treated as independent EXCEPT that tiers of one chain with the same
 * goal share their counter. Concurrent progress (one craft advancing several tasks of different chains) is NOT
 * credited, so the summed time is an upper bound. The minimum over "which chain prefixes to finish" is found exactly by
 * dynamic programming (group knapsack: minimise hours subject to points >= missing), not by a greedy heuristic.
 */
import type { GameData, MasteryBonus, MasteryGoal, MasteryTask, ModifierValue } from '../data/types.ts';
import { allRecipeRows } from '../data/load.ts';
import type { ActionRate } from './types.ts';
import { computeSkillRates } from './rates/index.ts';
import { amountsGp, clamp01, expectedStepTicks, type RateContext } from './rates/common.ts';
import { pointsForRank, taskState, type Tri } from './modifiers/guild.ts';
import { expectedHitsPerCut } from './rates/woodcutting.ts';

// ------------------------------------------------------------------------------------------------ view model

export interface MasteryOptions {
  /** Limit each task's best action to rows the current bank can make (and check the bank can finish the task). */
  bankOnly?: boolean;
}

/** One way (action row) to advance a task, with the numbers behind the ETA. */
export interface TaskEstimate {
  /** ActionRate row (skill row id) and name of the action. */
  rowId: string;
  rowName: string;
  rowIcon?: string;
  /** True when the row is not unlocked yet (only used when no unlocked row advances the task). */
  locked: boolean;
  lockedReason?: string;
  /** What one action of the row adds to the goal, e.g. "crafts", "skipped steps", "GP of items". */
  unit: string;
  /** Goal progress added per action (craft / cut / catch ...). */
  perAction: number;
  /** Goal progress per hour = perAction x row.actionsPerHour. */
  progressPerHour: number;
  /** Remaining goal progress at the time of the call. */
  remaining: number;
  hoursToFinish: number;
  /** Mastery points gained per hour of working on this task alone. */
  pointsPerHour: number;
  /** Caveat on how perAction was derived (undefined when exact). */
  approx?: string;
}

/** Bank-only details of a task (set when `bankOnly`). */
export interface TaskBankInfo {
  /** The bank can supply the whole remaining progress with `estimate`'s row. */
  feasible: boolean;
  /** Actions of the row the bank allows (Infinity when the row needs no inputs). */
  actionsPossible: number;
  /** Goal progress the bank can reach with that row (Infinity when not limited). */
  reachableProgress: number;
  /** (current progress + reachableProgress) / target, capped at 1. */
  reachableFraction: number;
  limitingItem?: string;
}

export interface MasteryTaskView {
  id: string;
  /** Readable goal, e.g. "Craft 150 Topaz Jewellery". */
  name: string;
  /** Tier (category id) and its readable name / points. */
  tier: string;
  tierName: string;
  points: number;
  goalType?: string;
  /** Goal without its target: tiers of a chain with equal keys share one progress counter. */
  goalKey?: string;
  /** Goal target / current progress / remaining (counts). Absent for tasks without a progress goal. */
  target?: number;
  progress?: number;
  remaining?: number;
  /** 0..1; for tasks without a counter 0 or 1. */
  fraction: number;
  status: 'done' | 'open' | 'unknown';
  /** Extra requirement of the task (condition goal) with its state, e.g. "Reach Smithing level 10". */
  condition?: { text: string; met: Tri };
  /** Previous tier of the chain. */
  linkedTask?: string;
  /** Best way to finish the goal; null when no ActionRate row advances it (or, in bank-only mode, the bank has no row). */
  estimate: TaskEstimate | null;
  /** Bank-only mode: restriction details. */
  bank?: TaskBankInfo;
  /** Bank-only mode: the unrestricted best action ("if the resources were available"), when different from `estimate`. */
  ideal?: TaskEstimate | null;
  /** Why there is no estimate: "no rate engine", "goal type not modelled" ... */
  noEstimateReason?: string;
  /** Open task that cannot progress until its condition is met (level, pet, ...): not used by the cheapest path. */
  blocked?: boolean;
}

export interface MasteryChain {
  /** Id of the first task of the chain. */
  id: string;
  /** Tiers in order Novice -> Expert (all tasks, incl. completed ones). */
  tiers: MasteryTaskView[];
  /** Index of the first uncompleted tier; null when the chain is done. */
  currentIndex: number | null;
  done: boolean;
  pointsEarned: number;
  pointsTotal: number;
}

/** Rows -> tasks they advance ("every task this craft advances"). */
export interface RowTaskAdvance {
  taskId: string;
  name: string;
  points: number;
  /** Goal progress added by one action of the row. */
  perAction: number;
  unit: string;
  remaining: number;
  /** Actions of this row needed to finish the task on its own. */
  actionsToFinish: number;
  approx?: string;
}

/** One craft that advances several open tasks at once (see the module comment). */
export interface CraftCombo {
  rowId: string;
  rowName: string;
  rowIcon?: string;
  /** Open, unblocked tasks this craft advances, quickest first; `hours` = time to finish with this craft alone. */
  tasks: { taskId: string; name: string; tierName: string; points: number; hours: number }[];
  /** Best stopping point: finishing the `count` quickest tasks gives `points` in `hours`. */
  best: { count: number; points: number; hours: number; pointsPerHour: number };
  /**
   * Hours to finish the same `best.count` tasks one by one, each with its own best craft. Tiers of one chain share their
   * counter, so per counter only the slowest tier counts.
   */
  separateHours: number;
  /** 1 - best.hours / separateHours (0.3 = 30 % less time). */
  saved: number;
}

export interface OtherTaskView {
  id: string;
  name: string;
  tier: string;
  tierName: string;
  points: number;
  /** Requirement text, e.g. "Unlock pet Momo", "Reach Smithing level 50". */
  requirement: string;
  met: Tri;
  status: 'done' | 'open' | 'unknown';
  /** Progress counter when the task has a goal that cannot be estimated. */
  progress?: number;
  target?: number;
  reason: string;
}

export interface BonusView {
  id: string;
  /** One readable line per reward (modifier text, custom description, items/currencies). */
  lines: string[];
}

export interface RankView {
  id: string;
  name: string;
  /** ceil(total task points x percent). */
  pointsRequired: number;
  bonuses: BonusView[];
}

export interface PathStep {
  taskId: string;
  name: string;
  /** Points this step adds (for a chain prefix: the tier's own points). */
  points: number;
  /** Hours attributed to this step (0 for lower tiers finished by the same counter). */
  hours: number;
  rowName: string;
  rowId: string;
}

export interface CheapestPath {
  /** Missing points to the next rank. */
  missing: number;
  steps: PathStep[];
  points: number;
  totalHours: number;
  /** False when the estimable open tasks do not add up to the missing points (steps then give the max reachable). */
  reachable: boolean;
  /** Open tasks left out because they have no estimate / are blocked / not feasible with the bank. */
  excludedTasks: number;
  excludedPoints: number;
  /** How the number was obtained; shown as the footnote of the path. */
  method: string;
}

export interface MasteryHeader {
  points: number;
  /** Upper bound when some tasks cannot be evaluated from the save (see GuildStatus). */
  maxPoints: number;
  totalPoints: number;
  uncertain: boolean;
  completeTasks: number;
  currentRank: RankView | null;
  /** Null at the top rank. */
  nextRank: (RankView & { missing: number }) | null;
  path: CheapestPath | null;
}

export interface MasteryView {
  skill: string;
  bankOnly: boolean;
  header: MasteryHeader;
  chains: MasteryChain[];
  /** Every open task with a progress goal that has an estimate or tried to (flat list for sorting). */
  openTasks: MasteryTaskView[];
  /** Tasks without an ETA (unlock X, reach level, pets, quests, goals not modelled). */
  other: OtherTaskView[];
  /** ActionRate row id -> open tasks it advances. */
  rowTasks: Record<string, RowTaskAdvance[]>;
  /** Crafts whose best stopping point finishes at least two tasks faster than one by one, most points per hour first. */
  combos: CraftCombo[];
  notes: string[];
}

// ------------------------------------------------------------------------------------------------ text helpers

/** Strips Melvor BBCode ([b], [color=..], [img ...]..[/img]) from game text. */
export function stripBBCode(s: string): string {
  return s.replace(/\[img[^\]]*\][^\[]*\[\/img\]/g, '').replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').replace(/\s*\n\s*/g, '; ').replace(/\s+/g, ' ').trim();
}

const humanize = (s: string): string => s.replace(/^.*:/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim();

interface Names { byId: Map<string, string> }
const NAME_CACHE = new WeakMap<GameData, Names>();

function namesOf(data: GameData): Names {
  let n = NAME_CACHE.get(data);
  if (n) return n;
  const byId = new Map<string, string>();
  const put = (rows: readonly { id: string; name?: string }[] | undefined) => {
    for (const r of rows ?? []) if (r.name && !byId.has(r.id)) byId.set(r.id, r.name);
  };
  const r = data.recipes;
  put(r.categories as never); put(r.subcategories as never); put(r.goalCategories as never);
  put(r.woodcuttingCategories as never); put(r.miningCategories as never); put(r.fishingLocations as never);
  put(r.thievingLocations as never); put(r.thievingTypes as never); put(r.hunting.locations as never);
  put(r.potionGroups as never); put(r.potionPotencies as never);
  put(data.items as never); put(data.currencies as never); put(data.pets as never);
  put(data.skills as never);
  n = { byId };
  NAME_CACHE.set(data, n);
  return n;
}

/** Readable name for an id: the skill's own recipe first (recipe ids repeat across skills), then global tables. */
function nameOf(rc: RateContext, skill: string, id: string | undefined): string {
  if (!id) return '';
  const rec = rc.ix.recipe(skill, id) as { name?: string } | undefined;
  if (rec?.name) return rec.name;
  return namesOf(rc.data).byId.get(id) ?? humanize(id);
}

/** Dictionary statistic value (statistic ids are unique across entities). 0 when the save has none. */
function statisticOf(p: RateContext['player'], id: string, key: string): number {
  for (const stats of Object.values(p.statistics ?? {})) {
    const v = stats[id];
    if (v && typeof v === 'object') return v[key] ?? 0;
  }
  return 0;
}

const entityOfComponent = (c: string | undefined): string | undefined => (c ? c.split('/')[0] : undefined);

/**
 * Formats one modifier value with the game's own template (data.modifierDescriptions) when one fits, else
 * "Stat name +x%". `ctxName` resolves context ids (items, categories...) to names. Exported for reuse (Improve tab, shop...).
 */
export function formatModifier(data: GameData, v: ModifierValue, ctxName?: (key: string, id: string) => string): string {
  const nm = (id: string): string => namesOf(data).byId.get(id) ?? humanize(id);
  const ctxKeys = Object.keys(v.context ?? {});
  let template: string | undefined;
  if (v.stat.group != null) {
    template = data.modifierDescriptions.global.find((t) => t.group === v.stat.group)?.template;
  } else {
    const cands = data.modifierDescriptions.component.filter((t) => t.stat.type === v.stat.type && t.stat.name === v.stat.name);
    const have = new Set(['Component', ...ctxKeys]);
    const plain = cands.filter((t) => !t.fromContextType);
    const fit = plain.filter((t) => (t.contextKeys ?? []).every((k) => have.has(k)));
    // Most specific template whose context keys we can all fill.
    template = [...fit].sort((a, b) => (b.contextKeys?.length ?? 0) - (a.contextKeys?.length ?? 0))[0]?.template ?? plain[0]?.template ?? cands[0]?.template;
  }
  if (!template) {
    const sign = v.value >= 0 ? '+' : '-';
    const pct = Math.abs(v.value) < 1 && !Number.isInteger(v.value);
    return `${humanize(v.stat.name ?? v.stat.group ?? '')} ${sign}${pct ? `${+(Math.abs(v.value) * 100).toFixed(2)}%` : +Math.abs(v.value).toFixed(2)}`;
  }
  const out = template.replace(/\{([^{}]*)\}/g, (_m, inner: string) => {
    if (inner.startsWith('Value:')) return formatValueSpec(inner.slice(6), v.value);
    const mm = /^(?:Local|From)Context\.([A-Za-z]+)(?:\.([A-Za-z]+))?(?:\.([A-Za-z]+))?$/.exec(inner);
    if (mm) {
      if (mm[1] === 'Component') {
        const e = entityOfComponent(v.component ?? v.fromContext?.component);
        return e ? nm(e) : '';
      }
      const id = v.context?.[mm[1]!];
      if (id) return ctxName ? ctxName(mm[1]!, id) : nm(id);
      return `selected ${mm[1]!.toLowerCase()}`;
    }
    return '';
  });
  return stripBBCode(out).replace(/\s+/g, ' ').trim();
}

/** The game's number format specs ("+0.##%;-#.##%", "cond:<0?-|>=0?+", "intervaltime:" ...). */
function formatValueSpec(spec: string, value: number): string {
  if (spec.startsWith('cond:')) {
    for (const part of spec.slice(5).split('|')) {
      const m = /^(<0|>=0)\?(.*)$/.exec(part);
      if (m && (m[1] === '<0' ? value < 0 : value >= 0)) return m[2]!;
    }
    return '';
  }
  if (spec.startsWith('intervaltime') || spec.startsWith('numbertime')) {
    const ms = Math.abs(value);
    return `${value < 0 ? '-' : ''}${ms >= 1000 ? `${+(ms / 1000).toFixed(2)} s` : `${+ms.toFixed(0)} ms`}`;
  }
  const sections = spec.split(';');
  const pos = sections[0]!;
  const neg = sections[1];
  const pattern = value < 0 && neg ? neg : pos;
  const isPct = pos.includes('%');
  const x = Math.abs(isPct ? value * 100 : value);
  const decimals = (/\.([0#]+)/.exec(pos)?.[1] ?? '').length;
  const text = (+x.toFixed(decimals)).toLocaleString('en-US', { maximumFractionDigits: decimals, useGrouping: pos.includes(',') });
  const sign = value < 0 ? (neg ? '' : '-') : pos.startsWith('+') ? '+' : '';
  const negSign = value < 0 && neg ? (pattern.startsWith('-') ? '-' : '') : '';
  return `${sign}${negSign}${text}${isPct ? '%' : ''}`;
}

/** Readable lines for a guild bonus (custom description, modifiers, item/currency rewards). */
export function formatGuildBonus(data: GameData, b: MasteryBonus): string[] {
  const lines: string[] = [];
  for (const v of b.rewards?.bonuses ?? []) lines.push(formatModifier(data, v));
  if (b.customDescription) {
    const t = stripBBCode(b.customDescription);
    if (t) lines.push(t);
  }
  const nm = namesOf(data).byId;
  for (const it of b.rewards?.items ?? []) lines.push(`${it.quantity} x ${nm.get(it.item) ?? humanize(it.item)}`);
  for (const c of b.rewards?.currencies ?? []) lines.push(`${c.quantity} ${nm.get(c.currency) ?? humanize(c.currency)}`);
  return lines;
}

// ------------------------------------------------------------------------------------------------ goal text

type Goal = MasteryGoal & Record<string, unknown>;
const str = (x: unknown): string | undefined => (typeof x === 'string' ? x : undefined);
const fmtNum = (n: number): string => n.toLocaleString('en-US');

export function describeGoal(rc: RateContext, skill: string, g: Goal): string {
  const n = (id: unknown) => nameOf(rc, skill, str(id));
  const max = g.maxProgress != null ? fmtNum(g.maxProgress) : '';
  const t = g.type.replace('MelvorBase:', '');
  switch (t) {
    case 'WoodcuttingCutTree': return `Cut ${max} ${n(g.recipe)}`;
    case 'WoodcuttingDamageTree': return `Deal ${max} damage to trees`;
    case 'WoodcuttingInstantCut': return `Instantly cut ${max} trees`;
    case 'MiningMineRock': return `Mine ${max} ${n(g.recipe)}`;
    case 'MiningEarlyBreak': return `Break ${max} rocks early`;
    case 'ActionGainItemValue': return `Gain items worth ${max} ${n(g.currency)}`;
    case 'FiremakingBurnRecipe': return `Burn ${max} ${n(g.recipe)}`;
    case 'FishingFishRecipe': return `Catch ${max} ${n(g.recipe)}`;
    case 'ArtisanCreateRecipe': {
      const what = str(g.recipe) ? n(g.recipe) : [g.subcategory, g.category].filter(Boolean).map((x) => n(x)).join(' / ') || 'items';
      return `${g.useOutputQuantity ? 'Create' : 'Craft'} ${max} ${what}`;
    }
    case 'ArtisanCreateRecipeGoalCategory': return `Craft ${max} ${n(g.goalCategory)}`;
    case 'ArtisanCompleteStep': return `Complete ${max} crafting steps${g.subcategory ? ` of ${n(g.subcategory)}` : ''}`;
    case 'ArtisanSkipStep': return `Skip ${max} crafting steps`;
    case 'ArtisanPreserveItem': return `Preserve ${max} ${n(g.item)}`;
    case 'CookRecipe': return `Cook ${max} ${str(g.recipe) ? n(g.recipe) : n(g.subcategory)}`;
    case 'PreserveCookingItem': return `Preserve ${max} ingredients while cooking`;
    case 'FarmingHarvestRecipe': return `Harvest ${max} ${n(g.recipe)}`;
    case 'RanchingPetAnimal': return `Pet animals ${max} times`;
    case 'HuntingTrapAnimalLocation': return `Trap ${max} animals in ${n(g.location)}`;
    case 'HuntingTrapAnimal': return `Trap ${max} ${n(g.animal)}${g.usingBait ? ' using bait' : g.withoutFail ? ' without failing' : ''}`;
    case 'ThievingPickpocketTargetType': return `Pickpocket ${max} ${n(g.targetType)} in ${n(g.location)}`;
    case 'HerbloreBrewPotionCategory': return `Brew ${max} ${n(g.potency)} ${n(g.category)}`;
    case 'HerbloreBrewPotionGroup': return `Brew ${max} ${n(g.potency)} ${n(g.potionGroup)}`;
    case 'ItemGained': return `Gain ${max} ${n(g.item)}`;
    case 'PreserveHerbloreItem': return `Preserve ${max} ${n(g.item)} while brewing`;
    default: return `${humanize(g.type)}${max ? ` x${max}` : ''}`;
  }
}

/** Text of a condition / trigger goal ("Reach Smithing level 10", "Unlock pet Momo" ...). */
function describeRequirement(rc: RateContext, skill: string, g: Goal): string {
  const n = (id: unknown) => nameOf(rc, skill, str(id));
  const t = g.type.replace('MelvorBase:', '');
  switch (t) {
    case 'Level': return `Reach ${n(entityOfComponent(str(g.component)))} level ${g.level}`;
    case 'PetUnlocked': return `Unlock pet ${n(g.pet)}`;
    case 'ToolbeltItemEquipped': return `Equip ${n(g.item)} in the toolbelt`;
    case 'EquipmentItemEquipped': return `Equip ${n(g.item)}`;
    case 'AstrologyMajorNodeUnlockCount': return `Unlock ${g.count} major node(s) in ${n(g.constellation)}`;
    case 'AstrologyMinorNodeUnlockCount': return `Unlock ${g.count} minor node(s) in ${n(g.constellation)}`;
    case 'HuntingMaxLevelAnimals': return `${g.count} animal(s) at journal level ${g.level}`;
    case 'HuntingUniqueRareSpeciesFound': return `Find ${g.count} unique rare species`;
    case 'HuntingUniqueCollectablesFound': return `Find ${g.count} unique collectables`;
    case 'AgilityTechniqueLevel': return `Reach ${n(g.technique)} technique level ${g.level}`;
    case 'AgilityNumTechniquesLevel': return `${g.numTechniques} techniques at level ${g.level}`;
    case 'AgilityShortcutsCreated': return `Create ${g.count} shortcuts`;
    case 'RanchingSameAnimalCount': return `Keep ${g.minimumCount} ${n(g.animal)}${g.sameEnclosure ? ' in one enclosure' : ''}`;
    case 'ValueStatistic': return `${humanize(String(g.statistic))} at least ${g.value}`;
    case 'ItemStatistic': return `${humanize(String(g.statistic))}: ${n(g.item)} at least ${g.value}`;
    default: {
      const key = ['course', 'event', 'animal', 'master', 'species'].find((k) => g[k] != null);
      if (g.statistic != null) return `${humanize(String(g.statistic))}${key ? `: ${n(g[key])}` : ''} at least ${g.value}`;
      return humanize(g.type);
    }
  }
}

// ------------------------------------------------------------------------------------------------ goal -> action metric

interface Match { perAction: number; unit: string; approx?: string }

/** Everything a goal handler needs about the skill; stat lookups are cached per (row, stat). */
interface Env {
  rc: RateContext;
  skill: string;
  statCache: Map<string, number>;
}

const CTX_KIND: Record<string, string> = {
  'MelvorBase:Smithing': 'ArtisanAction', 'MelvorBase:Crafting': 'ArtisanAction', 'MelvorBase:Fletching': 'ArtisanAction',
  'MelvorBase:Runecrafting': 'ArtisanAction', 'MelvorBase:Beastcrafting': 'ArtisanAction',
  'MelvorBase:Cooking': 'CookingAction', 'MelvorBase:Herblore': 'HerbloreAction', 'MelvorBase:Woodcutting': 'WoodcuttingAction',
  'MelvorBase:Mining': 'MiningAction', 'MelvorBase:Firemaking': 'FiremakingAction',
};

function stat(env: Env, row: ActionRate, name: string): number {
  const key = `${row.actionId}|${name}`;
  const hit = env.statCache.get(key);
  if (hit !== undefined) return hit;
  const kind = CTX_KIND[env.skill];
  let v = 0;
  if (kind) {
    const eng = env.rc.engine;
    v = eng.stat({ type: `MelvorBase:${kind}`, name }, eng.ctx(kind as never, { skill: env.skill, recipe: row.actionId })).total;
  }
  env.statCache.set(key, v);
  return v;
}

interface RecipeLike {
  id: string; category?: string; subcategory?: string; goalCategories?: string[]; steps?: number; potency?: string; potionGroup?: string;
  recipeType?: string; baseMaxHealth?: number; baseProductChance?: number; baseInterval?: number;
  ingredients?: { items?: { item: string; quantity: number }[] };
  products?: { item: string; quantity: number }[];
}

const same = (want: unknown, have: unknown): boolean => want == null || want === have;

/** Expected ingredient quantity of an artisan-like row that gets preserved per action (optionally one item only). */
function preservedPerAction(env: Env, row: ActionRate, r: RecipeLike, item: string | undefined): number {
  const p = clamp01(stat(env, row, 'PreservationChance'));
  const cost = stat(env, row, 'PercentIngredientCost');
  let q = 0;
  for (const ing of r.ingredients?.items ?? []) if (!item || ing.item === item) q += Math.max(1, Math.trunc(ing.quantity * (1 + cost)));
  return q * p;
}

function outputQuantity(row: ActionRate, r: RecipeLike): number {
  const products = new Set((r.products ?? []).map((p) => p.item));
  let q = 0;
  for (const o of row.outputsPerAction) if (products.has(o.item)) q += o.quantity;
  return q > 0 ? q : row.outputsPerAction.reduce((s, o) => s + o.quantity, 0);
}

/** Early-break probability per yield of a rock (MiningActionComponent: each hit rolls the yield chance; see mining.ts). */
function earlyBreakPerYield(env: Env, row: ActionRate, r: RecipeLike): number {
  const eng = env.rc.engine;
  const ctx = eng.ctx('MiningAction', { skill: env.skill, recipe: row.actionId });
  const g = (name: string) => eng.stat({ type: 'MelvorBase:MiningAction', name }, ctx).total;
  const p = clamp01((r.baseProductChance ?? 0) * (1 + g('PercentIncreaseRockBreakChance')));
  let progress = g('FlatMinimumProspecting');
  let survive = 1;
  for (let i = 0; i < 10000; i++) {
    survive *= 1 - p;
    if (progress + p >= 0.9999) break;
    progress += p;
  }
  return 1 - survive;
}

/**
 * Goal type -> how one action of `row` advances it (null when the row does not count). Unit strings are shown in the UI.
 * Every goal type of the non-combat skills in the game data is covered; combat goals have no rate engine.
 */
function matchGoal(env: Env, g: Goal, row: ActionRate): Match | null {
  const r = env.rc.ix.recipe(env.skill, row.actionId) as RecipeLike | undefined;
  const t = g.type.replace('MelvorBase:', '');
  switch (t) {
    case 'WoodcuttingCutTree':
      return row.actionId === g.recipe ? { perAction: 1, unit: 'cuts' } : null;
    case 'WoodcuttingDamageTree': {
      if (!r) return null;
      const eng = env.rc.engine;
      const ctx = eng.ctx('WoodcuttingAction', { skill: env.skill, recipe: row.actionId });
      const gs = (name: string) => eng.stat({ type: 'MelvorBase:WoodcuttingAction', name }, ctx).total;
      const hp = Math.max(1, Math.ceil(((r.baseMaxHealth ?? 1) + gs('FlatMaxHealth')) * (1 + gs('PercentMaxHealth'))));
      return { perAction: hp, unit: 'damage', approx: 'Damage per cut taken as the tree\'s health (overkill and double-damage hits not modelled).' };
    }
    case 'WoodcuttingInstantCut': {
      if (!r || (g.recipe != null && row.actionId !== g.recipe)) return null;
      const eng = env.rc.engine;
      const ctx = eng.ctx('WoodcuttingAction', { skill: env.skill, recipe: row.actionId });
      const gs = (name: string) => clamp01(eng.stat({ type: 'MelvorBase:WoodcuttingAction', name }, ctx).total);
      const hpStat = (name: string) => eng.stat({ type: 'MelvorBase:WoodcuttingAction', name }, ctx).total;
      const hp = Math.max(1, Math.ceil(((r.baseMaxHealth ?? 1) + hpStat('FlatMaxHealth')) * (1 + hpStat('PercentMaxHealth'))));
      const instant = gs('InstantCutChance');
      const hits = expectedHitsPerCut(hp, instant, gs('WeakSpotChance'), gs('DoubleDamageChance'));
      return { perAction: hits * instant, unit: 'instant cuts' };
    }
    case 'MiningMineRock':
      return row.actionId === g.recipe ? { perAction: 1, unit: 'rocks' } : null;
    case 'MiningEarlyBreak':
      if (!r) return null;
      return { perAction: earlyBreakPerYield(env, row, r), unit: 'early breaks', approx: 'Early break = a hit that yields before the rock\'s progress is full; the final hit counts like any other roll.' };
    case 'ActionGainItemValue': {
      if (g.currency !== 'MelvorBase:GoldPieces' && g.currency != null) return null;
      // Game (ActiveGainItemValueGoal): only items added to the bank count (quantity x sell value); currency gold does not. Optional item filter.
      const outs = g.item != null ? row.outputsPerAction.filter((o) => o.item === g.item) : row.outputsPerAction;
      const perAction = amountsGp(env.rc.ix, outs);
      return perAction > 0 ? { perAction, unit: 'GP of items', approx: 'Sell value of the items the action adds to the bank (currency gold not counted).' } : null;
    }
    case 'ItemGained': {
      const q = row.outputsPerAction.find((o) => o.item === g.item)?.quantity ?? 0;
      return q > 0 ? { perAction: q, unit: 'items gained', approx: 'Expected quantity of the item per action (drops with tiny chances give long estimates).' } : null;
    }
    case 'FiremakingBurnRecipe':
      return row.actionId === g.recipe ? { perAction: 1, unit: 'burns' } : null;
    case 'FishingFishRecipe':
      return row.actionId === g.recipe ? { perAction: 1, unit: 'catches', approx: 'Every cast counted, including junk rolls.' } : null;
    case 'ArtisanCreateRecipe': {
      if (!r || !same(g.recipe, r.id) || !same(g.category, r.category) || !same(g.subcategory, r.subcategory)) return null;
      return g.useOutputQuantity ? { perAction: outputQuantity(row, r), unit: 'items made' } : { perAction: 1, unit: 'crafts' };
    }
    case 'ArtisanCreateRecipeGoalCategory':
      return r?.goalCategories?.includes(String(g.goalCategory)) ? { perAction: 1, unit: 'crafts' } : null;
    case 'ArtisanCompleteStep': {
      if (!r || !same(g.subcategory, r.subcategory) || !same(g.category, r.category) || !same(g.recipe, r.id)) return null;
      const steps = Math.max(1, Math.trunc((r.steps ?? 1) + stat(env, row, 'FlatSteps')));
      return { perAction: steps, unit: 'steps', approx: 'Every step of a craft counted (steps skipped by a skip-step roll included).' };
    }
    case 'ArtisanSkipStep': {
      if (!r) return null;
      const steps = Math.max(1, Math.trunc((r.steps ?? 1) + stat(env, row, 'FlatSteps')));
      const skipped = steps - expectedStepTicks(steps, clamp01(stat(env, row, 'SkipStepChance')));
      return skipped > 0 ? { perAction: skipped, unit: 'skipped steps' } : null;
    }
    case 'ArtisanPreserveItem': {
      if (!r) return null;
      const q = preservedPerAction(env, row, r, str(g.item));
      return q > 0 ? { perAction: q, unit: `${nameOf(env.rc, env.skill, str(g.item))} preserved`, approx: 'Preserved ingredients = quantity x preservation chance.' } : null;
    }
    case 'CookRecipe': {
      if (!r || !same(g.recipe, r.id) || !same(g.subcategory, r.subcategory) || !same(g.category, r.category)) return null;
      return g.useOutputQuantity
        ? { perAction: outputQuantity(row, r), unit: 'items cooked', approx: 'Expected output quantity (burnt cooks excluded via the row\'s outputs).' }
        : { perAction: 1, unit: 'cooks' };
    }
    case 'PreserveCookingItem':
    case 'PreserveHerbloreItem': {
      if (!r) return null;
      const q = preservedPerAction(env, row, r, str(g.item));
      return q > 0 ? { perAction: q, unit: 'ingredients preserved', approx: 'Preserved ingredients = quantity x preservation chance.' } : null;
    }
    case 'HerbloreBrewPotionCategory':
      return r && same(g.category, r.category) && same(g.potency, r.potency) ? { perAction: 1, unit: 'potions' } : null;
    case 'HerbloreBrewPotionGroup':
      return r && same(g.potionGroup, r.potionGroup) && same(g.potency, r.potency) ? { perAction: 1, unit: 'potions' } : null;
    case 'FarmingHarvestRecipe':
      return row.actionId === g.recipe ? { perAction: 1, unit: 'harvests', approx: 'Rate of one plot.' } : null;
    case 'HuntingTrapAnimalLocation':
      return row.category === g.location ? { perAction: 1, unit: 'animals' } : null;
    case 'HuntingTrapAnimal':
      return row.actionId === g.animal
        ? { perAction: 1, unit: 'animals', approx: g.usingBait ? 'Needs bait in the trap.' : g.withoutFail ? 'Needs a streak without failed traps; treated as plain trapping.' : undefined }
        : null;
    case 'ThievingPickpocketTargetType':
      return r && row.category === g.location && r.recipeType === g.targetType ? { perAction: 1, unit: 'pickpockets' } : null;
    default:
      return null;
  }
}

/** Goal types that can be estimated at all (used for the reason text of the rest). */
const NO_ENGINE_REASON = 'No rate engine for this skill (combat is covered last).';

// ------------------------------------------------------------------------------------------------ main

interface Candidate { row: ActionRate; m: Match; perHour: number }

function goalSignature(g: Goal): string {
  const { maxProgress: _a, component: _b, ...rest } = g;
  return JSON.stringify(rest);
}

function toEstimate(c: Candidate, remaining: number, points: number): TaskEstimate {
  const hours = remaining / c.perHour;
  return {
    rowId: c.row.actionId,
    rowName: c.row.name,
    rowIcon: c.row.icon,
    locked: !c.row.unlocked,
    lockedReason: c.row.lockedReason,
    unit: c.m.unit,
    perAction: c.m.perAction,
    progressPerHour: c.perHour,
    remaining,
    hoursToFinish: hours,
    pointsPerHour: hours > 0 ? points / hours : Infinity,
    approx: c.m.approx,
  };
}

export function computeMastery(rc: RateContext, skillId: string, opts: MasteryOptions = {}): MasteryView | null {
  const { data, player } = rc;
  const skill = data.skills.find((s) => s.id === skillId);
  const guild = rc.guild[skillId];
  if (!skill || !guild) return null;
  const bankOnly = !!opts.bankOnly;

  const rates = computeSkillRates(rc, skillId);
  const rows = rates.rows;
  const env: Env = { rc, skill: skillId, statCache: new Map() };
  const catPoints = new Map(data.mastery.categories.map((c) => [c.id, c.basePoints]));
  const catName = new Map(data.mastery.categories.map((c) => [c.id, c.name ?? humanize(c.id)]));
  const taskById = new Map<string, MasteryTask>();
  for (const id of skill.masteryTaskIds) {
    const t = rc.ix.masteryTasks.get(id);
    if (t) taskById.set(id, t);
  }

  const rowTasks: Record<string, RowTaskAdvance[]> = {};
  const views = new Map<string, MasteryTaskView>();
  const other: OtherTaskView[] = [];
  const notes: string[] = [];
  if (rates.unsupported) notes.push(rates.unsupported);

  for (const task of taskById.values()) {
    const points = catPoints.get(task.category) ?? 0;
    const state = taskState(task, player, data);
    const prog = player.mastery[skillId]?.[task.id];
    // "Gain N of item X" tasks are a condition goal on the skill's ItemGained statistic (no progress goal): treat the
    // statistic as the counter so they get an ETA like any other goal.
    const cg = task.conditionGoal as Goal | undefined;
    const synth: Goal | undefined = !task.goal && !task.triggerGoal && cg?.type === 'MelvorBase:ItemStatistic' && String(cg.statistic).endsWith('ItemGained')
      ? { type: 'MelvorBase:ItemGained', maxProgress: cg.value as number, item: cg.item, statistic: cg.statistic } as Goal : undefined;
    const goal = (task.goal as Goal | undefined) ?? synth;
    const condGoal = synth ? undefined : cg;
    const trigGoal = task.triggerGoal as Goal | undefined;
    const status: MasteryTaskView['status'] = state === 'yes' ? 'done' : state === 'unknown' ? 'unknown' : 'open';

    // Condition part evaluated alone (taskState with the goal/trigger parts removed).
    const condState: Tri | undefined = condGoal ? taskState({ ...task, goal: undefined, triggerGoal: undefined }, player, data) : undefined;
    const condition = condGoal ? { text: describeRequirement(rc, skillId, condGoal), met: condState! } : undefined;

    const target = goal?.maxProgress;
    const progress = synth ? Math.min(statisticOf(player, String(synth.statistic), String(synth.item)), target ?? Infinity)
      : goal ? (prog?.complete && !trigGoal ? target ?? 0 : Math.min(prog?.progress ?? 0, target ?? Infinity)) : undefined;
    const remaining = goal && target != null ? Math.max(0, target - (progress ?? 0)) : undefined;

    const base = {
      id: task.id,
      name: goal ? describeGoal(rc, skillId, goal) : task.customDescription ? stripBBCode(task.customDescription) : trigGoal ? describeRequirement(rc, skillId, trigGoal) : condGoal ? describeRequirement(rc, skillId, condGoal) : humanize(task.id),
      tier: task.category,
      tierName: catName.get(task.category) ?? humanize(task.category),
      points,
    };

    const view: MasteryTaskView = {
      ...base,
      goalType: goal?.type,
      goalKey: goal ? goalSignature(goal) : undefined,
      target,
      progress,
      remaining,
      fraction: status === 'done' ? 1 : goal && target ? Math.min(1, (progress ?? 0) / target) : 0,
      status,
      condition,
      linkedTask: task.linkedTask,
      estimate: null,
    };
    views.set(task.id, view);
    if (status === 'done') continue;

    // Tasks that cannot be estimated -> "other" list.
    const goalDone = !!goal && (remaining ?? 0) <= 0;
    if (!goal || goalDone) {
      const req = goalDone && condGoal
        ? describeRequirement(rc, skillId, condGoal)
        : trigGoal ? describeRequirement(rc, skillId, trigGoal) : condGoal ? describeRequirement(rc, skillId, condGoal) : view.name;
      other.push({ ...base, requirement: req, met: state, status: status === 'unknown' ? 'unknown' : 'open', reason: goalDone ? 'Goal complete; waiting for its requirement.' : 'Requirement task: no progress counter.' });
      view.noEstimateReason = 'Requirement task';
      view.estimate = null;
      continue;
    }

    // Candidates over all rows.
    const cands: Candidate[] = [];
    for (const row of rows) {
      const m = matchGoal(env, goal, row);
      if (!m || !(m.perAction > 0) || !(row.actionsPerHour > 0)) continue;
      cands.push({ row, m, perHour: m.perAction * row.actionsPerHour });
      (rowTasks[row.actionId] ??= []).push({
        taskId: task.id, name: base.name, points, perAction: m.perAction, unit: m.unit, remaining: remaining!,
        actionsToFinish: remaining! / m.perAction, approx: m.approx,
      });
    }
    if (!cands.length) {
      view.noEstimateReason = rates.unsupported ? NO_ENGINE_REASON : `No ${skill.name ?? 'skill'} action advances "${humanize(goal.type)}" in the current model.`;
      other.push({ ...base, requirement: base.name, met: state, status: status === 'unknown' ? 'unknown' : 'open', progress, target, reason: view.noEstimateReason });
      continue;
    }

    const better = (a: Candidate | undefined, b: Candidate): Candidate => (!a || b.perHour > a.perHour ? b : a);
    let ideal: Candidate | undefined;
    for (const c of cands) if (c.row.unlocked) ideal = better(ideal, c);
    if (!ideal) for (const c of cands) ideal = better(ideal, c);
    const idealEst = toEstimate(ideal!, remaining!, points);

    if (!bankOnly) {
      view.estimate = idealEst;
    } else {
      // Rows the bank can make; feasible when the bank covers the remaining progress.
      let feasible: Candidate | undefined;
      let reach: Candidate | undefined;
      let reachProgress = -1;
      for (const c of cands) {
        if (!c.row.unlocked || !c.row.bank.canMake) continue;
        const rp = c.m.perAction * c.row.bank.actionsPossible;
        if (rp >= remaining! - 1e-9) feasible = better(feasible, c);
        if (rp > reachProgress) { reachProgress = rp; reach = c; }
      }
      const chosen = feasible ?? reach;
      if (chosen) {
        const rp = chosen.m.perAction * chosen.row.bank.actionsPossible;
        view.estimate = toEstimate(chosen, remaining!, points);
        view.bank = {
          feasible: !!feasible,
          actionsPossible: chosen.row.bank.actionsPossible,
          reachableProgress: rp,
          reachableFraction: target ? Math.min(1, ((progress ?? 0) + rp) / target) : 0,
          limitingItem: chosen.row.bank.limitingItem,
        };
      } else {
        view.estimate = null;
        view.bank = { feasible: false, actionsPossible: 0, reachableProgress: 0, reachableFraction: target ? (progress ?? 0) / target : 0 };
        view.noEstimateReason = 'The bank cannot make any action that advances this task.';
      }
      view.ideal = idealEst;
    }

    // A condition that gameplay cannot satisfy by itself (level, pet, ...) blocks the task.
    if (condGoal && condState !== 'yes' && !/Statistic|Species|Found|NodeUnlockCount|MaxLevelAnimals|ShortcutsCreated/.test(condGoal.type)) view.blocked = true;
  }

  // ------------------------------------------------------------------ chains
  const nextOf = new Map<string, string>();
  for (const t of taskById.values()) if (t.linkedTask && taskById.has(t.linkedTask)) nextOf.set(t.linkedTask, t.id);
  const chains: MasteryChain[] = [];
  for (const id of skill.masteryTaskIds) {
    const t = taskById.get(id);
    if (!t || (t.linkedTask && taskById.has(t.linkedTask))) continue; // not a chain head
    const tiers: MasteryTaskView[] = [];
    for (let cur: string | undefined = id; cur && views.has(cur); cur = nextOf.get(cur)) tiers.push(views.get(cur)!);
    const idx = tiers.findIndex((v) => v.status !== 'done');
    chains.push({
      id,
      tiers,
      currentIndex: idx < 0 ? null : idx,
      done: idx < 0,
      pointsEarned: tiers.filter((v) => v.status === 'done').reduce((s, v) => s + v.points, 0),
      pointsTotal: tiers.reduce((s, v) => s + v.points, 0),
    });
  }

  // ------------------------------------------------------------------ ranks
  const rankIds = skill.order.masteryGuildRanks ?? [];
  const ranks = rankIds.map((rid) => rc.ix.masteryRanks.get(rid)).filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => a.pointPercentRequired - b.pointPercentRequired);
  const rankView = (r: (typeof ranks)[number]): RankView => ({
    id: r.id,
    name: r.name ?? humanize(r.id),
    pointsRequired: pointsForRank(guild.totalPoints, r.pointPercentRequired),
    bonuses: data.mastery.bonuses
      .filter((b) => b.skill === skillId && (b.requirements ?? []).some((q) => q.type === 'MelvorBase:MasteryGuildRank' && q.rank === r.id))
      .map((b) => ({ id: b.id, lines: formatGuildBonus(data, b) })),
  });
  const cur = ranks.find((r) => r.id === guild.rankId);
  const nxt = ranks[(cur ? ranks.indexOf(cur) : -1) + 1];
  const nextRank = nxt ? { ...rankView(nxt), missing: Math.max(0, pointsForRank(guild.totalPoints, nxt.pointPercentRequired) - guild.points) } : null;

  const openTasks = [...views.values()].filter((v) => v.status !== 'done' && v.target != null && (v.remaining ?? 0) > 0);
  const path = nextRank ? cheapestPath(nextRank.missing, chains, bankOnly) : null;
  const combos = craftCombos(rows, rowTasks, views, bankOnly);

  return {
    skill: skillId,
    bankOnly,
    header: {
      points: guild.points,
      maxPoints: guild.maxPoints,
      totalPoints: guild.totalPoints,
      uncertain: guild.uncertain,
      completeTasks: guild.completeTasks,
      currentRank: cur ? rankView(cur) : null,
      nextRank,
      path,
    },
    chains,
    openTasks,
    other,
    rowTasks,
    combos,
    notes,
  };
}

// ------------------------------------------------------------------------------------------------ combos

/**
 * Crafts that finish several tasks together. Per unlocked row: its open, unblocked tasks sorted by time to finish with
 * this row; the best stopping point is the prefix (k quickest tasks) with the highest points per hour. In bank-only
 * mode a row needs inputs in the bank and only tasks the bank can finish with this row count.
 */
function craftCombos(rows: readonly ActionRate[], rowTasks: Record<string, RowTaskAdvance[]>, views: Map<string, MasteryTaskView>, bankOnly: boolean): CraftCombo[] {
  const out: CraftCombo[] = [];
  for (const row of rows) {
    const adv = rowTasks[row.actionId];
    if (!row.unlocked || !adv || adv.length < 2 || !(row.actionsPerHour > 0)) continue;
    if (bankOnly && !row.bank.canMake) continue;
    const tasks = adv
      .filter((a) => {
        const v = views.get(a.taskId);
        if (!v || v.blocked || v.status === 'done') return false;
        return !bankOnly || a.actionsToFinish <= row.bank.actionsPossible + 1e-9;
      })
      .map((a) => ({ taskId: a.taskId, name: a.name, tierName: views.get(a.taskId)!.tierName, points: a.points, hours: a.actionsToFinish / row.actionsPerHour }))
      .filter((t) => Number.isFinite(t.hours) && t.points > 0)
      .sort((a, b) => a.hours - b.hours);
    if (tasks.length < 2) continue;
    let pts = 0;
    let best: CraftCombo['best'] | null = null;
    tasks.forEach((t, i) => {
      pts += t.points;
      const pph = t.hours > 0 ? pts / t.hours : Infinity;
      if (!best || pph > best.pointsPerHour) best = { count: i + 1, points: pts, hours: t.hours, pointsPerHour: pph };
    });
    const b = best as CraftCombo['best'] | null;
    if (!b || b.count < 2 || !Number.isFinite(b.pointsPerHour)) continue;
    // One by one: each counter (tiers of a chain with the same goal key share one) with its own best craft.
    const perCounter = new Map<string, number>();
    for (const t of tasks.slice(0, b.count)) {
      const v = views.get(t.taskId)!;
      const h = v.estimate && !v.estimate.locked ? v.estimate.hoursToFinish : t.hours;
      const key = v.goalKey ?? t.taskId;
      perCounter.set(key, Math.max(perCounter.get(key) ?? 0, h));
    }
    const separateHours = [...perCounter.values()].reduce((x, y) => x + y, 0);
    const saved = separateHours > 0 ? 1 - b.hours / separateHours : 0;
    if (!(saved > 0.01)) continue;
    out.push({ rowId: row.actionId, rowName: row.name, ...(row.icon ? { rowIcon: row.icon } : {}), tasks, best: b, separateHours, saved });
  }
  return out.sort((a, b) => b.best.pointsPerHour - a.best.pointsPerHour);
}

// ------------------------------------------------------------------------------------------------ cheapest path

interface ChainOption { points: number; hours: number; steps: PathStep[] }

/**
 * Per chain: one option per usable prefix of open tiers (finish tiers up to k). Time = the tier's own time when the
 * goals of the tiers share one counter (same goal except the target), else the sum of the tiers' times.
 * Group knapsack DP over chains: dp[j] = least hours to gain at least j points.
 */
function cheapestPath(missing: number, chains: MasteryChain[], bankOnly: boolean): CheapestPath {
  const usable = (v: MasteryTaskView): boolean => !!v.estimate && !v.estimate.locked && !v.blocked && (!bankOnly || v.bank?.feasible === true);
  let excludedTasks = 0, excludedPoints = 0;
  const groups: ChainOption[][] = [];
  for (const ch of chains) {
    if (ch.done) continue;
    const opts: ChainOption[] = [];
    const acc: MasteryTaskView[] = [];
    let blockedAt = false;
    for (const v of ch.tiers) {
      if (v.status === 'done') continue;
      if (blockedAt || !usable(v)) { blockedAt = true; excludedTasks++; excludedPoints += v.points; continue; }
      acc.push(v);
      const sig = goalSignatureOf(acc);
      const hours = sig ? v.estimate!.hoursToFinish : acc.reduce((s, x) => s + x.estimate!.hoursToFinish, 0);
      opts.push({
        points: acc.reduce((s, x) => s + x.points, 0),
        hours,
        steps: acc.map((x, i) => ({
          taskId: x.id, name: x.name, points: x.points,
          hours: sig ? (i === acc.length - 1 ? hours : 0) : x.estimate!.hoursToFinish,
          rowName: x.estimate!.rowName, rowId: x.estimate!.rowId,
        })),
      });
    }
    if (opts.length) groups.push(opts);
  }

  const need = Math.max(0, Math.ceil(missing));
  const INF = Infinity;
  let dp: number[] = Array(need + 1).fill(INF);
  dp[0] = 0;
  const picks: ({ opt: ChainOption; from: number } | null)[][] = [];
  for (const opts of groups) {
    const next = dp.slice();
    const pick: ({ opt: ChainOption; from: number } | null)[] = Array(need + 1).fill(null);
    for (let j = 0; j <= need; j++) {
      if (dp[j] === INF) continue;
      for (const opt of opts) {
        const nj = Math.min(need, j + opt.points);
        const t = dp[j]! + opt.hours;
        if (t < next[nj]! - 1e-12) { next[nj] = t; pick[nj] = { opt, from: j }; }
      }
    }
    dp = next;
    picks.push(pick);
  }

  let target = need;
  let reachable = dp[need] !== INF;
  if (!reachable) {
    // Not enough estimable points: report the cheapest way to the most points that are reachable.
    let best = 0;
    for (let j = 0; j <= need; j++) if (dp[j] !== INF) best = j;
    target = best;
  }
  if (need === 0) reachable = true;
  const steps: PathStep[] = [];
  let j = target;
  for (let g = groups.length - 1; g >= 0; g--) {
    const p = picks[g]![j];
    if (p) { steps.push(...p.opt.steps); j = p.from; }
  }
  steps.reverse();
  const points = steps.reduce((s, x) => s + x.points, 0);
  return {
    missing,
    steps,
    points,
    totalHours: steps.reduce((s, x) => s + x.hours, 0),
    reachable,
    excludedTasks,
    excludedPoints,
    method: 'Exact minimum over which tasks to finish (tiers of a chain with the same goal share one counter). Tasks are timed one after another on their own best action; a craft that advances several tasks at once is not credited, so the real time is at most this.',
  };
}

/** Non-empty when all tiers have the same goal (except target), i.e. they share one progress counter. */
function goalSignatureOf(tiers: MasteryTaskView[]): boolean {
  const first = tiers[0]?.estimate;
  return tiers.every((t) => t.goalKey === tiers[0]!.goalKey && t.estimate?.rowId === first?.rowId);
}

export type { Tri };
