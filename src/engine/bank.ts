/**
 * Bank screen engine (SPEC -> Bank). Facts only: values, uses, sources, processing options. No verdicts.
 *
 *  - {@link bankOverview}: tabs in the player's own order, per-tab sell value, header totals, change vs. a previous
 *    import, top 5 holdings.
 *  - {@link itemDetail}: sell value, where the item is used, how to get more, processing chains.
 *
 * All sell values are GP sell values from the game data. Rates come from computeSkillRates (all skills, computed once
 * per RateContext and cached in an item index, see {@link getBankIndex}).
 */
import type { Drops, ItemUpgrade, MasteryTask, ShopPurchase } from '../data/types.ts';
import type { PlayerState } from '../model/player.ts';
import { computeSkillRates, RATE_ENGINES } from './rates/index.ts';
import { GOLD, HOUR_MS, isDisplayed, itemName, levelOf, sellValue, skillName, type RateContext } from './rates/common.ts';
import type { ActionRate } from './types.ts';
import { baitOf, HUNTING, huntingVariant } from './rates/hunting.ts';
import { purchaseObtainable, strictRequirements } from './upgrades.ts';
import { describeGoal } from './mastery.ts';
import { taskState } from './modifiers/guild.ts';

// ------------------------------------------------------------------ overview types

export interface BankStack {
  item: string;
  name: string;
  icon?: string;
  quantity: number;
  /** GP per single item. */
  unitValue: number;
  /** quantity x unitValue. */
  stackValue: number;
}

export interface BankTabView {
  /** Index in the player's tab order. */
  index: number;
  label: string;
  stacks: BankStack[];
  /** Sum of stack values in this tab. */
  value: number;
}

export interface BankChange {
  /** Save timestamp of the previous import (unix ms). */
  previousTimestamp: number;
  goldDelta: number;
  /** Item value change, with BOTH banks priced at today's sell values (so it reflects quantities only). */
  itemsValueDelta: number;
  totalValueDelta: number;
  /** Largest item gains/losses by value, descending |value|. */
  topChanges: { item: string; name: string; quantityDelta: number; valueDelta: number }[];
}

export interface BankOverview {
  gold: number;
  itemsValue: number;
  /** gold + itemsValue. */
  totalValue: number;
  tabs: BankTabView[];
  /** Top 5 items by total value (summed across tabs). */
  topHoldings: BankStack[];
  /** Present when a previous PlayerState was given. */
  change?: BankChange;
}

// ------------------------------------------------------------------ item detail types

/** A recipe/action that consumes the item. */
export interface ItemUse {
  skill: string;
  skillName: string;
  actionId: string;
  name: string;
  icon?: string;
  /** Units of the item consumed per action (expected, after preservation). */
  quantityPerAction: number;
  /** Units consumed per hour at the player's current rate. */
  quantityPerHour: number;
  /** floor(bank stock / quantityPerAction): actions the current bank stock allows from this item alone. */
  actionsFromStock: number;
  unlocked: boolean;
  levelRequired: number;
  /** Levels still missing in the owning skill (0 when unlocked). */
  levelsAway: number;
  /** Expected outputs per action. */
  outputs: { item: string; quantity: number }[];
}

export interface UpgradeUse {
  kind: 'shop' | 'itemUpgrade' | 'craft';
  name: string;
  /** Units of this item required. */
  quantity: number;
  /** Full cost listing for display. */
  costs: { item?: string; currency?: string; quantity: number }[];
  /** Shop: times already bought. */
  purchased?: number;
  /** Craft: the recipe (skill + action id) and the item it makes. */
  skill?: string;
  actionId?: string;
  producesItem?: string;
  /** Craft only: false while the recipe is still locked (levelRequired shows what is needed). */
  unlocked?: boolean;
  levelRequired?: number;
}

export interface MasteryUse {
  taskId: string;
  skill: string;
  skillName: string;
  description: string;
  /** Why the item matters: the task names the item, or the task's recipe/category consumes it. */
  via: 'item' | 'recipe' | 'subcategory' | 'goalCategory';
  complete: boolean;
}

export interface ItemSource {
  kind: 'action' | 'thieving' | 'shop' | 'openable' | 'combat' | 'dungeon';
  name: string;
  skill?: string;
  actionId?: string;
  /** Expected quantity per hour (actions, thieving loot). */
  ratePerHour?: number;
  /** Expected quantity per action / open / kill / purchase. */
  quantityPer?: number;
  /** Combat/openable: chance per kill / open that the item drops (0..1). */
  chance?: number;
  unlocked?: boolean;
  levelRequired?: number;
  /** How the action is done when there is a choice (hunting: "Trapless", "Reinforced Net"). */
  method?: string;
  /** Production rows: inputs consumed per action. */
  inputsPerAction?: { item: string; quantity: number }[];
  /** Shop: cost. */
  costs?: { item?: string; currency?: string; quantity: number }[];
  /** Shop: times already bought. */
  purchased?: number;
  /** Combat: enemy combat level. */
  combatLevel?: number;
}

export interface ProcessingStep {
  skill: string;
  skillName: string;
  actionId: string;
  name: string;
  /** Recipe executions per ONE original item. */
  actionsPerUnit: number;
  /** The item this step transforms, and how much of it per original unit. */
  consumes: { item: string; quantity: number };
  /** Other inputs per original unit (valued at sell value). */
  otherInputs: { item: string; quantity: number; gp: number }[];
  /** GP currency cost per original unit. */
  goldCost: number;
  outputs: { item: string; quantity: number; gp: number }[];
  /** Processing time of this step per original unit (ms). */
  timeMs: number;
}

export interface ProcessingChain {
  steps: ProcessingStep[];
  /** What you hold after the chain, per ONE original item (includes by-products from every step). */
  products: { item: string; name: string; quantity: number; gp: number }[];
  /** Sell value of `products`. */
  productsGp: number;
  /** Sell value of the original item. */
  originalGp: number;
  /** Value of other inputs and gold costs of all steps. */
  otherInputsGp: number;
  /** productsGp - originalGp - otherInputsGp. */
  netGainPerUnit: number;
  /** Total processing time per original unit (ms). */
  processingMs: number;
  /** netGainPerUnit / (processingMs / 1h). */
  extraGpPerHour: number;
}

export interface ItemDetail {
  item: string;
  name: string;
  icon?: string;
  sellValue: number;
  owned: number;
  /** owned x sellValue. */
  stackValue: number;
  usedIn: {
    /** Recipes the player has unlocked. */
    unlocked: ItemUse[];
    /** Recipes locked but at most `soonLevels` levels away (levelsAway > 0). */
    soon: ItemUse[];
    /** Shop purchases / item upgrades / gear recipes that need the item. */
    upgrades: UpgradeUse[];
    /** Mastery guild tasks the item takes part in (as far as determinable from the task goal). */
    masteryTasks: MasteryUse[];
  };
  sources: ItemSource[];
  /** Best chains first (sorted by extraGpPerHour). */
  processing: ProcessingChain[];
}

export interface ItemDetailOptions {
  /** Max recipe steps in a processing chain (default 4). */
  maxDepth?: number;
  /** How many processing chains to return (default 10). */
  topProcessing?: number;
  /** "Soon" window in levels (default 5). */
  soonLevels?: number;
  /** Also chain through recipes that are still locked (default false). */
  includeLockedProcessing?: boolean;
}

// ------------------------------------------------------------------ index

interface RowRef {
  row: ActionRate;
  quantity: number;
  /** The item only helps (hunting bait): a use, but the output is not made from it. */
  optional?: boolean;
}
export interface BankIndex {
  rows: ActionRate[];
  /** item -> rows that consume it. */
  usedBy: Map<string, RowRef[]>;
  /** item -> rows that output it. */
  producedBy: Map<string, RowRef[]>;
  shopCosting: Map<string, { purchase: ShopPurchase; quantity: number }[]>;
  shopProviding: Map<string, { purchase: ShopPurchase; quantity: number }[]>;
  upgradeCosting: Map<string, { upgrade: ItemUpgrade; quantity: number }[]>;
  openedFrom: Map<string, { source: string; chance: number; quantity: number }[]>;
  droppedBy: Map<string, { kind: 'combat' | 'dungeon'; id: string; name: string; combatLevel?: number; chance: number; quantity: number }[]>;
  masteryTasks: { task: MasteryTask; skill: string; recipe?: string; item?: string; subcategory?: string; goalCategory?: string }[];
  /** ms spent building (all skill rates + index). */
  buildMs: number;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

function dropExpectations(d: Drops | undefined): Map<string, { chance: number; quantity: number }> {
  const out = new Map<string, { chance: number; quantity: number }>();
  const add = (item: string, chance: number, quantity: number) => {
    const cur = out.get(item);
    if (cur) {
      const total = cur.chance + chance;
      out.set(item, { chance: Math.min(1, total), quantity: (cur.chance * cur.quantity + chance * quantity) / total });
    } else out.set(item, { chance, quantity });
  };
  for (const f of d?.fixedItems ?? []) add(f.item, 1, (f.minQuantity + f.maxQuantity) / 2);
  for (const t of d?.itemTables ?? []) {
    const total = t.table.reduce((s, w) => s + w.weight, 0);
    if (total <= 0) continue;
    for (const w of t.table) add(w.item, (t.chance * w.weight) / total, (w.minQuantity + w.maxQuantity) / 2);
  }
  return out;
}

const cache = new WeakMap<RateContext, BankIndex>();

/** Builds (once per RateContext) the item -> uses / sources index. Computes all skills' rates once. */
export function getBankIndex(rc: RateContext): BankIndex {
  const hit = cache.get(rc);
  if (hit) return hit;
  const t0 = performance.now();
  const { data } = rc;
  const rows: ActionRate[] = [];
  for (const skill of Object.keys(RATE_ENGINES)) rows.push(...computeSkillRates(rc, skill).rows);

  const usedBy = new Map<string, RowRef[]>();
  const producedBy = new Map<string, RowRef[]>();
  for (const row of rows) {
    // Every trap an animal can be hunted with is a use of that trap, not just the one the row's numbers are for.
    for (const r of row.methods?.map((m) => m.rate) ?? [row]) {
      for (const a of r.inputsPerAction) if (a.quantity > 0) push(usedBy, a.item, { row: r, quantity: a.quantity });
    }
    const bait = row.skill === HUNTING ? baitOf(rc, row.actionId) : undefined;
    if (bait) {
      const r = huntingVariant(rc, row.actionId, { method: row.method?.id || null, bait: true });
      const q = r?.consumablesPerAction?.find((c) => c.item === bait)?.quantity ?? 0;
      if (r && q > 0) push(usedBy, bait, { row: r, quantity: q, optional: true });
    }
    for (const a of row.outputsPerAction) if (a.quantity > 0) push(producedBy, a.item, { row, quantity: a.quantity });
  }

  const shopCosting = new Map<string, { purchase: ShopPurchase; quantity: number }[]>();
  const shopProviding = new Map<string, { purchase: ShopPurchase; quantity: number }[]>();
  for (const p of data.shop.purchases) {
    if (!isDisplayed(rc, p)) continue;
    for (const c of p.costs?.items ?? []) push(shopCosting, c.item, { purchase: p, quantity: c.quantity });
    for (const i of p.provides?.items ?? []) push(shopProviding, i.item, { purchase: p, quantity: i.quantity });
  }
  const upgradeCosting = new Map<string, { upgrade: ItemUpgrade; quantity: number }[]>();
  for (const u of data.itemUpgrades) for (const c of u.costs?.items ?? []) push(upgradeCosting, c.item, { upgrade: u, quantity: c.quantity });

  const openedFrom = new Map<string, { source: string; chance: number; quantity: number }[]>();
  for (const it of data.items) {
    const o = it.capabilities?.openable;
    if (!o) continue;
    for (const a of o.alwaysDrops ?? []) push(openedFrom, a.item, { source: it.id, chance: 1, quantity: a.quantity });
    const total = (o.dropTable ?? []).reduce((s, w) => s + w.weight, 0);
    if (total > 0) for (const w of o.dropTable ?? []) push(openedFrom, w.item, { source: it.id, chance: w.weight / total, quantity: (w.minQuantity + w.maxQuantity) / 2 });
  }

  const droppedBy: BankIndex['droppedBy'] = new Map();
  for (const e of data.combat.enemies) {
    if (!isDisplayed(rc, e)) continue;
    for (const [item, d] of dropExpectations(e.drops)) push(droppedBy, item, { kind: 'combat', id: e.id, name: e.name, combatLevel: e.combatLevel, ...d });
  }
  for (const dg of data.combat.dungeons) {
    if (!isDisplayed(rc, dg)) continue;
    for (const [item, d] of dropExpectations(dg.rewards)) push(droppedBy, item, { kind: 'dungeon', id: dg.id, name: dg.name ?? dg.id, ...d });
  }

  const masteryTasks: BankIndex['masteryTasks'] = [];
  const active = new Set(data.skills.flatMap((s) => s.masteryTaskIds));
  for (const t of data.mastery.tasks) {
    if (!active.has(t.id)) continue;
    const g = t.goal;
    if (!g) continue;
    const entry = {
      task: t,
      skill: t.skill,
      recipe: typeof g.recipe === 'string' ? g.recipe : undefined,
      item: typeof g.item === 'string' ? g.item : undefined,
      subcategory: typeof g.subcategory === 'string' ? g.subcategory : undefined,
      goalCategory: typeof g.goalCategory === 'string' ? g.goalCategory : undefined,
    };
    if (entry.recipe || entry.item || entry.subcategory || entry.goalCategory) masteryTasks.push(entry);
  }
  const idx: BankIndex = { rows, usedBy, producedBy, shopCosting, shopProviding, upgradeCosting, openedFrom, droppedBy, masteryTasks, buildMs: performance.now() - t0 };
  cache.set(rc, idx);
  return idx;
}

// ------------------------------------------------------------------ overview

function stackOf(rc: RateContext, item: string, quantity: number): BankStack {
  const unit = sellValue(rc.ix, item);
  return { item, name: itemName(rc.ix, item), icon: rc.ix.items.get(item)?.icon, quantity, unitValue: unit, stackValue: unit * quantity };
}

export function bankOverview(rc: RateContext, previous?: PlayerState): BankOverview {
  const { player, ix } = rc;
  const tabs: BankTabView[] = player.bank.tabs.map((t, index) => {
    const stacks = t.items.map((i) => stackOf(rc, i.item, i.quantity));
    return { index, label: t.label, stacks, value: stacks.reduce((s, x) => s + x.stackValue, 0) };
  });
  const itemsValue = tabs.reduce((s, t) => s + t.value, 0);
  const topHoldings = Object.entries(player.bank.totals)
    .map(([item, q]) => stackOf(rc, item, q))
    .sort((a, b) => b.stackValue - a.stackValue)
    .slice(0, 5);
  const out: BankOverview = { gold: player.gold, itemsValue, totalValue: player.gold + itemsValue, tabs, topHoldings };
  if (previous) {
    const prevItems = previous.bank.totals;
    const cur = player.bank.totals;
    let prevValue = 0;
    for (const [item, q] of Object.entries(prevItems)) prevValue += sellValue(ix, item) * q;
    const changes: BankChange['topChanges'] = [];
    for (const item of new Set([...Object.keys(prevItems), ...Object.keys(cur)])) {
      const dq = (cur[item] ?? 0) - (prevItems[item] ?? 0);
      if (dq !== 0) changes.push({ item, name: itemName(ix, item), quantityDelta: dq, valueDelta: dq * sellValue(ix, item) });
    }
    changes.sort((a, b) => Math.abs(b.valueDelta) - Math.abs(a.valueDelta));
    out.change = {
      previousTimestamp: previous.meta.timestamp,
      goldDelta: player.gold - previous.gold,
      itemsValueDelta: itemsValue - prevValue,
      totalValueDelta: player.gold + itemsValue - (previous.gold + prevValue),
      topChanges: changes.slice(0, 10),
    };
  }
  return out;
}

// ------------------------------------------------------------------ item detail

const costList = (c: { items?: { item: string; quantity: number }[]; currencies?: { currency: string; quantity: number }[] } | undefined) => [
  ...(c?.items ?? []).map((i) => ({ item: i.item, quantity: i.quantity })),
  ...(c?.currencies ?? []).map((i) => ({ currency: i.currency, quantity: i.quantity })),
];

function buildUses(rc: RateContext, bi: BankIndex, item: string, soonLevels: number) {
  const owned = rc.player.bank.totals[item] ?? 0;
  const unlocked: ItemUse[] = [];
  const soon: ItemUse[] = [];
  for (const { row, quantity } of bi.usedBy.get(item) ?? []) {
    const lvl = levelOf(rc.player, row.skill);
    const levelsAway = row.unlocked ? 0 : Math.max(0, row.levelRequired - lvl);
    const use: ItemUse = {
      skill: row.skill, skillName: skillName(rc.ix, row.skill), actionId: row.actionId, name: row.name, icon: row.icon,
      quantityPerAction: quantity, quantityPerHour: quantity * row.actionsPerHour, actionsFromStock: Math.floor(owned / quantity + 1e-9),
      unlocked: row.unlocked, levelRequired: row.levelRequired, levelsAway,
      outputs: row.outputsPerAction.map((o) => ({ item: o.item, quantity: o.quantity })),
    };
    if (row.unlocked) unlocked.push(use);
    else if (levelsAway > 0 && levelsAway <= soonLevels) soon.push(use);
  }
  unlocked.sort((a, b) => b.quantityPerHour - a.quantityPerHour);
  soon.sort((a, b) => a.levelsAway - b.levelsAway);
  return { unlocked, soon };
}

function buildUpgrades(rc: RateContext, bi: BankIndex, item: string, soonLevels: number): UpgradeUse[] {
  const out: UpgradeUse[] = [];
  for (const { purchase, quantity } of bi.shopCosting.get(item) ?? []) {
    // Only obtainable upgrades (SPEC "needed"): requirements met, buy limit not reached.
    const owned = rc.player.shop[purchase.id] ?? 0;
    if ((purchase.defaultBuyLimit ?? 0) > 0 && owned >= purchase.defaultBuyLimit!) continue;
    if (!strictRequirements(rc, purchase.requirements).met) continue;
    out.push({ kind: 'shop', name: purchase.name, quantity, costs: costList(purchase.costs), purchased: rc.player.shop[purchase.id] ?? 0 });
  }
  for (const { upgrade, quantity } of bi.upgradeCosting.get(item) ?? []) {
    if (!strictRequirements(rc, upgrade.requirements).met) continue;
    out.push({ kind: 'itemUpgrade', name: itemName(rc.ix, upgrade.upgradedItem), quantity, costs: costList(upgrade.costs), producesItem: upgrade.upgradedItem });
  }
  for (const { row, quantity } of bi.usedBy.get(item) ?? []) {
    if (!row.unlocked) continue; // gear recipes only when unlocked
    for (const o of row.outputsPerAction) {
      const caps = rc.ix.items.get(o.item)?.capabilities;
      if (!caps?.toolbelt && !caps?.equipment) continue;
      out.push({
        kind: 'craft', name: itemName(rc.ix, o.item), quantity, costs: row.inputsPerAction.map((i) => ({ item: i.item, quantity: i.quantity })),
        skill: row.skill, actionId: row.actionId, producesItem: o.item, unlocked: row.unlocked, levelRequired: row.levelRequired,
      });
    }
  }
  return out;
}

function buildMastery(rc: RateContext, bi: BankIndex, item: string): MasteryUse[] {
  const out: MasteryUse[] = [];
  const consumers = bi.usedBy.get(item) ?? [];
  const seen = new Set<string>();
  for (const m of bi.masteryTasks) {
    let via: MasteryUse['via'] | undefined;
    if (m.item === item) via = 'item';
    else if (m.recipe && consumers.some((c) => c.row.skill === m.skill && c.row.actionId === m.recipe)) via = 'recipe';
    else if (m.subcategory || m.goalCategory) {
      const hit = consumers.some((c) => {
        if (c.row.skill !== m.skill) return false;
        const r = rc.ix.recipe(c.row.skill, c.row.actionId) as { subcategory?: string; goalCategories?: string[] } | undefined;
        return m.subcategory ? r?.subcategory === m.subcategory : !!m.goalCategory && !!r?.goalCategories?.includes(m.goalCategory);
      });
      if (hit) via = m.subcategory ? 'subcategory' : 'goalCategory';
    }
    if (!via || seen.has(m.task.id)) continue;
    seen.add(m.task.id);
    out.push({
      taskId: m.task.id, skill: m.skill, skillName: skillName(rc.ix, m.skill),
      description: m.task.goal ? describeGoal(rc, m.skill, m.task.goal as never) : m.task.customDescription ?? m.task.name ?? m.task.id.replace(/^.*:/, ''), via,
      complete: taskState(m.task, rc.player, rc.data) === 'yes',
    });
  }
  return out;
}

export function buildSources(rc: RateContext, bi: BankIndex, item: string): ItemSource[] {
  const out: ItemSource[] = [];
  for (const { row, quantity } of bi.producedBy.get(item) ?? []) {
    out.push({
      kind: row.skill === 'MelvorBase:Thieving' ? 'thieving' : 'action', name: `${skillName(rc.ix, row.skill)}: ${row.name}`, skill: row.skill, actionId: row.actionId,
      ratePerHour: quantity * row.actionsPerHour, quantityPer: quantity, unlocked: row.unlocked, levelRequired: row.levelRequired,
      ...(row.method?.label ? { method: row.method.label } : {}),
      inputsPerAction: row.inputsPerAction.length ? row.inputsPerAction.map((i) => ({ item: i.item, quantity: i.quantity })) : undefined,
    });
  }
  out.sort((a, b) => (b.unlocked ? 1 : 0) - (a.unlocked ? 1 : 0) || (b.ratePerHour ?? 0) - (a.ratePerHour ?? 0));
  for (const { purchase, quantity } of bi.shopProviding.get(item) ?? []) {
    out.push({ kind: 'shop', name: purchase.name, quantityPer: quantity, costs: costList(purchase.costs), purchased: rc.player.shop[purchase.id] ?? 0 });
  }
  for (const o of bi.openedFrom.get(item) ?? []) out.push({ kind: 'openable', name: `Open ${itemName(rc.ix, o.source)}`, chance: o.chance, quantityPer: o.quantity });
  const drops = [...(bi.droppedBy.get(item) ?? [])].sort((a, b) => b.chance - a.chance);
  for (const d of drops) out.push({ kind: d.kind, name: d.name, chance: d.chance, quantityPer: d.quantity, combatLevel: d.combatLevel });
  return out;
}

const gpOf = (rc: RateContext, item: string, q: number): number => sellValue(rc.ix, item) * q;

function buildProcessing(rc: RateContext, bi: BankIndex, item: string, opts: Required<ItemDetailOptions>): ProcessingChain[] {
  const ix = rc.ix;
  const originalGp = sellValue(ix, item);
  const results: ProcessingChain[] = [];
  let budget = 30000;

  const recipesFor = (it: string): RowRef[] =>
    (bi.usedBy.get(it) ?? []).filter(({ row, optional }) =>
      !optional && (row.unlocked || opts.includeLockedProcessing) && row.timePerActionMs > 0 && row.outputsPerAction.length > 0 && !row.outputsPerAction.some((o) => o.item === it));

  const dfs = (focus: string, focusQty: number, holdings: Map<string, number>, path: Set<string>, steps: ProcessingStep[], otherGp: number, timeMs: number): void => {
    if (steps.length >= opts.maxDepth) return;
    for (const { row, quantity } of recipesFor(focus)) {
      if (--budget < 0) return;
      const n = focusQty / quantity;
      const other = row.inputsPerAction.filter((i) => i.item !== focus).map((i) => ({ item: i.item, quantity: i.quantity * n, gp: gpOf(rc, i.item, i.quantity * n) }));
      const goldCost = (row.currencyCostPerAction?.[GOLD] ?? 0) * n;
      const outs = row.outputsPerAction.map((o) => ({ item: o.item, quantity: o.quantity * n, gp: gpOf(rc, o.item, o.quantity * n) }));
      const step: ProcessingStep = {
        skill: row.skill, skillName: skillName(ix, row.skill), actionId: row.actionId, name: row.name, actionsPerUnit: n,
        consumes: { item: focus, quantity: focusQty }, otherInputs: other, goldCost, outputs: outs, timeMs: n * row.timePerActionMs,
      };
      const h = new Map(holdings);
      const left = (h.get(focus) ?? 0) - focusQty;
      if (left > 1e-12) h.set(focus, left);
      else h.delete(focus);
      for (const o of outs) h.set(o.item, (h.get(o.item) ?? 0) + o.quantity);
      const newOther = otherGp + other.reduce((s, o) => s + o.gp, 0) + goldCost;
      const newTime = timeMs + step.timeMs;
      const newSteps = [...steps, step];

      const products = [...h].map(([it, q]) => ({ item: it, name: itemName(ix, it), quantity: q, gp: gpOf(rc, it, q) }));
      const productsGp = products.reduce((s, p) => s + p.gp, 0);
      const net = productsGp - originalGp - newOther;
      results.push({ steps: newSteps, products, productsGp, originalGp, otherInputsGp: newOther, netGainPerUnit: net, processingMs: newTime, extraGpPerHour: (net / newTime) * HOUR_MS });

      for (const o of outs) {
        if (o.quantity <= 0 || path.has(o.item)) continue;
        dfs(o.item, o.quantity, h, new Set(path).add(o.item), newSteps, newOther, newTime);
      }
    }
  };
  dfs(item, 1, new Map([[item, 1]]), new Set([item]), [], 0, 0);
  results.sort((a, b) => b.extraGpPerHour - a.extraGpPerHour);
  return results.slice(0, opts.topProcessing);
}

export function itemDetail(rc: RateContext, itemId: string, options: ItemDetailOptions = {}): ItemDetail {
  const opts: Required<ItemDetailOptions> = { maxDepth: 4, topProcessing: 10, soonLevels: 5, includeLockedProcessing: false, ...options };
  const bi = getBankIndex(rc);
  const owned = rc.player.bank.totals[itemId] ?? 0;
  const unit = sellValue(rc.ix, itemId);
  const uses = buildUses(rc, bi, itemId, opts.soonLevels);
  return {
    item: itemId,
    name: itemName(rc.ix, itemId),
    icon: rc.ix.items.get(itemId)?.icon,
    sellValue: unit,
    owned,
    stackValue: unit * owned,
    usedIn: { ...uses, upgrades: buildUpgrades(rc, bi, itemId, opts.soonLevels), masteryTasks: buildMastery(rc, bi, itemId) },
    sources: buildSources(rc, bi, itemId),
    processing: buildProcessing(rc, bi, itemId, opts),
  };
}
