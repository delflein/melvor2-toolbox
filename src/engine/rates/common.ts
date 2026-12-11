/**
 * Shared helpers for the per-skill rate engines. Pure functions, no DOM.
 */
import type { GameData } from '../../data/types.ts';
import { buildIndex, type GameIndex } from '../../data/load.ts';
import type { PlayerState } from '../../model/player.ts';
import { allGuildStatus, collectModifierSources, evalCondition, ModifierEngine, type GuildStatus } from '../modifiers.ts';
import type { ActionRate, BankCoverage, BreakdownLine, CurrencyAmount, ItemAmount, SkillRates } from '../types.ts';

export const GOLD = 'MelvorBase:GoldPieces';
/** Godot default physics rate; the game's action timers run in ticks of 1000/60 ms. */
export const TICKS_PER_SECOND = 60;
export const TICK_MS = 1000 / TICKS_PER_SECOND;
export const HOUR_MS = 3_600_000;

/** Everything a rate engine needs, built once per (data, player). */
export interface RateContext {
  data: GameData;
  ix: GameIndex;
  player: PlayerState;
  engine: ModifierEngine;
  guild: Record<string, GuildStatus>;
  notes: string[];
}

export function createRateContext(data: GameData, player: PlayerState, ix: GameIndex = buildIndex(data)): RateContext {
  const { sources, notes } = collectModifierSources(data, player);
  return {
    data,
    ix,
    player,
    engine: new ModifierEngine(data, sources, player),
    guild: allGuildStatus(data, player),
    notes: [...notes],
  };
}

/** Same context with a different modifier engine (what-if: upgrades, gear swaps). */
export function withEngine(rc: RateContext, engine: ModifierEngine): RateContext {
  return { ...rc, engine };
}

/** .NET Math.Round default (banker's rounding). */
export function roundHalfEven(x: number): number {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * TickTimer.MSToTicks: (int)Math.Round(ms / tickInterval) (banker's rounding). The game's `WaitTime` setter throws for
 * values below one tick, so every real timer is >= 1 tick; the `max(1, ...)` clamp only guards degenerate inputs
 * (0 / negative intervals from extreme modifiers) against zero-time actions (division by zero, Infinity rates) and
 * never changes a value the game can actually produce.
 */
export function msToTicks(ms: number): number {
  return Math.max(1, roundHalfEven(ms / TICK_MS));
}

/** Real duration of a timer set to `ms` (quantized to whole ticks). */
export function quantizeMs(ms: number): number {
  return msToTicks(ms) * TICK_MS;
}

/**
 * Expected number of timer ticks to finish a craft of `steps` steps when every tick with more than one
 * step remaining has `skipChance` to complete 2 steps (ArtisanActionComponent.ActionTimerFiredHandler).
 */
export function expectedStepTicks(steps: number, skipChance: number): number {
  const p = Math.min(1, Math.max(0, skipChance));
  const e = [0, 1];
  for (let n = 2; n <= steps; n++) e[n] = 1 + p * e[n - 2]! + (1 - p) * e[n - 1]!;
  return e[Math.max(0, steps)] ?? 0;
}

export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function levelOf(player: PlayerState, skill: string): number {
  return player.skills[skill]?.level ?? 1;
}

/** Sell value in GP of one item (0 if it doesn't sell for GP). */
export function sellValue(ix: GameIndex, item: string): number {
  const s = ix.items.get(item)?.sellsFor;
  return s && s.currency === GOLD ? s.quantity : 0;
}

export function amountsGp(ix: GameIndex, amounts: readonly ItemAmount[]): number {
  let gp = 0;
  for (const a of amounts) gp += sellValue(ix, a.item) * a.quantity;
  return gp;
}

export function itemName(ix: GameIndex, item: string): string {
  return ix.items.get(item)?.name ?? item.replace(/^.*:/, '');
}

export function skillName(ix: GameIndex, skill: string): string {
  return ix.skills.get(skill)?.name ?? skill.replace(/^.*:/, '');
}

export interface RequirementStatus {
  /** null = cannot be evaluated from the save. */
  met: boolean | null;
  label: string;
}

type Req = { type: string; [k: string]: unknown };

const entityOf = (component: unknown): string => String(component ?? '').split('/')[0] ?? '';

/** Evaluates a normalized requirement ({type, ...data}). Unknown types return met: null. */
export function requirementStatus(rc: RateContext, req: Req): RequirementStatus {
  const { ix, player } = rc;
  switch (req.type) {
    case 'MelvorBase:Level': {
      const skill = entityOf(req.component);
      const level = Number(req.level ?? 1);
      return { met: levelOf(player, skill) >= level, label: `${skillName(ix, skill)} level ${level}` };
    }
    case 'MelvorBase:ShopPurchase': {
      const id = String(req.shopPurchase);
      const amount = Number(req.amount ?? 1);
      const name = ix.purchases.get(id)?.name ?? id.replace(/^.*:/, '');
      return { met: (player.shop[id] ?? 0) >= amount, label: `Shop: ${name}` };
    }
    case 'MelvorBase:MasteryGuildRank': {
      const skill = entityOf(req.component);
      const rank = String(req.rank);
      const status = rc.guild[skill];
      const name = ix.masteryRanks.get(rank)?.name ?? rank.replace(/^.*:/, '');
      const reached = status ? status.reachedRanks.includes(rank) : undefined;
      return { met: reached ?? null, label: `Mastery rank: ${name}` };
    }
    case 'MelvorBase:ToolbeltItemEquipped': {
      const skill = entityOf(req.component);
      const item = String(req.item);
      const equipped = Object.values(player.toolbelt[skill] ?? {}).some((e) => e.item === item);
      return { met: equipped, label: `Equip ${itemName(ix, item)} (toolbelt)` };
    }
    case 'MelvorBase:EquipmentItemEquipped': {
      const item = String(req.item);
      const equipped = Object.values(player.equipment).some((e) => e.item === item);
      return { met: equipped, label: `Equip ${itemName(ix, item)}` };
    }
    case 'MelvorBase:AstrologyMajorNodeUnlocked':
    case 'MelvorBase:AstrologyMinorNodeUnlocked': {
      // MajorNodeUnlockedCondition / MinorNodeUnlockedCondition: the node is unlocked in any constellation.
      const major = req.type.endsWith('MajorNodeUnlocked');
      const node = String(major ? req.majorNode : req.minorNode);
      const consts = (player.skillExtras['MelvorBase:Astrology']?.action as
        { constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined)?.constellations;
      const name = (rc.data.recipes.astrology.nodes.find((n) => n.id === node)?.name) ?? node.replace(/^.*:/, '');
      if (!consts) return { met: null, label: `Astrology ${major ? 'major' : 'minor'} node ${name}` };
      const met = Object.values(consts).some((c) => (major ? c.unlockedMajorNodes : c.unlockedMinorNodes).includes(node));
      return { met, label: `Astrology ${major ? 'major' : 'minor'} node ${name}` };
    }
    case 'MelvorBase:AgilityTechniqueLevel': {
      const r = evalCondition(req, player, rc.data);
      return { met: triToBool(r), label: `${itemName(ix, String(req.technique))} technique level ${Number(req.level ?? 1)}` };
    }
    case 'MelvorBase:AgilityNumTechniquesLevel': {
      const r = evalCondition(req, player, rc.data);
      return { met: triToBool(r), label: `${Number(req.numTechniques)} Agility techniques at level ${Number(req.level ?? 1)}` };
    }
    case 'MelvorBase:QuestStepActive':
    case 'MelvorBase:QuestTaskGoalActive':
    case 'MelvorBase:QuestComplete': {
      const quest = rc.data.quests.find((q) => q.id === String(req.quest))?.name ?? String(req.quest).replace(/^.*:/, '');
      const label = req.type.endsWith('QuestComplete') ? `Quest complete: ${quest}`
        : `Quest step active: ${quest} #${Number(req.step ?? 0) + 1}`;
      return { met: triToBool(evalCondition(req, player, rc.data)), label };
    }
    case 'MelvorBase:DemoLocked': return { met: false, label: 'Demo locked' }; // full game
    default: {
      // Statistic requirements (Item/AgilityCourse/AstrologyEvent/HuntingAnimal/HuntingAnimalSpecies/Enemy/Ranching/Slayer/
      // Dungeon/Value): `statistic >= value`, evaluated from the saved statistics.
      const tri = evalCondition(req, player, rc.data);
      const label = /Statistic|Species$/.test(req.type)
        ? `${String(req.statistic ?? req.type).replace(/^.*:/, '')} ${String(req[statKeyField(req.type)] ?? '').replace(/^.*:/, '')} >= ${Number(req.value ?? 0)}`.replace(/\s+/g, ' ')
        : req.type.replace(/^.*:/, '');
      return { met: triToBool(tri), label };
    }
  }
}

const triToBool = (t: 'yes' | 'no' | 'unknown'): boolean | null => (t === 'yes' ? true : t === 'no' ? false : null);
const statKeyField = (type: string): string => ({
  'MelvorBase:ItemStatistic': 'item', 'MelvorBase:AgilityCourseStatistic': 'course', 'MelvorBase:AstrologyEventStatistic': 'event',
  'MelvorBase:HuntingAnimalStatistic': 'animal', 'MelvorBase:HuntingAnimalSpecies': 'species', 'MelvorBase:EnemyStatistic': 'enemy',
  'MelvorBase:RanchingAnimalStatistic': 'animal', 'MelvorBase:SlayerMasterStatistic': 'master', 'MelvorBase:DungeonStatistic': 'dungeon',
} as Record<string, string>)[type] ?? '';

/**
 * All requirements (ConditionGroup semantics): a condition flagged `isOr` is OR-ed with the previous ones, groups are AND-ed.
 * A group is unmet when every member is known-unmet. Returns the first unmet group as reason.
 */
export function requirementsStatus(rc: RateContext, reqs: readonly unknown[] | undefined): { unlocked: boolean; reason?: string; levelRequired: number; skillLevelReq?: string } {
  const groups: Req[][] = [];
  for (const r of (reqs ?? []) as (Req & { isOr?: boolean })[]) {
    if (r.isOr && groups.length) groups[groups.length - 1]!.push(r);
    else groups.push([r]);
  }
  let levelRequired = 1;
  let reason: string | undefined;
  let unlocked = true;
  for (const g of groups) {
    const results = g.map((r) => requirementStatus(rc, r));
    const lv = g.filter((r) => r.type === 'MelvorBase:Level').map((r) => Number(r.level ?? 1));
    // Alternatives: the easiest level counts (only when every member is a level requirement, else it is no pure level gate).
    if (lv.length) levelRequired = Math.max(levelRequired, g.length === 1 || lv.length === g.length ? Math.min(...lv) : Math.max(...lv));
    if (results.every((s) => s.met === false)) {
      unlocked = false;
      reason ??= `Requires ${results.map((s) => s.label).join(' or ')}`;
    }
  }
  return { unlocked, reason, levelRequired };
}

/** One kind of toolbelt trigger event an action fires, with the expected number of fires per completed action. */
export interface TriggerFire {
  /** Trigger type id, e.g. 'MelvorBase:ArtisanPerformStep'. */
  type: string;
  perAction: number;
  /** Event properties the item's trigger filters (category, subcategory, recipe, recipeType, location, ...) are matched against. */
  props?: Record<string, string | boolean | undefined>;
  /** ArtisanPerformStep: the recipe's step count (items need steps >= trigger.minRecipeSteps). */
  steps?: number;
}

export interface ConsumableUse {
  item: string;
  /** Expected units used up per action. */
  perAction: number;
  /** Expected trigger fires per action before preservation. */
  fires: number;
  preservation: number;
  /** Units currently available: equipped (all toolbelts), or in the bank for food. */
  stock: number;
  /** Replaces the default explanation of the "Consumed" breakdown line (food). */
  detail?: string;
}

const TRIGGER_FILTER_KEYS = ['recipe', 'category', 'subcategory', 'location', 'recipeType', 'product', 'course', 'path', 'obstacle', 'currency'];

/**
 * Equipped toolbelt consumables of `skill`'s toolbelt used per action (ActiveToolbeltSlot.EquippedConsumesOnActivatedHandler:
 * every activation of any `consumesOn` trigger (after its own filters and `chance`) consumes one unit unless the slot's
 * Toolbelt PreservationChance saves it).
 */
export function toolbeltConsumption(rc: RateContext, skill: string, fires: readonly TriggerFire[]): ConsumableUse[] {
  const out: ConsumableUse[] = [];
  const slots = rc.player.toolbelt[skill];
  if (!slots || !fires.length) return out;
  const slotTypes = new Map(rc.data.toolbelt.slotTypes.map((t) => [t.id, t.category as string | undefined]));
  const stockOf = (item: string) => {
    let n = 0;
    for (const sl of Object.values(rc.player.toolbelt)) for (const e of Object.values(sl)) if (e.item === item) n += Math.max(0, e.quantity);
    return n;
  };
  for (const eq of Object.values(slots)) {
    if (!(eq.quantity > 0)) continue;
    const cap = rc.ix.items.get(eq.item)?.capabilities?.toolbelt as
      { fitsInSlot?: string; consumesOn?: ({ type: string; component?: string; chance?: number; minRecipeSteps?: number; successfulActionOnly?: boolean; failedActionOnly?: boolean } & Record<string, unknown>)[] } | undefined;
    if (!cap?.consumesOn?.length) continue;
    let nFires = 0;
    for (const t of cap.consumesOn) {
      if (entityOf(t.component) !== skill) continue;
      for (const f of fires) {
        if (f.type !== t.type) continue;
        if (t.minRecipeSteps != null && (f.steps ?? 0) < t.minRecipeSteps) continue;
        let ok = true;
        for (const k of TRIGGER_FILTER_KEYS) if (t[k] != null && f.props?.[k] !== t[k]) ok = false;
        if (typeof t.successfulActionOnly === 'boolean' && t.successfulActionOnly && f.props?.success !== true) ok = false;
        if (typeof t.failedActionOnly === 'boolean' && t.failedActionOnly && f.props?.success !== false) ok = false;
        if (!ok) continue;
        nFires += f.perAction * (t.chance ?? 1);
      }
    }
    if (nFires <= 0) continue;
    const slotType = cap.fitsInSlot ?? '';
    const ctx = rc.engine.ctx('Toolbelt', { skill, slotType, slotCategory: slotTypes.get(slotType), item: eq.item });
    const preservation = clamp01(rc.engine.stat({ type: 'MelvorBase:Toolbelt', name: 'PreservationChance' }, ctx).total);
    const prev = out.find((u) => u.item === eq.item);
    if (prev) { prev.fires += nFires; prev.perAction += nFires * (1 - preservation); continue; }
    out.push({ item: eq.item, perAction: nFires * (1 - preservation), fires: nFires, preservation, stock: stockOf(eq.item) });
  }
  return out;
}

/** Bank coverage for an action consuming `inputsPerAction` every `timePerActionMs`. */
export function bankCoverage(
  rc: RateContext,
  inputsPerAction: readonly ItemAmount[],
  timePerActionMs: number,
  xpPerAction: number,
  outputGpPerAction: number,
  consumables: readonly ConsumableUse[] = [],
  /** Expected time until the action stops by itself (thieving: the first death). Limits `runsForMs` when shorter. */
  stopsAfterMs?: number,
  /** Time until an equipped item the action cannot run without is used up (thieving chests: the lockpick). Limits `runsForMs` when shorter. */
  accessRunsOutMs?: number,
): BankCoverage {
  let actions = Infinity;
  let limitingItem: string | undefined;
  for (const a of inputsPerAction) {
    if (a.quantity <= 0) continue;
    const have = rc.player.bank.totals[a.item] ?? 0;
    const n = have / a.quantity;
    if (n < actions) {
      actions = n;
      limitingItem = a.item;
    }
  }
  // Consumables are reported separately (see BankCoverage.limitingConsumable): they never stop the action.
  let limitingConsumable: string | undefined;
  let consumableRunsOutMs: number | undefined;
  for (const c of consumables) {
    if (c.perAction <= 0) continue;
    const ms = (c.stock / c.perAction) * timePerActionMs;
    if (consumableRunsOutMs === undefined || ms < consumableRunsOutMs) { consumableRunsOutMs = ms; limitingConsumable = c.item; }
  }
  const extra = limitingConsumable !== undefined ? { limitingConsumable, consumableRunsOutMs } : {};
  // The first death ends the action: when it comes before the inputs run out it is the limit.
  const stops = stopsAfterMs !== undefined && Number.isFinite(stopsAfterMs) && stopsAfterMs >= 0 && timePerActionMs > 0 ? stopsAfterMs : undefined;
  const stopActions = stops !== undefined ? stops / timePerActionMs : Infinity;
  const lock = accessRunsOutMs !== undefined && Number.isFinite(accessRunsOutMs) && timePerActionMs > 0 ? accessRunsOutMs : undefined;
  const lockActions = lock !== undefined ? lock / timePerActionMs : Infinity;
  const byLock = lock !== undefined && lockActions < Math.min(actions, stopActions);
  if (byLock) {
    return {
      canMake: lockActions >= 1, runsForMs: lock!, actionsPossible: lockActions, totalXp: lockActions * xpPerAction, totalOutputGp: lockActions * outputGpPerAction,
      limitReason: 'lockpicks', ...(stops !== undefined ? { stopsAfterMs: stops } : {}), ...extra,
    };
  }
  const byDeath = stops !== undefined && stopActions < actions;
  if (byDeath) {
    return {
      canMake: true, runsForMs: stops!, actionsPossible: stopActions, totalXp: stopActions * xpPerAction, totalOutputGp: stopActions * outputGpPerAction,
      limitReason: 'death', stopsAfterMs: stops, ...extra,
    };
  }
  const note = stops !== undefined ? { stopsAfterMs: stops } : {};
  if (actions === Infinity) {
    return { canMake: true, runsForMs: Infinity, actionsPossible: Infinity, totalXp: Infinity, totalOutputGp: Infinity, ...note, ...extra };
  }
  const whole = Math.floor(actions + 1e-9);
  return {
    canMake: whole >= 1,
    runsForMs: actions * timePerActionMs,
    actionsPossible: actions,
    limitingItem,
    limitReason: 'inputs',
    totalXp: actions * xpPerAction,
    totalOutputGp: actions * outputGpPerAction,
    ...note,
    ...extra,
  };
}

/** Fills the derived per-hour fields of a row from its per-action values. */
export function finishRow(
  rc: RateContext,
  row: Omit<ActionRate, 'actionsPerHour' | 'xpPerHour' | 'outputGpPerHour' | 'inputGpPerHour' | 'netGpPerHour' | 'bank'>,
  /** Trigger events one action fires (for toolbelt consumables); see toolbeltConsumption. */
  fires: readonly TriggerFire[] = [],
  /** Consumables that are not toolbelt items (thieving food, from the bank) and the expected time until the action stops by itself. */
  extra: { uses?: readonly ConsumableUse[]; stopsAfterMs?: number; accessItems?: readonly string[] } = {},
): ActionRate {
  const perHour = row.timePerActionMs > 0 ? HOUR_MS / row.timePerActionMs : 0;
  const uses = [...toolbeltConsumption(rc, row.skill, fires), ...(extra.uses ?? [])];
  const consumables: ItemAmount[] = uses.map((u) => ({ item: u.item, quantity: u.perAction }));
  const currency: CurrencyAmount[] = (row.currencyPerAction ?? []).filter((c) => c.amount > 0);
  const goldOut = currency.filter((c) => c.currency === GOLD).reduce((t, c) => t + c.amount, 0);
  const outGp = amountsGp(rc.ix, row.outputsPerAction) + goldOut;
  const inGp = amountsGp(rc.ix, row.inputsPerAction) + amountsGp(rc.ix, consumables);
  const breakdown = [...row.breakdown];
  for (const u of uses) {
    breakdown.push({
      label: `Consumed: ${itemName(rc.ix, u.item)}`,
      value: u.detail ?? `${u.perAction.toFixed(4)} per action (${u.fires.toFixed(3)} triggers x ${fmtPct(1 - u.preservation)} not preserved); ${u.stock} equipped, lasts ${fmtMs((u.stock / u.perAction) * row.timePerActionMs)}`,
    });
  }
  // A lock the player opens with an equipped consumable (chest lockpick): when it is used up the access requirement fails and the action stops.
  // Toolbelt stacks are not refilled from the bank.
  const access = uses.find((u) => u.perAction > 0 && extra.accessItems?.includes(u.item));
  const accessRunsOutMs = access ? (access.stock / access.perAction) * row.timePerActionMs : undefined;
  const { currencyPerAction: _drop, ...rest } = row;
  return {
    ...rest,
    breakdown,
    ...(consumables.length ? { consumablesPerAction: consumables } : {}),
    ...(currency.length ? { currencyPerAction: currency } : {}),
    actionsPerHour: perHour,
    xpPerHour: row.xpPerAction * perHour,
    outputGpPerHour: outGp * perHour,
    inputGpPerHour: inGp * perHour,
    netGpPerHour: (outGp - inGp) * perHour,
    bank: bankCoverage(rc, row.inputsPerAction, row.timePerActionMs, row.xpPerAction, outGp, uses, extra.stopsAfterMs, accessRunsOutMs),
  };
}

export const fmtMs = (ms: number): string => `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')} s`;
export const fmtPct = (x: number): string => `${(x * 100).toFixed(1).replace(/\.0$/, '')}%`;

export function unsupported(skill: string, why: string): SkillRates {
  return { skill, rows: [], skillBonuses: {}, unsupported: why };
}

/**
 * Whether the game lists `obj` (recipe, location, course, area, enemy, shop purchase, ...): its `displayRequirements` (ConditionGroup
 * semantics, like `requirementsStatus`) must all be met. Absent -> true. A requirement that cannot be evaluated counts as met
 * (never hide something on a guess).
 */
export function isDisplayed(rc: RateContext, obj: { displayRequirements?: readonly unknown[] } | null | undefined): boolean {
  const reqs = obj?.displayRequirements;
  if (!reqs?.length) return true;
  const groups: Req[][] = [];
  for (const r of reqs as (Req & { isOr?: boolean })[]) {
    if (r.isOr && groups.length) groups[groups.length - 1]!.push(r);
    else groups.push([r]);
  }
  return groups.every((g) => g.some((r) => requirementStatus(rc, r).met !== false));
}

/**
 * Whether the game lists the action `actionId` of `skill`: DisplayRequirements of the recipe and of its parent (fishing location,
 * potion group, thieving area; agility: the course containing the path `actionId` + its location, `category` = location id).
 * A hidden parent hides its children. Unknown actions count as displayed.
 */
export function isActionDisplayed(rc: RateContext, skill: string, actionId: string, category?: string): boolean {
  const { data, ix } = rc;
  const r = data.recipes;
  const byId = <T extends { id: string }>(list: readonly T[], id: unknown): T | undefined => list.find((x) => x.id === id);
  if (skill === 'MelvorBase:Agility') {
    const course = r.agility.courses.find((c) => c.paths.includes(actionId) && (category === undefined || c.location === category));
    return isDisplayed(rc, course) && isDisplayed(rc, byId(r.agility.locations, course?.location));
  }
  const rec = ix.recipe(skill, actionId);
  if (!isDisplayed(rc, rec)) return false;
  if (skill === 'MelvorBase:Fishing') return isDisplayed(rc, byId(r.fishingLocations, rec?.location));
  if (skill === 'MelvorBase:Herblore') return isDisplayed(rc, byId(r.potionGroups, rec?.potionGroup));
  if (skill === 'MelvorBase:Thieving') return isDisplayed(rc, byId(r.thievingLocations, rec?.category));
  return true;
}
