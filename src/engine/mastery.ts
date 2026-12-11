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
 * Cheapest path (see `CheapestPath`): a plan is "how long to stay on which action". Every open task advanced by an
 * action finishes while staying there, so tasks sharing an action are done together (time on an action = its slowest
 * planned task). Found by a greedy search with pruning, seeded with the exact one-task-after-another optimum (group
 * knapsack DP), so it is never worse than that. Progress a task makes on another action of the plan is not added up,
 * so the time is an upper bound. "Gain N items" tasks with a drop chance below one per action are random: the plan
 * is simulated (seeded) for a median and a 10-90 % range.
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
  /** Compute the cheapest path (default true). Callers that only need `rowTasks` or task estimates skip it. */
  path?: boolean;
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
  /** Random drops: expected drop events per action (perAction / eventsPerAction = items per drop). */
  eventsPerAction?: number;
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
  /** Points of the task. */
  points: number;
  /** Expected hours on the step's action until this task is done (tasks of one action run in parallel). */
  hours: number;
  rowName: string;
  rowId: string;
  /** Random drop (finish time varies a lot). */
  random?: boolean;
}

/** 10 / 50 / 90 % quantiles and the mean of a simulated duration, in hours. */
export interface TimeSpread { p10: number; p50: number; p90: number; mean: number }

/** One action of the plan: stay on it for `hours`; its tasks finish along the way. */
export interface PathLeg {
  rowId: string;
  rowName: string;
  rowIcon?: string;
  /** Expected-rate hours on this action (until its slowest planned task is done). */
  hours: number;
  points: number;
  steps: PathStep[];
  /** Set when a task of the leg is a random drop. */
  spread?: TimeSpread;
  /** Bank-only: an input runs short when the legs are done in this order (shared inputs added up). */
  bankShort?: { item: string; name: string; need: number; have: number };
}

export interface CheapestPath {
  /** Missing points to the next rank. */
  missing: number;
  /** Flat list of the planned tasks (legs in order). */
  steps: PathStep[];
  /** The plan, one leg per action. */
  legs: PathLeg[];
  points: number;
  /** Sum of the legs' hours at expected rates. */
  totalHours: number;
  /** Simulated total when some task is a random drop. */
  spread?: TimeSpread;
  /** The best plan doing tasks strictly one after another (for comparison). */
  oneByOneHours: number;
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

interface Match { perAction: number; unit: string; approx?: string; eventsPerAction?: number }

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
      const ev = row.dropEventsPerAction?.[g.item as string];
      return q > 0 ? { perAction: q, unit: 'items gained', approx: 'Expected quantity of the item per action (drops with tiny chances give long estimates).', ...(ev && ev > 0 ? { eventsPerAction: ev } : {}) } : null;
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
        actionsToFinish: remaining! / m.perAction, approx: m.approx, ...(m.eventsPerAction ? { eventsPerAction: m.eventsPerAction } : {}),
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
  const path = nextRank && opts.path !== false ? cheapestPath(nextRank.missing, chains, bankOnly, rows, rowTasks, views, player.bank.totals, rc) : null;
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
function oneByOnePath(missing: number, chains: MasteryChain[], bankOnly: boolean): { steps: PathStep[]; reachable: boolean; excludedTasks: number; excludedPoints: number } {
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
  return { steps, reachable, excludedTasks, excludedPoints };
}

/** A task that can be finished on an action: expected hours there, and what the simulation needs. */
/** A task finishable on one action. Random drops: `chance` = drop events per action, `qty` = items per drop; `counter` = goal key (tiers sharing a counter). */
interface LegTask { taskId: string; name: string; points: number; hours: number; remaining: number; random: boolean; chance: number; qty: number; counter: string }
interface LegRow { row: ActionRate; tasks: LegTask[]; breaks: number[] }

const EPS = 1e-9;

/**
 * Cheapest plan with tasks of one action done together (see the module comment). `H` = hours per action; a task is
 * gained when some action of the plan finishes it within its hours.
 */
function cheapestPath(
  missing: number, chains: MasteryChain[], bankOnly: boolean,
  rows: readonly ActionRate[], rowTasks: Record<string, RowTaskAdvance[]>, views: Map<string, MasteryTaskView>,
  bank: Readonly<Record<string, number>>, rc: RateContext,
): CheapestPath {
  const base = oneByOnePath(missing, chains, bankOnly);
  const oneByOneHours = base.steps.reduce((s, x) => s + x.hours, 0);
  const usable = (v: MasteryTaskView | undefined): v is MasteryTaskView =>
    !!v && v.status !== 'done' && !!v.estimate && !v.estimate.locked && !v.blocked && (!bankOnly || v.bank?.feasible === true);

  const legRows: LegRow[] = [];
  for (const row of rows) {
    const adv = rowTasks[row.actionId];
    if (!adv || !row.unlocked || !(row.actionsPerHour > 0) || (bankOnly && !row.bank.canMake)) continue;
    const tasks: LegTask[] = [];
    for (const a of adv) {
      const v = views.get(a.taskId);
      if (!usable(v) || !(a.points > 0) || (bankOnly && a.actionsToFinish > row.bank.actionsPossible + EPS)) continue;
      const hours = a.actionsToFinish / row.actionsPerHour;
      if (!Number.isFinite(hours)) continue;
      const chance = a.eventsPerAction ?? a.perAction;
      tasks.push({
        taskId: a.taskId, name: a.name, points: a.points, hours, remaining: a.remaining,
        random: v.goalType === 'MelvorBase:ItemGained' && chance < 1,
        chance, qty: chance > 0 ? a.perAction / chance : 1, counter: v.goalKey ?? a.taskId,
      });
    }
    if (!tasks.length) continue;
    tasks.sort((x, y) => x.hours - y.hours);
    legRows.push({ row, tasks, breaks: [...new Set(tasks.map((t) => t.hours))] });
  }

  const taskPoints = new Map<string, number>();
  for (const lr of legRows) for (const t of lr.tasks) taskPoints.set(t.taskId, t.points);
  const allPoints = [...taskPoints.values()].reduce((a, b) => a + b, 0);
  const need = Math.min(Math.max(0, Math.ceil(missing)), allPoints);

  const gainedBy = (H: number[]): Set<string> => {
    const got = new Set<string>();
    legRows.forEach((lr, i) => { for (const t of lr.tasks) if (t.hours <= H[i]! + EPS) got.add(t.taskId); });
    return got;
  };
  const pointsOf = (got: Set<string>) => [...got].reduce((s, id) => s + (taskPoints.get(id) ?? 0), 0);
  const cost = (H: number[]) => H.reduce((a, b) => a + b, 0);

  /** Lower an action's hours to an earlier breakpoint (or 0) while the plan keeps enough points. */
  const prune = (H: number[]): number[] => {
    const h = H.slice();
    for (let improved = true; improved;) {
      improved = false;
      let best: { i: number; to: number; save: number } | null = null;
      legRows.forEach((lr, i) => {
        if (h[i]! <= 0) return;
        for (const b of [0, ...lr.breaks.filter((x) => x < h[i]! - EPS)]) {
          const trial = h.slice();
          trial[i] = b;
          if (pointsOf(gainedBy(trial)) >= need && (!best || h[i]! - b > best.save)) best = { i, to: b, save: h[i]! - b };
        }
      });
      if (best) { h[(best as { i: number }).i] = (best as { to: number }).to; improved = true; }
    }
    return h;
  };

  // Seed 1: the one-by-one optimum, each task on its own best action.
  const fromBase = legRows.map(() => 0);
  for (const st of base.steps) {
    const i = legRows.findIndex((lr) => lr.row.actionId === st.rowId);
    const t = i >= 0 ? legRows[i]!.tasks.find((x) => x.taskId === st.taskId) : undefined;
    if (t) fromBase[i] = Math.max(fromBase[i]!, t.hours);
  }
  // Seed 2: greedy, most new points per extra hour.
  const greedy = legRows.map(() => 0);
  for (let got = gainedBy(greedy); pointsOf(got) < need;) {
    let pick: { i: number; to: number; ratio: number } | null = null;
    legRows.forEach((lr, i) => {
      for (const b of lr.breaks) {
        if (b <= greedy[i]! + EPS) continue;
        const gain = lr.tasks.filter((t) => t.hours <= b + EPS && !got.has(t.taskId)).reduce((s, t) => s + t.points, 0);
        const ratio = gain / Math.max(EPS, b - greedy[i]!);
        if (gain > 0 && (!pick || ratio > pick.ratio)) pick = { i, to: b, ratio };
      }
    });
    if (!pick) break;
    greedy[(pick as { i: number }).i] = (pick as { to: number }).to;
    got = gainedBy(greedy);
  }
  const plans = [prune(greedy), ...(pointsOf(gainedBy(fromBase)) >= need ? [prune(fromBase)] : [])];
  const H = plans.reduce((a, b) => (cost(b) < cost(a) - EPS ? b : a));

  // Legs: each gained task on the planned action that finishes it soonest.
  const owner = new Map<string, { i: number; t: LegTask }>();
  legRows.forEach((lr, i) => {
    if (!(H[i]! > 0)) return;
    for (const t of lr.tasks) {
      if (t.hours > H[i]! + EPS) continue;
      const cur = owner.get(t.taskId);
      if (!cur || t.hours < cur.t.hours) owner.set(t.taskId, { i, t });
    }
  });
  const built: { leg: PathLeg; aph: number; tasks: LegTask[] }[] = [];
  legRows.forEach((lr, i) => {
    const mine = [...owner.values()].filter((o) => o.i === i).map((o) => o.t);
    if (!mine.length) return;
    const steps = mine.map((t): PathStep => ({
      taskId: t.taskId, name: t.name, points: t.points, hours: t.hours, rowName: lr.row.name, rowId: lr.row.actionId,
      ...(t.random ? { random: true } : {}),
    }));
    built.push({
      leg: {
        rowId: lr.row.actionId, rowName: lr.row.name, ...(lr.row.icon ? { rowIcon: lr.row.icon } : {}),
        hours: Math.max(...mine.map((t) => t.hours)), points: mine.reduce((s, t) => s + t.points, 0), steps,
      },
      aph: lr.row.actionsPerHour,
      tasks: mine,
    });
  });
  // Most points per hour first.
  built.sort((a, b) => b.leg.points / Math.max(EPS, b.leg.hours) - a.leg.points / Math.max(EPS, a.leg.hours));
  const legs = built.map((b) => b.leg);

  // Bank-only: the legs one after another from one bank (each action alone was checked above).
  if (bankOnly) {
    const left = new Map<string, number>();
    for (const b of built) {
      const row = legRows.find((lr) => lr.row.actionId === b.leg.rowId)!.row;
      const actions = b.leg.hours * row.actionsPerHour;
      for (const inp of row.inputsPerAction) {
        const have = left.get(inp.item) ?? bank[inp.item] ?? 0;
        const need = inp.quantity * actions;
        if (need > have + 1e-6 && !b.leg.bankShort) b.leg.bankShort = { item: inp.item, name: rc.ix.items.get(inp.item)?.name ?? inp.item, need, have };
        left.set(inp.item, Math.max(0, have - need));
      }
    }
  }

  let spread: TimeSpread | undefined;
  if (built.some((b) => b.tasks.some((t) => t.random))) {
    const sim = simulatePlan(built.map((b) => ({ aph: b.aph, tasks: b.tasks })));
    legs.forEach((l, k) => { if (l.steps.some((s) => s.random)) l.spread = sim.legs[k]; });
    spread = sim.total;
  }
  const steps = legs.flatMap((l) => l.steps);
  const points = steps.reduce((s, x) => s + x.points, 0);
  let excludedTasks = 0, excludedPoints = 0;
  for (const ch of chains) for (const v of ch.tiers) if (v.status !== 'done' && !usable(v as MasteryTaskView | undefined)) { excludedTasks++; excludedPoints += v.points; }
  return {
    missing,
    steps,
    legs,
    points,
    totalHours: legs.reduce((s, l) => s + l.hours, 0),
    ...(spread ? { spread } : {}),
    oneByOneHours,
    reachable: points >= missing,
    excludedTasks,
    excludedPoints,
    method: 'Tasks on the same action are done together: the time on an action lasts until its slowest task is done. Progress a task makes on another action of the plan is not added up, so at average rates the real time is at most this.',
  };
}

// ------------------------------------------------------------------------------------------------ simulation

const SIM_RUNS = 2000;

/** Small seeded PRNG (mulberry32): the same save always shows the same range. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample (Box-Muller). */
function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

/** Actions until `n` successes of chance `p` each (negative binomial, counting the successes). */
export function actionsForDrops(n: number, p: number, r: () => number): number {
  if (n <= 0) return 0;
  if (p >= 1) return n;
  if (n > 50) {
    const mean = n / p;
    return Math.max(n, mean + normal(r) * (Math.sqrt(n * (1 - p)) / p));
  }
  const lq = Math.log1p(-p);
  if (!(lq < 0)) return n / p;
  let k = 0;
  for (let i = 0; i < n; i++) k += Math.max(1, Math.ceil(Math.log(1 - r()) / lq));
  return k;
}

function quantiles(xs: number[]): TimeSpread {
  const s = xs.slice().sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { p10: q(0.1), p50: q(0.5), p90: q(0.9), mean: s.reduce((a, b) => a + b, 0) / s.length };
}

export interface SimTask { hours: number; random: boolean; remaining: number; chance: number; qty: number; counter: string }

/**
 * Each leg lasts until its slowest task is done. A random task needs ceil(remaining / qty) drops at `chance` drops per
 * action (negative binomial); tiers sharing a counter are drawn cumulatively (the bigger tier waits for the further
 * drops only). Drops of different items are taken as independent. Other tasks take their expected time.
 */
export function simulatePlan(legs: { aph: number; tasks: SimTask[] }[], runs = SIM_RUNS): { total: TimeSpread; legs: TimeSpread[] } {
  const r = rng(0x5eed);
  const prepared = legs.map((l) => {
    const fixed = Math.max(0, ...l.tasks.filter((t) => !t.random).map((t) => t.hours));
    const groups = new Map<string, { chance: number; drops: number[] }>();
    for (const t of l.tasks) {
      if (!t.random) continue;
      const g = groups.get(t.counter) ?? { chance: t.chance, drops: [] };
      g.drops.push(Math.max(1, Math.ceil((t.remaining - EPS) / Math.max(EPS, t.qty))));
      groups.set(t.counter, g);
    }
    // per counter: the largest target, drawn as increments over the smaller ones (only the largest matters for the max)
    const counters = [...groups.values()].map((g) => ({ chance: g.chance, drops: Math.max(...g.drops) }));
    return { aph: l.aph, fixed, counters };
  });
  const per: number[][] = legs.map(() => []);
  const total: number[] = [];
  for (let k = 0; k < runs; k++) {
    let sum = 0;
    prepared.forEach((l, i) => {
      let h = l.fixed;
      for (const c of l.counters) h = Math.max(h, actionsForDrops(c.drops, c.chance, r) / l.aph);
      per[i]!.push(h);
      sum += h;
    });
    total.push(sum);
  }
  return { total: quantiles(total), legs: per.map(quantiles) };
}

/** Non-empty when all tiers have the same goal (except target), i.e. they share one progress counter. */
function goalSignatureOf(tiers: MasteryTaskView[]): boolean {
  const first = tiers[0]?.estimate;
  return tiers.every((t) => t.goalKey === tiers[0]!.goalKey && t.estimate?.rowId === first?.rowId);
}

export type { Tri };
