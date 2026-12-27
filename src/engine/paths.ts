/**
 * Item page engine (SPEC -> Item page). Two trees over the recipe graph, built on the bank index:
 *
 *  - {@link downstreamTree}: "Becomes" - every recipe that uses the item, recursively through its main product.
 *    Edge numbers follow the bank's processing-chain definition: `extraGpPerHour` is the CHAIN total from the root
 *    item up to and including this step (by-products of earlier steps stay in the holdings), so it equals the
 *    matching entry in itemDetail().processing.
 *  - {@link upstreamTree}: "Made from" - every recipe that produces the item, recursively down to raw materials.
 *    Gathering rows (no inputs), shop, openables and drops are listed as `gatherSources` of the node.
 *
 * Locked recipes are included and flagged. Cycles are cut (an item never repeats on its own path); depth and node
 * count are bounded.
 */
import { getBankIndex, buildSources, type ItemSource } from './bank.ts';
import { GOLD, HOUR_MS, itemName, skillName, sellValue, type RateContext } from './rates/common.ts';
import type { ActionRate } from './types.ts';
import { HUNTING } from './rates/hunting.ts';

export interface PathItem {
  item: string;
  name: string;
  icon?: string;
}

export interface PathInput extends PathItem {
  /** Quantity (per ONE original item for downstream; per ONE target item for upstream). */
  quantity: number;
  /** Sell value of `quantity`. */
  gp: number;
  owned: number;
}

export interface PathRowInfo {
  skill: string;
  skillName: string;
  skillIcon?: string;
  actionId: string;
  name: string;
  icon?: string;
  levelRequired: number;
  unlocked: boolean;
  lockedReason?: string;
}

// ------------------------------------------------------------------ downstream

export interface DownstreamNode extends PathItem {
  sellValue: number;
  owned: number;
  children: DownstreamEdge[];
  /** Set when children were not expanded because of the depth / node limit. */
  truncated?: boolean;
}

export interface DownstreamEdge extends PathRowInfo {
  /** Units of the parent item consumed per action. */
  qtyPerAction: number;
  /** Units of the parent item that enter this step per ONE original item. */
  qtyPerUnit: number;
  /** Recipe executions per ONE original item. */
  actionsPerUnit: number;
  /** Other inputs per ONE original item. */
  otherInputs: PathInput[];
  goldCost: number;
  /** Outputs per ONE original item. */
  products: { item: string; name: string; icon?: string; quantity: number; gp: number }[];
  /** Sell value of `products`. */
  productValuePerUnit: number;
  /** Chain total from the root item to this step: products held - original - other inputs - gold, per original unit. */
  netGainPerUnit: number;
  /** netGainPerUnit per hour of processing (same definition as bank processing options). */
  extraGpPerHour: number;
  /** Processing time of this step per original unit (ms). */
  timePerUnitMs: number;
  /** Processing time of the whole chain up to this step per original unit (ms). */
  chainTimeMs: number;
  /** The product the tree follows (highest sell value). */
  mainProduct: string;
  /** Continuation through the main product; absent when cut. */
  child?: DownstreamNode;
  /** The main product is already on this path (cycle) - not expanded. */
  cycle?: boolean;
}

export interface TreeOptions {
  maxDepth?: number;
  /** Hard cap on created nodes (default 4000). */
  maxNodes?: number;
}

export interface TreeStats {
  nodes: number;
  ms: number;
}

const rowInfo = (rc: RateContext, row: ActionRate): PathRowInfo => ({
  skill: row.skill, skillName: skillName(rc.ix, row.skill), skillIcon: rc.ix.skills.get(row.skill)?.icon,
  actionId: row.actionId, name: row.name, icon: row.icon, levelRequired: row.levelRequired, unlocked: row.unlocked, lockedReason: row.lockedReason,
});

const owned = (rc: RateContext, item: string): number => rc.player.bank.totals[item] ?? 0;
const itemInfo = (rc: RateContext, item: string): PathItem => ({ item, name: itemName(rc.ix, item), icon: rc.ix.items.get(item)?.icon });

export function downstreamTree(rc: RateContext, itemId: string, options: TreeOptions = {}): DownstreamNode & { stats: TreeStats } {
  const t0 = performance.now();
  const maxDepth = options.maxDepth ?? 4;
  let budget = options.maxNodes ?? 4000;
  const bi = getBankIndex(rc);
  const ix = rc.ix;
  const gp = (item: string, q: number) => sellValue(ix, item) * q;
  let nodes = 1;

  const expand = (
    focus: string, focusQty: number, holdings: Map<string, number>, path: Set<string>, otherGp: number, timeMs: number, depth: number,
  ): DownstreamNode => {
    const node: DownstreamNode = { ...itemInfo(rc, focus), sellValue: sellValue(ix, focus), owned: owned(rc, focus), children: [] };
    if (depth >= maxDepth) {
      if ((bi.usedBy.get(focus) ?? []).length) node.truncated = true;
      return node;
    }
    for (const { row, quantity, optional } of bi.usedBy.get(focus) ?? []) {
      if (optional || !(row.timePerActionMs > 0) || row.outputsPerAction.length === 0 || row.outputsPerAction.some((o) => o.item === focus)) continue;
      if (budget <= 0) { node.truncated = true; break; }
      budget--;
      nodes++;
      const n = focusQty / quantity;
      const other = row.inputsPerAction
        .filter((i) => i.item !== focus)
        .map((i) => ({ ...itemInfo(rc, i.item), quantity: i.quantity * n, gp: gp(i.item, i.quantity * n), owned: owned(rc, i.item) }));
      const goldCost = (row.currencyCostPerAction?.[GOLD] ?? 0) * n;
      const outs = row.outputsPerAction.map((o) => ({ ...itemInfo(rc, o.item), quantity: o.quantity * n, gp: gp(o.item, o.quantity * n) }));
      const h = new Map(holdings);
      const left = (h.get(focus) ?? 0) - focusQty;
      if (left > 1e-12) h.set(focus, left);
      else h.delete(focus);
      for (const o of outs) h.set(o.item, (h.get(o.item) ?? 0) + o.quantity);
      const newOther = otherGp + other.reduce((s, o) => s + o.gp, 0) + goldCost;
      const stepMs = n * row.timePerActionMs;
      const newTime = timeMs + stepMs;
      let productsGp = 0;
      for (const [it, q] of h) productsGp += gp(it, q);
      const net = productsGp - sellValue(ix, itemId) - newOther;
      const main = outs.reduce((a, b) => (b.gp > a.gp ? b : a), outs[0]!);
      const edge: DownstreamEdge = {
        ...rowInfo(rc, row), qtyPerAction: quantity, qtyPerUnit: focusQty, actionsPerUnit: n, otherInputs: other, goldCost, products: outs,
        productValuePerUnit: outs.reduce((s, o) => s + o.gp, 0), netGainPerUnit: net, extraGpPerHour: (net / newTime) * HOUR_MS,
        timePerUnitMs: stepMs, chainTimeMs: newTime, mainProduct: main.item,
      };
      if (path.has(main.item) || main.quantity <= 0) edge.cycle = true;
      else edge.child = expand(main.item, main.quantity, h, new Set(path).add(main.item), newOther, newTime, depth + 1);
      node.children.push(edge);
    }
    node.children.sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || b.extraGpPerHour - a.extraGpPerHour);
    return node;
  };
  const root = expand(itemId, 1, new Map([[itemId, 1]]), new Set([itemId]), 0, 0, 0);
  return Object.assign(root, { stats: { nodes, ms: performance.now() - t0 } });
}

// ------------------------------------------------------------------ upstream

export interface UpstreamNode extends PathItem {
  sellValue: number;
  owned: number;
  /** No recipe produces it (or only via cycles): gather / buy / drop. */
  raw: boolean;
  /** Non-recipe sources: gathering skills, thieving, shop, openables, drops (rates per hour where known). */
  gatherSources: ItemSource[];
  /** Alternative recipes producing the item (sibling branches). */
  recipes: UpstreamEdge[];
  truncated?: boolean;
}

export interface UpstreamEdge extends PathRowInfo {
  /** Units of the target produced per action. */
  outputPerAction: number;
  /** All outputs per action. */
  outputs: { item: string; name: string; quantity: number }[];
  inputs: (PathInput & {
    /** Needed to make ONE of the target (input quantity / target output per action). Same as `quantity`. */
    qtyNeededPerOneTarget: number;
    /** Expansion of this input; absent when cut by a cycle. */
    child?: UpstreamNode;
    cycle?: boolean;
  })[];
  goldCost: number;
}

export function upstreamTree(rc: RateContext, itemId: string, options: TreeOptions = {}): UpstreamNode & { stats: TreeStats } {
  const t0 = performance.now();
  const maxDepth = options.maxDepth ?? 6;
  let budget = options.maxNodes ?? 4000;
  const bi = getBankIndex(rc);
  const ix = rc.ix;
  let nodes = 1;
  // Memo of cycle-free results per (item, remaining depth).
  const memo = new Map<string, UpstreamNode>();
  let cutSeen = false;

  const expand = (item: string, path: Set<string>, depth: number): UpstreamNode => {
    const key = `${item}|${depth}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const cutBefore = cutSeen;
    cutSeen = false;
    const producers = bi.producedBy.get(item) ?? [];
    // A hunt uses up traps but is gathering: it is listed with its rate, not as a recipe.
    const recipeRows = producers.filter(({ row }) => row.skill !== HUNTING && row.inputsPerAction.length > 0 && !row.inputsPerAction.some((i) => i.item === item));
    const node: UpstreamNode = {
      ...itemInfo(rc, item), sellValue: sellValue(ix, item), owned: owned(rc, item), raw: false,
      gatherSources: buildSources(rc, bi, item).filter((s) => !s.inputsPerAction || s.skill === HUNTING), recipes: [],
    };
    if (recipeRows.length && depth >= maxDepth) node.truncated = true;
    else {
      for (const { row, quantity } of recipeRows) {
        if (budget <= 0) { node.truncated = true; break; }
        budget--;
        nodes++;
        const edge: UpstreamEdge = {
          ...rowInfo(rc, row), outputPerAction: quantity, outputs: row.outputsPerAction.map((o) => ({ item: o.item, name: itemName(ix, o.item), quantity: o.quantity })),
          goldCost: (row.currencyCostPerAction?.[GOLD] ?? 0) / quantity,
          inputs: row.inputsPerAction.map((i) => {
            const per = i.quantity / quantity;
            const base = { ...itemInfo(rc, i.item), quantity: per, qtyNeededPerOneTarget: per, gp: sellValue(ix, i.item) * per, owned: owned(rc, i.item) };
            if (path.has(i.item)) { cutSeen = true; return { ...base, cycle: true }; }
            return { ...base, child: expand(i.item, new Set(path).add(i.item), depth + 1) };
          }),
        };
        node.recipes.push(edge);
      }
      node.recipes.sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || a.levelRequired - b.levelRequired);
    }
    node.raw = node.recipes.length === 0 && !node.truncated;
    if (!cutSeen && !node.truncated) memo.set(key, node);
    cutSeen = cutSeen || cutBefore;
    return node;
  };
  const root = expand(itemId, new Set([itemId]), 0);
  return Object.assign(root, { stats: { nodes, ms: performance.now() - t0 } });
}
