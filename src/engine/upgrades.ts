/**
 * Upgrades view model: "Obtainable now" rule, upgrade impact (Skill page -> Improve tab), gear check, bonus breakdown.
 * Also the building blocks for the dashboard's suggested goals (src/engine/goals.ts).
 *
 * Pure functions of (RateContext, skill). All rates come from computeSkillRates; a what-if is
 *   rc' = withEngine({ ...rc, player: patchedPlayer }, rc.engine.withChanges(addSources, removeIds))
 * so only the affected skill is recomputed. Base rates and the obtainability index are cached per RateContext / PlayerState.
 *
 * ---- "Obtainable now" (SPEC Dashboard -> Suggested goals) ----
 * An item (or shop purchase) is obtainable now when at least one of these holds. Requirements are evaluated STRICTLY:
 * a requirement the save cannot answer (quests, dungeon/slayer statistics, ...) counts as NOT met.
 *   buy    : a shop purchase providing the item whose requirements are met, buy limit not reached, and whose costs
 *            (currencies from the wallet, items from the bank) can be paid.
 *   craft  : an artisan / cooking / herblore / firemaking / grain-mill recipe with the item as product whose requirements
 *            are met and whose ingredients (items + currencies) are all available now.
 *   thieving: an unlocked thieving target (requirements + access requirements) with the item in a drop table.
 *   combat : an enemy in a combat area whose unlock requirements are met, enemy combat level <= player combat level *
 *            (1 + COMBAT_LEVEL_TOLERANCE) ("at or slightly above"; weaker enemies count too), enemy requirements met.
 *            Dungeons are not considered.
 * Combat level = the game's CombatStyle.ComputeCombatLevel: max over styles of floor(sum(level * ratio)), min 1, with the
 * ratios from the CombatStyle data (Melee .325 Atk + .325 Str + .25 Def; Ranged .4875 Rng + .25 Def; Magic .4875 Mag + .25 Def).
 * The same function is applied to enemies from their level table (Enemy.CombatLevel).
 */
import type { Costs, Enemy, Item, ModifierValue, Requirement, ShopPurchase, WeightedDrop } from '../data/types.ts';
import type { PlayerState } from '../model/player.ts';
import type { ModifierSource } from './modifiers.ts';
import { getStatDef } from './modifiers.ts';
import { resolveValues } from './modifiers/eval.ts';
import {
  GOLD, isActionDisplayed, isDisplayed, itemName, requirementStatus, sellValue, skillName, withEngine, type RateContext,
} from './rates/common.ts';
import { computeSkillRates } from './rates/index.ts';
import { pickMethod } from './rates/methods.ts';
import type { ActionRate, ItemAmount, SkillRates, SourceContribution } from './types.ts';

// ===================================================================================================== constants
/** Enemies up to this fraction above the player's combat level still count as lootable ("slightly above"). */
export const COMBAT_LEVEL_TOLERANCE = 0.10;
/** Gains at or below this are treated as zero. */
const EPS = 1e-9;

/** CombatStyle.CombatLevelRatios from the game data (the extracted game-data.json does not carry them). */
const COMBAT_RATIOS: Record<string, number>[] = [
  { 'MelvorBase:Attack': 0.325, 'MelvorBase:Strength': 0.325, 'MelvorBase:Defence': 0.25 },
  { 'MelvorBase:Ranged': 0.4875, 'MelvorBase:Defence': 0.25 },
  { 'MelvorBase:Magic': 0.4875, 'MelvorBase:Defence': 0.25 },
];

export function combatLevelFromLevels(level: (skill: string) => number): number {
  let best = 1;
  for (const ratios of COMBAT_RATIOS) {
    let sum = 0;
    for (const [skill, ratio] of Object.entries(ratios)) sum += level(skill) * ratio;
    best = Math.max(best, Math.floor(sum));
  }
  return best;
}

export const playerCombatLevel = (player: PlayerState): number =>
  combatLevelFromLevels((s) => player.skills[s]?.level ?? 1);

export const enemyCombatLevel = (e: Enemy): number =>
  e.levels ? combatLevelFromLevels((s) => e.levels[s] ?? 1) : e.combatLevel;

// ===================================================================================================== types
export type ObtainKind = 'owned' | 'buy' | 'craft' | 'thieving' | 'combat';

/** One way to get an item right now. */
export interface ObtainMethod {
  kind: ObtainKind;
  /** One line: "Buy for 10,000 gold", "Craft from bank: 2x Iron Bar", "Loot from Citizen (thieving), ~1.5%/steal". */
  how: string;
  /** Gold-equivalent cost used for ranking (buy: gold + item sell values; craft: input sell values; loot/owned: 0). */
  costGp: number;
  /** Currencies paid (buy) by currency id. */
  currencies?: Record<string, number>;
  /** Items paid (buy) / consumed (craft). */
  items?: ItemAmount[];
  /** Shop purchase / recipe / thieving target / enemy id. */
  sourceId?: string;
  /** Skill of the recipe / thieving target. */
  sourceSkill?: string;
  /** Loot: expected chance of the item per steal / kill. */
  chance?: number;
  /** Combat: the area (for the dashboard / UI link). */
  area?: string;
}

export interface UpgradeCost {
  kind: 'owned' | 'gold' | 'items' | 'craft' | 'loot';
  /** Display line: "owned", "10,000 gold", "5x Iron Bar", "craft from bank: ...", "loot from ...". */
  text: string;
  /** Gold-equivalent cost (see ObtainMethod.costGp). 0 when owned or looted. */
  gp: number;
}

export interface BestRow { actionId: string; name: string; xpPerHour: number; netGpPerHour: number }

export interface SkillMetrics {
  /** Unlocked row with the highest xp/h (null when no row is unlocked). */
  bestXp: BestRow | null;
  /** Unlocked row with the highest net gold/h. */
  bestGold: BestRow | null;
}

export interface UpgradeImpact {
  /** Stable id: "shop:<purchase>" | "toolbelt:<item>[:<slot>]". */
  id: string;
  kind: 'shop' | 'toolbelt' | 'potion';
  skill: string;
  name: string;
  icon?: string;
  /** Item (toolbelt / potion). */
  item?: string;
  /** Shop purchase id (shop). */
  purchase?: string;
  /** Toolbelt slot the item would go into. */
  slot?: string;
  /** Currently equipped item that would be replaced (toolbelt / potion slot occupied). */
  replaces?: { item: string; name: string };
  /** Relative change of the best xp/h row (0.05 = +5%). */
  xpGainPct: number;
  /** Relative change of the best net gold/h row. */
  goldGainPct: number;
  xpPerHourBefore: number;
  xpPerHourAfter: number;
  netGpPerHourBefore: number;
  netGpPerHourAfter: number;
  /** Best-xp row after the change (the row the gain is measured on). */
  bestRowAfter: string | null;
  cost: UpgradeCost;
  /** All ways to get it (best first). */
  methods: ObtainMethod[];
  /** One-line "what it gives" (bonus list). */
  gives: string;
}

export interface GearSwap {
  item: string;
  name: string;
  icon?: string;
  xpGainPct: number;
  goldGainPct: number;
  xpPerHourAfter: number;
  cost: UpgradeCost;
  methods: ObtainMethod[];
}

export interface GearSlotCheck {
  slot: string;
  slotName: string;
  /** Set when the slot is not unlocked yet (requirement label). */
  locked?: string;
  equipped: { item: string; name: string; icon?: string; quantity: number } | null;
  /** Relative xp/h change if the equipped item were removed (negative = it helps; 0 = no effect). */
  equippedContributionPct: number | null;
  /** Better owned / obtainable items for this slot, best xp gain first. */
  swaps: GearSwap[];
  /** True when nothing owned or obtainable beats the equipped item (or the slot has an item and no swap helps). */
  bestOwnedEquipped: boolean;
}

export type BonusGroup = 'toolbelt' | 'potion' | 'mastery-rank' | 'shop' | 'pet' | 'astrology' | 'agility' | 'other';

export interface BonusStatRow {
  /** Readable stat label (SkillRates.skillBonuses key), e.g. "XP %". */
  stat: string;
  /** Stat reference for STAT_DEFS lookup (percent stats are fractions, flat intervals ms). */
  statRef?: { type: string; name: string };
  total: number;
  /** Contributions grouped by source kind; only groups with sources. */
  groups: { group: BonusGroup; value: number; sources: SourceContribution[] }[];
}

export interface SkillImprove {
  skill: string;
  /** Current best rows. */
  base: SkillMetrics;
  bonusBreakdown: BonusStatRow[];
  /** Obtainable-now upgrades with a positive effect, best xp gain first. */
  upgrades: UpgradeImpact[];
  /** One entry per toolbelt slot of the skill. */
  gearCheck: GearSlotCheck[];
  /** Why nothing could be computed (skill without rate engine). */
  unsupported?: string;
}

// ===================================================================================================== helpers
const nf = (n: number): string => Math.round(n).toLocaleString('en-US');
const pctOf = (after: number, before: number): number =>
  before > EPS || before < -EPS ? (after - before) / Math.abs(before) : 0;
const cap = (s: string): string => s.replace(/^.*:/, '');

/** Strict requirement check: every requirement must be known and met. */
export function strictRequirements(rc: RateContext, reqs: readonly Requirement[] | readonly unknown[] | undefined): { met: boolean; reason?: string } {
  for (const r of reqs ?? []) {
    const s = requirementStatus(rc, r as { type: string });
    if (s.met !== true) return { met: false, reason: s.met === false ? `Requires ${s.label}` : `Cannot verify: ${s.label}` };
  }
  return { met: true };
}

const walletOf = (player: PlayerState, currency: string): number =>
  player.currencies[currency] ?? (currency === GOLD ? player.gold : 0);

interface Payment { ok: boolean; currencies: Record<string, number>; items: ItemAmount[]; gp: number }

/** Can the costs be paid from wallet + bank right now? */
function checkCosts(rc: RateContext, costs: Costs | undefined): Payment {
  const currencies: Record<string, number> = {};
  const items: ItemAmount[] = [];
  let ok = true;
  let gp = 0;
  for (const c of costs?.currencies ?? []) {
    currencies[c.currency] = (currencies[c.currency] ?? 0) + c.quantity;
    if (walletOf(rc.player, c.currency) < c.quantity) ok = false;
    if (c.currency === GOLD) gp += c.quantity;
  }
  for (const i of costs?.items ?? []) {
    items.push({ item: i.item, quantity: i.quantity });
    if ((rc.player.bank.totals[i.item] ?? 0) < i.quantity) ok = false;
    gp += sellValue(rc.ix, i.item) * i.quantity;
  }
  return { ok, currencies, items, gp };
}

function costsText(rc: RateContext, p: Payment): string {
  const parts: string[] = [];
  for (const [c, q] of Object.entries(p.currencies)) {
    const name = c === GOLD ? 'gold' : (rc.data.currencies.find((x) => x.id === c)?.name ?? cap(c)).toLowerCase();
    parts.push(`${nf(q)} ${name}`);
  }
  for (const i of p.items) parts.push(`${nf(i.quantity)}x ${itemName(rc.ix, i.item)}`);
  return parts.join(' + ') || 'free';
}

// ===================================================================================================== obtainability index
interface ObtainIndex {
  /** item -> methods (excluding 'owned'), best first. */
  byItem: Map<string, ObtainMethod[]>;
  combatLevel: number;
}

const indexCache = new WeakMap<PlayerState, { data: unknown; index: ObtainIndex }>();

function pushMethod(map: Map<string, ObtainMethod[]>, item: string, m: ObtainMethod): void {
  const list = map.get(item);
  if (list) list.push(m); else map.set(item, [m]);
}

const KIND_ORDER: Record<ObtainKind, number> = { owned: 0, buy: 1, craft: 2, thieving: 3, combat: 4 };

function dropChances(table: readonly WeightedDrop[] | undefined, outer = 1): Map<string, number> {
  const out = new Map<string, number>();
  const total = (table ?? []).reduce((s, d) => s + d.weight, 0);
  if (!(total > 0)) return out;
  for (const d of table!) out.set(d.item, (out.get(d.item) ?? 0) + (outer * d.weight) / total);
  return out;
}

const fmtChance = (c: number): string => (c >= 0.1 ? `${Math.round(c * 100)}%` : c >= 0.001 ? `${(c * 100).toFixed(1)}%` : `${(c * 100).toFixed(2)}%`);

function buildObtainIndex(rc: RateContext): ObtainIndex {
  const { data, ix, player } = rc;
  const byItem = new Map<string, ObtainMethod[]>();

  // ---- buy: shop purchases that provide items
  for (const p of data.shop.purchases) {
    for (const prov of p.provides?.items ?? []) {
      const m = shopMethod(rc, p);
      if (m) pushMethod(byItem, prov.item, m);
    }
  }

  // ---- craft
  const recipeTables: { rows: { id: string; name?: string; skill?: string; requirements?: Requirement[]; ingredients?: Costs; products?: { item: string; chance?: number }[]; product?: { item: string } }[] }[] = [
    { rows: data.recipes.artisan }, { rows: data.recipes.cooking }, { rows: data.recipes.herblore },
    { rows: data.recipes.firemaking }, { rows: data.recipes.grainMill.recipes },
  ];
  for (const t of recipeTables) {
    for (const r of t.rows) {
      const outs = [...(r.products ?? []).map((x) => x.item), ...(r.product ? [r.product.item] : [])];
      if (!outs.length) continue;
      if (!strictRequirements(rc, r.requirements).met) continue;
      if (r.skill && !isActionDisplayed(rc, r.skill, r.id)) continue;
      const pay = checkCosts(rc, r.ingredients);
      if (!pay.ok) continue;
      const where = r.skill ? ` (${skillName(ix, r.skill)})` : '';
      for (const item of new Set(outs)) {
        pushMethod(byItem, item, {
          kind: 'craft', costGp: pay.gp, items: pay.items, currencies: pay.currencies, sourceId: r.id, sourceSkill: r.skill,
          how: pay.items.length || Object.keys(pay.currencies).length ? `Craft${where} from bank: ${costsText(rc, pay)}` : `Craft${where}`,
        });
      }
    }
  }

  // ---- thieving targets
  for (const r of data.recipes.thieving) {
    if (!strictRequirements(rc, r.requirements).met || !strictRequirements(rc, r.accessRequirements).met) continue;
    if (!isActionDisplayed(rc, 'MelvorBase:Thieving', r.id)) continue;
    const chances = new Map<string, number>();
    const add = (m: Map<string, number>) => { for (const [k, v] of m) chances.set(k, (chances.get(k) ?? 0) + v); };
    add(dropChances(r.commonDropTable, r.baseCommonLootChance));
    add(dropChances(r.rareDropTable, r.baseRareLootChance));
    add(dropChances(r.completionDropTable, 1));
    for (const [item, chance] of chances) {
      pushMethod(byItem, item, {
        kind: 'thieving', costGp: 0, sourceId: r.id, sourceSkill: 'MelvorBase:Thieving', chance,
        how: `Loot from ${r.name} (Thieving), ~${fmtChance(chance)} per steal`,
      });
    }
  }

  // ---- combat
  const combatLevel = playerCombatLevel(player);
  const maxEnemy = combatLevel * (1 + COMBAT_LEVEL_TOLERANCE);
  for (const area of data.combat.areas) {
    if (!strictRequirements(rc, area.unlockRequirements).met || !isDisplayed(rc, area)) continue;
    for (const eid of area.enemies ?? []) {
      const e = ix.enemies.get(eid);
      if (!e || !e.drops || !isDisplayed(rc, e)) continue;
      if (enemyCombatLevel(e) > maxEnemy || !strictRequirements(rc, e.requirements).met) continue;
      const chances = new Map<string, number>();
      for (const f of e.drops.fixedItems ?? []) chances.set(f.item, 1);
      for (const t of e.drops.itemTables ?? []) {
        for (const [k, v] of dropChances(t.table, t.chance)) chances.set(k, (chances.get(k) ?? 0) + v);
      }
      for (const [item, chance] of chances) {
        pushMethod(byItem, item, {
          kind: 'combat', costGp: 0, sourceId: e.id, area: area.id, chance,
          how: `Loot from ${e.name} in ${area.name ?? cap(area.id)} (combat), ~${fmtChance(chance)} per kill`,
        });
      }
    }
  }

  for (const list of byItem.values()) {
    list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (b.chance ?? 1) - (a.chance ?? 1) || a.costGp - b.costGp);
  }
  return { byItem, combatLevel };
}

/** Builds the buy method of a purchase when it is buyable now, else null. */
function shopMethod(rc: RateContext, p: ShopPurchase): ObtainMethod | null {
  const owned = rc.player.shop[p.id] ?? 0;
  if ((p.defaultBuyLimit ?? 0) > 0 && owned >= p.defaultBuyLimit!) return null;
  if (!strictRequirements(rc, p.requirements).met || !isDisplayed(rc, p)) return null;
  const pay = checkCosts(rc, p.costs);
  if (!pay.ok) return null;
  return {
    kind: 'buy', costGp: pay.gp, currencies: pay.currencies, items: pay.items, sourceId: p.id,
    how: `Buy for ${costsText(rc, pay)}`,
  };
}

function getIndex(rc: RateContext): ObtainIndex {
  const hit = indexCache.get(rc.player);
  if (hit && hit.data === rc.data) return hit.index;
  const index = buildObtainIndex(rc);
  indexCache.set(rc.player, { data: rc.data, index });
  return index;
}

/** All ways to get `item` now: owned first (when in the bank), then buy / craft / thieving / combat. Empty = not obtainable now. */
export function obtainMethods(rc: RateContext, item: string): ObtainMethod[] {
  const out: ObtainMethod[] = [];
  const have = rc.player.bank.totals[item] ?? 0;
  if (have > 0) out.push({ kind: 'owned', how: `Owned (${nf(have)} in bank)`, costGp: 0 });
  out.push(...(getIndex(rc).byItem.get(item) ?? []));
  return out;
}

/** The shop purchase's buy method when obtainable now, else null (purchases that provide bonuses rather than items). */
export function purchaseObtainable(rc: RateContext, purchaseId: string): ObtainMethod | null {
  const p = rc.ix.purchases.get(purchaseId);
  return p ? shopMethod(rc, p) : null;
}

const costOf = (m: ObtainMethod | undefined): UpgradeCost => {
  if (!m) return { kind: 'loot', text: 'not obtainable now', gp: 0 };
  switch (m.kind) {
    case 'owned': return { kind: 'owned', text: 'owned', gp: 0 };
    case 'buy': return { kind: Object.keys(m.currencies ?? {}).length && !m.items?.length ? 'gold' : 'items', text: m.how.replace(/^Buy for /, ''), gp: m.costGp };
    case 'craft': return { kind: 'craft', text: m.how, gp: m.costGp };
    default: return { kind: 'loot', text: m.how, gp: 0 };
  }
};

// ===================================================================================================== what-if machinery
const baseCache = new WeakMap<RateContext, Map<string, { rates: SkillRates; metrics: SkillMetrics }>>();

export function metricsOf(rates: SkillRates): SkillMetrics {
  let bestXp: ActionRate | null = null;
  let bestGold: ActionRate | null = null;
  for (const r of rates.rows) {
    if (!r.unlocked) continue;
    if (!bestXp || r.xpPerHour > bestXp.xpPerHour) bestXp = r;
    const g = pickMethod(r, 'gold');
    if (!bestGold || g.netGpPerHour > bestGold.netGpPerHour) bestGold = g;
  }
  const row = (r: ActionRate | null): BestRow | null =>
    r ? { actionId: r.actionId, name: r.name, xpPerHour: r.xpPerHour, netGpPerHour: r.netGpPerHour } : null;
  return { bestXp: row(bestXp), bestGold: row(bestGold) };
}

/** Rates of the unchanged player, cached per RateContext and skill. */
export function baseRates(rc: RateContext, skill: string): { rates: SkillRates; metrics: SkillMetrics } {
  let m = baseCache.get(rc);
  if (!m) baseCache.set(rc, (m = new Map()));
  let hit = m.get(skill);
  if (!hit) {
    const rates = computeSkillRates(rc, skill);
    m.set(skill, (hit = { rates, metrics: metricsOf(rates) }));
  }
  return hit;
}

export interface WhatIf {
  add?: ModifierSource[];
  removeIds?: string[];
  /** Replaces the player used by the rate engines (shop purchases, toolbelt contents). */
  player?: PlayerState;
}

const setItemCache = new WeakMap<RateContext['data'], Set<string>>();
function setItemIds(rc: RateContext): Set<string> {
  let s = setItemCache.get(rc.data);
  if (!s) {
    s = new Set();
    for (const set of rc.data.equipment.setBonuses as unknown as { items: string[] }[]) for (const i of set.items) s.add(i);
    setItemCache.set(rc.data, s);
  }
  return s;
}

const setCache = new WeakMap<RateContext, Map<string, ModifierSource[]>>();

interface SetDef { id: string; name: string; items: string[]; appliesTo?: string[]; bonuses: { itemCount: number; modifiers: ModifierValue[] }[] }

/**
 * Set-bonus sources for `player` (same rule as collectModifierSources: a tier is active when >= itemCount distinct items of the
 * set are equipped in a component the set applies to). Only toolbelts are derived from `player`; combat equipment is unchanged by
 * toolbelt what-ifs. Cached by toolbelt content (what-ifs repeat the same patch).
 */
function setSources(rc: RateContext, player: PlayerState): ModifierSource[] {
  let m = setCache.get(rc);
  if (!m) setCache.set(rc, (m = new Map()));
  const key = JSON.stringify(player.toolbelt);
  let hit = m.get(key);
  if (!hit) {
    hit = [];
    const gear = new Set(Object.values(player.equipment).map((e) => e.item));
    const belts = Object.entries(player.toolbelt).map(([skill, slots]) => ({ skill, items: new Set(Object.values(slots).filter((e) => e.quantity > 0).map((e) => e.item)) }));
    for (const set of rc.data.equipment.setBonuses as unknown as SetDef[]) {
      const applies = (c: string) => !set.appliesTo?.length || set.appliesTo.includes(c);
      const scopes: { suffix: string; count: number }[] = [];
      if (applies('MelvorBase:Combat/Equipment')) scopes.push({ suffix: '', count: set.items.filter((i) => gear.has(i)).length });
      for (const t of belts) if (applies(`${t.skill}/Toolbelt`)) scopes.push({ suffix: `:toolbelt:${t.skill}`, count: set.items.filter((i) => t.items.has(i)).length });
      for (const sc of scopes) {
        for (const tier of set.bonuses ?? []) {
          if (sc.count < tier.itemCount) continue;
          const values = resolveValues(tier.modifiers, player);
          if (values.length) hit.push({ id: `set:${set.id}:${tier.itemCount}${sc.suffix}`, kind: 'set-bonus', label: `${set.name} set (${tier.itemCount} pieces)`, values, multiplier: 1 });
        }
      }
    }
    m.set(key, hit);
  }
  return hit;
}

/** The rate context under the change (set bonuses re-derived when the toolbelt changes). */
export function whatIfContext(rc: RateContext, change: WhatIf): RateContext {
  let add = change.add ?? [];
  let removeIds = change.removeIds ?? [];
  if (change.player && change.player.toolbelt !== rc.player.toolbelt) {
    // Toolbelt contents changed: re-derive every `set:*` source (a swap can complete or break a set).
    const fresh = setSources(rc, change.player);
    removeIds = [...removeIds, ...rc.engine.sources.filter((x) => x.id.startsWith('set:')).map((x) => x.id)];
    add = [...add, ...fresh];
  }
  return withEngine(change.player ? { ...rc, player: change.player } : rc, rc.engine.withChanges(add, removeIds));
}

/** Recomputes only `skill` under the change. */
export function whatIfRates(rc: RateContext, skill: string, change: WhatIf): { rates: SkillRates; metrics: SkillMetrics } {
  const rates = computeSkillRates(whatIfContext(rc, change), skill);
  return { rates, metrics: metricsOf(rates) };
}

export interface Delta {
  xpGainPct: number;
  goldGainPct: number;
  xpBefore: number; xpAfter: number; gpBefore: number; gpAfter: number;
  bestRowAfter: string | null;
}

export function deltaOf(before: SkillMetrics, after: SkillMetrics): Delta {
  const xb = before.bestXp?.xpPerHour ?? 0, xa = after.bestXp?.xpPerHour ?? 0;
  const gb = before.bestGold?.netGpPerHour ?? 0, ga = after.bestGold?.netGpPerHour ?? 0;
  return { xpGainPct: pctOf(xa, xb), goldGainPct: pctOf(ga, gb), xpBefore: xb, xpAfter: xa, gpBefore: gb, gpAfter: ga, bestRowAfter: after.bestXp?.name ?? null };
}

/** Gains below 0.1% are noise (treated as no gain). */
const GAIN_EPS = 0.001;

/** Positive effect without costing xp/h (a gold-only gain must not lower the best xp/h). */
const hasGain = (d: Delta): boolean => d.xpGainPct > GAIN_EPS || (d.goldGainPct > GAIN_EPS && d.xpGainPct > -GAIN_EPS);

// ---- modifier values -> text
const humanize = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\bX P\b/, 'XP').replace(/\bG P\b/, 'GP');

/** "+10% Percent XP Gained" style summary of a bonus list (stat name humanized; % when the stat is a percentage). */
export function describeBonuses(values: readonly ModifierValue[] | undefined, max = 4): string {
  if (!values?.length) return 'no modifiers';
  const parts = values.slice(0, max).map((v) => {
    const label = v.stat.group != null ? humanize(v.stat.group.replace(/^Global/, 'Global ')) : humanize(v.stat.name ?? '');
    const isPct = v.stat.group != null ? /Percent|Chance/.test(v.stat.group) : !!getStatDef({ type: v.stat.type!, name: v.stat.name! })?.isPercent;
    const val = isPct ? `${v.value > 0 ? '+' : ''}${(v.value * 100).toFixed(2).replace(/\.?0+$/, '')}%` : `${v.value > 0 ? '+' : ''}${v.value}`;
    return `${val} ${label}`;
  });
  return parts.join(', ') + (values.length > max ? ` (+${values.length - max} more)` : '');
}

// ===================================================================================================== candidates
interface ToolbeltCandidate {
  item: Item;
  slot: string;
  slotType: string;
  isPotion: boolean;
  methods: ObtainMethod[];
}

const toolbeltSource = (item: Item, isPotion: boolean, skill: string, data: RateContext['data']): ModifierSource => ({
  id: `toolbelt:${item.id}`,
  kind: isPotion ? 'potion' : 'toolbelt',
  label: `${item.name} (${data.skills.find((s) => s.id === skill)?.name ?? skill} ${isPotion ? 'potion' : 'toolbelt'})`,
  values: item.capabilities!.toolbelt!.bonuses ?? [],
  multiplier: 1,
});

function patchToolbelt(player: PlayerState, skill: string, slot: string, item: string): PlayerState {
  return { ...player, toolbelt: { ...player.toolbelt, [skill]: { ...player.toolbelt[skill], [slot]: { item, quantity: 1 } } } };
}

/** Rate context with `item` in toolbelt slot `slot` of `skill` (replacing what is there). */
export function toolbeltSwapContext(rc: RateContext, skill: string, slot: string, item: Item, quantity = 1): RateContext {
  const cur = (rc.player.toolbelt[skill] ?? {})[slot];
  const player = patchToolbelt(rc.player, skill, slot, item.id);
  player.toolbelt[skill]![slot] = { item: item.id, quantity: Math.max(1, quantity) };
  return whatIfContext(rc, {
    add: [toolbeltSource(item, (item.capabilities?.toolbelt?.fitsInSlot ?? '').endsWith('Potion'), skill, rc.data)],
    removeIds: cur ? [`toolbelt:${cur.item}`] : [],
    player,
  });
}

function toolbeltCandidates(rc: RateContext, skill: string): ToolbeltCandidate[] {
  const sk = rc.ix.skills.get(skill);
  if (!sk) return [];
  const equipped = player_equipped(rc.player, skill);
  const equippedIds = new Set(Object.values(equipped).map((e) => e.item));
  const slotsByType = new Map<string, string[]>();
  for (const sid of sk.toolbeltSlots) {
    const slot = rc.ix.toolbeltSlots.get(sid);
    if (!slot) continue;
    if (!strictRequirements(rc, slot.unlockRequirements).met && !equipped[sid]) continue;
    (slotsByType.get(slot.fitsType) ?? slotsByType.set(slot.fitsType, []).get(slot.fitsType)!).push(sid);
  }
  const out: ToolbeltCandidate[] = [];
  const prefix = `${skill}/`;
  const inSet = setItemIds(rc);
  for (const item of rc.data.items) {
    const tb = item.capabilities?.toolbelt;
    if (!tb || !tb.bonuses?.length) continue;
    const slots = slotsByType.get(tb.fitsInSlot);
    if (!slots || equippedIds.has(item.id)) continue;
    // Skip items that cannot change this skill's rates (no bonus for the skill/global stat, not part of a set).
    if (!tb.bonuses.some((b) => b.stat.group != null || !b.component || b.component.startsWith(prefix)) && !inSet.has(item.id)) continue;
    if (!strictRequirements(rc, tb.requirements).met) continue;
    const methods = obtainMethods(rc, item.id);
    if (!methods.length) continue;
    const isPotion = tb.fitsInSlot.endsWith('Potion');
    // Prefer an empty slot of the type, else the first occupied one (for gear check every slot is evaluated separately).
    for (const slot of slots) out.push({ item, slot, slotType: tb.fitsInSlot, isPotion, methods });
  }
  return out;
}

const player_equipped = (player: PlayerState, skill: string) => player.toolbelt[skill] ?? {};

function evalToolbelt(rc: RateContext, skill: string, c: ToolbeltCandidate, base: SkillMetrics): { delta: Delta; replaces?: { item: string; name: string } } {
  const cur = player_equipped(rc.player, skill)[c.slot];
  const remove = cur ? [`toolbelt:${cur.item}`] : [];
  const { metrics } = whatIfRates(rc, skill, {
    add: [toolbeltSource(c.item, c.isPotion, skill, rc.data)],
    removeIds: remove,
    player: patchToolbelt(rc.player, skill, c.slot, c.item.id),
  });
  return { delta: deltaOf(base, metrics), replaces: cur ? { item: cur.item, name: itemName(rc.ix, cur.item) } : undefined };
}

/** Skill-relevant shop purchases that carry bonuses and can be bought now (next unit of the purchase). */
function shopCandidates(rc: RateContext, skill: string): { p: ShopPurchase; method: ObtainMethod }[] {
  const prefix = `${skill}/`;
  const out: { p: ShopPurchase; method: ObtainMethod }[] = [];
  for (const p of rc.data.shop.purchases) {
    const bonuses = p.provides?.bonuses;
    if (!bonuses?.length) continue;
    if (!bonuses.some((b) => b.stat.group != null || (b.component ?? '').startsWith(prefix))) continue;
    const method = shopMethod(rc, p);
    if (method) out.push({ p, method });
  }
  return out;
}

// ===================================================================================================== bonus breakdown
const GROUP_OF: Record<string, BonusGroup> = {
  toolbelt: 'toolbelt', potion: 'potion', 'mastery-rank': 'mastery-rank', shop: 'shop', pet: 'pet',
  astrology: 'astrology', 'astrology-event': 'astrology', agility: 'agility',
};
const GROUP_ORDER: BonusGroup[] = ['toolbelt', 'potion', 'mastery-rank', 'shop', 'pet', 'astrology', 'agility', 'other'];

/** SkillRates.skillBonuses regrouped by source kind. */
export function bonusBreakdown(rates: SkillRates): BonusStatRow[] {
  const rows: BonusStatRow[] = [];
  for (const [stat, st] of Object.entries(rates.skillBonuses)) {
    const groups = new Map<BonusGroup, { value: number; sources: SourceContribution[] }>();
    for (const s of st.sources) {
      const g = GROUP_OF[s.kind] ?? 'other';
      const e = groups.get(g) ?? { value: 0, sources: [] };
      e.value += s.value;
      e.sources.push(s);
      groups.set(g, e);
    }
    rows.push({
      stat, statRef: st.stat, total: st.total,
      groups: GROUP_ORDER.filter((g) => groups.has(g)).map((g) => ({ group: g, ...groups.get(g)! })),
    });
  }
  return rows;
}

// ===================================================================================================== main entry
export interface ImproveOptions {
  /** Skip the per-slot "what if removed" contribution (used by the dashboard). Default true = compute it. */
  contributions?: boolean;
}

const improveCache = new WeakMap<RateContext, Map<string, SkillImprove>>();

/** Everything the Improve tab shows for `skill`. */
export function improveSkill(rc: RateContext, skill: string, opts: ImproveOptions = {}): SkillImprove {
  const wantContrib = opts.contributions !== false;
  const cacheKey = `${skill}|${wantContrib}`;
  let cache = improveCache.get(rc);
  if (!cache) improveCache.set(rc, (cache = new Map()));
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const base = baseRates(rc, skill);
  const empty: SkillImprove = { skill, base: base.metrics, bonusBreakdown: [], upgrades: [], gearCheck: [], unsupported: base.rates.unsupported };
  if (base.rates.unsupported) { cache.set(cacheKey, empty); return empty; }

  const sk = rc.ix.skills.get(skill)!;
  const upgrades: UpgradeImpact[] = [];

  // (a) shop purchases with bonuses for this skill
  for (const { p, method } of shopCandidates(rc, skill)) {
    const owned = rc.player.shop[p.id] ?? 0;
    const src: ModifierSource = { id: `shop:${p.id}`, kind: 'shop', label: `Shop: ${p.name}`, values: p.provides!.bonuses!, multiplier: owned + 1 };
    const { metrics } = whatIfRates(rc, skill, { add: [src], player: { ...rc.player, shop: { ...rc.player.shop, [p.id]: owned + 1 } } });
    const d = deltaOf(base.metrics, metrics);
    if (!hasGain(d)) continue;
    upgrades.push({
      id: `shop:${p.id}`, kind: 'shop', skill, name: p.name, icon: p.icon, purchase: p.id,
      xpGainPct: d.xpGainPct, goldGainPct: d.goldGainPct, xpPerHourBefore: d.xpBefore, xpPerHourAfter: d.xpAfter,
      netGpPerHourBefore: d.gpBefore, netGpPerHourAfter: d.gpAfter, bestRowAfter: d.bestRowAfter,
      cost: costOf(method), methods: [method], gives: describeBonuses(p.provides!.bonuses),
    });
  }

  // (b)+(c) toolbelt items and potions, per slot (shared with the gear check)
  const toolbelt = toolbeltCandidates(rc, skill).map((c) => ({ c, ...evalToolbelt(rc, skill, c, base.metrics) }));
  const bestPerItem = new Map<string, (typeof toolbelt)[number]>();
  for (const t of toolbelt) {
    if (!hasGain(t.delta)) continue;
    const prev = bestPerItem.get(t.c.item.id);
    if (!prev || t.delta.xpGainPct > prev.delta.xpGainPct) bestPerItem.set(t.c.item.id, t);
  }
  for (const { c, delta: d, replaces } of bestPerItem.values()) {
    upgrades.push({
      id: `toolbelt:${c.item.id}`, kind: c.isPotion ? 'potion' : 'toolbelt', skill, name: c.item.name, icon: c.item.icon,
      item: c.item.id, slot: c.slot, replaces,
      xpGainPct: d.xpGainPct, goldGainPct: d.goldGainPct, xpPerHourBefore: d.xpBefore, xpPerHourAfter: d.xpAfter,
      netGpPerHourBefore: d.gpBefore, netGpPerHourAfter: d.gpAfter, bestRowAfter: d.bestRowAfter,
      cost: costOf(c.methods[0]), methods: c.methods, gives: describeBonuses(c.item.capabilities!.toolbelt!.bonuses),
    });
  }
  upgrades.sort((a, b) => b.xpGainPct - a.xpGainPct || b.goldGainPct - a.goldGainPct);

  // ---- gear check
  const gearCheck: GearSlotCheck[] = [];
  for (const sid of sk.toolbeltSlots) {
    const slot = rc.ix.toolbeltSlots.get(sid);
    if (!slot) continue;
    const eq = player_equipped(rc.player, skill)[sid];
    const lock = strictRequirements(rc, slot.unlockRequirements);
    const swaps: GearSwap[] = toolbelt
      .filter((t) => t.c.slot === sid && t.delta.xpGainPct > GAIN_EPS)
      .sort((a, b) => b.delta.xpGainPct - a.delta.xpGainPct)
      .map((t) => ({
        item: t.c.item.id, name: t.c.item.name, icon: t.c.item.icon, xpGainPct: t.delta.xpGainPct, goldGainPct: t.delta.goldGainPct,
        xpPerHourAfter: t.delta.xpAfter, cost: costOf(t.c.methods[0]), methods: t.c.methods,
      }));
    let contribution: number | null = null;
    if (eq && wantContrib) {
      const rm = whatIfRates(rc, skill, { removeIds: [`toolbelt:${eq.item}`], player: { ...rc.player, toolbelt: { ...rc.player.toolbelt, [skill]: Object.fromEntries(Object.entries(rc.player.toolbelt[skill] ?? {}).filter(([k]) => k !== sid)) } } });
      contribution = deltaOf(base.metrics, rm.metrics).xpGainPct; // negative when the item helps
    }
    gearCheck.push({
      slot: sid, slotName: slot.name ?? cap(sid), locked: lock.met ? undefined : lock.reason,
      equipped: eq ? { item: eq.item, name: itemName(rc.ix, eq.item), icon: rc.ix.items.get(eq.item)?.icon, quantity: eq.quantity } : null,
      equippedContributionPct: contribution,
      swaps, bestOwnedEquipped: !!eq && swaps.length === 0,
    });
  }

  const result: SkillImprove = { skill, base: base.metrics, bonusBreakdown: bonusBreakdown(base.rates), upgrades, gearCheck };
  cache.set(cacheKey, result);
  return result;
}

/** Best xp/h and net gold/h change when the equipped toolbelt item `item` of `skill` is removed (sanity / "what does it give me"). */
export function removeToolbeltItem(rc: RateContext, skill: string, item: string): Delta {
  const base = baseRates(rc, skill);
  const slots = Object.fromEntries(Object.entries(rc.player.toolbelt[skill] ?? {}).filter(([, e]) => e.item !== item));
  const { metrics } = whatIfRates(rc, skill, { removeIds: [`toolbelt:${item}`], player: { ...rc.player, toolbelt: { ...rc.player.toolbelt, [skill]: slots } } });
  return deltaOf(base.metrics, metrics);
}
