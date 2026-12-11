/**
 * Missing bonuses ("potential") of a skill, for the Improve tab's bonus breakdown (SPEC: Improve tab -> Missing bonuses).
 *
 *   const p = missingBonuses(rc, 'MelvorBase:Smithing');
 *   p.stats['XP %'] -> { total, maxPossible, missing: [...non-slot entries], slots: [per toolbelt / potion slot group] }
 *
 * For every stat row of `SkillRates.skillBonuses` (matched by the stat ref + the query context the rate engine used,
 * recorded in `StatTotal.query`) it lists the bonuses the player does NOT have yet, with the stat contribution they
 * would add (same unit as `SourceContribution.value`: fractions for percent stats, ms for flat intervals) and the
 * shortest requirement text.
 *
 * Contribution = the candidate source evaluated alone against the stat's query context (`new ModifierEngine([src]).stat`),
 * which equals `engine.withChanges([src]).stat(q) - engine.stat(q)` because the stat is a plain sum of matching entries.
 * Candidates are built exactly like src/engine/modifiers/sources.ts (same ids, same multiplier / activation rules):
 *   - mastery-rank : every Mastery Guild bonus whose source id is not active; requirement "<n> guild points"
 *                    (= ceil(TotalTaskPoints * PointPercentRequired) of the rank).
 *   - toolbelt / potion : per skill slot (unlocked or occupied), every item that fits the slot except items already equipped
 *                    in the skill's belt; contribution = the item's own bonuses.
 *   - shop         : purchases with bonuses, not bought up to the buy limit; value x remaining count (limit - owned);
 *                    purchases without a limit count one unit. Cost = first unit's price.
 *   - pet          : pets not unlocked; "Found while <skill>" (all pets drop per experience gained).
 *   - astrology    : every minor / major node not unlocked (node bonuses) and, per constellation, the per-minor-node bonus
 *                    x the minor nodes still locked ("fully unlocked").
 *   - agility      : NOT produced. The only agility-sourced modifiers are technique "difficulty met" bonuses bound to one
 *                    obstacle's runtime object; skill-wide stat queries never include that object, so their contribution is
 *                    always 0. The game data has no obstacle modifiers, so there is no "obstacle built" bonus to list.
 * Set bonuses, equipment, bonfire, bait, farming and hunting sources are not part of the missing list.
 *   - distraction / heist (Thieving only): thieving distractions not active yet (kind 'shop' when bought in the shop, else 'distraction')
 *                    and heist bonuses not active yet (kind 'heist'). They are bound to one location / heist, so they only contribute in
 *                    a query context of that target (see `missingForStats`, used by the Thieving loot view); `MissingEntry.ready` marks
 *                    sources whose requirements are already met.
 *
 * Requirement text per item: craft recipe requirements (e.g. "Smithing level 70") -> shop (first unmet requirement, else the
 * price) -> thieving drop -> combat drop -> item upgrade -> "Not obtainable yet".
 *
 * maxPossible (per stat) = total + sum of the beneficial (benefit > 0; benefit = -value for stats where lower is better)
 * non-slot entries + per slot TYPE the best distinct items for the type's slots, REPLACING what is equipped (never added on
 * top). Assumptions: contributions are summed (no stacking caps, e.g. chance caps or minimum intervals, are applied);
 * items that hurt the stat are ignored; one item per slot, no item twice per type; set bonuses and potion charges
 * are not considered; conditional values are evaluated against the current player.
 */
import type { Item, Requirement, ShopPurchase } from '../data/types.ts';
import { ModifierEngine, fillPlaceholders, getStatDef, pointsForRank, type ModifierSource, type StatRef } from './modifiers.ts';
import { itemName, requirementStatus, requirementsStatus, skillName, type RateContext } from './rates/common.ts';
import { baseRates, strictRequirements } from './upgrades.ts';

export type MissingKind = 'mastery-rank' | 'toolbelt' | 'potion' | 'shop' | 'pet' | 'astrology' | 'agility' | 'distraction' | 'heist';

export interface MissingEntry {
  /** Source id as the modifier engine would use it ("shop:<id>", "toolbelt:<item>", ...). */
  id: string;
  kind: MissingKind;
  label: string;
  icon?: string;
  /** Contribution to the stat (fraction for percent stats, ms for flat intervals). Signed. */
  value: number;
  /** Short requirement text: "Smithing level 70", "250k gp", "61 guild points", "Found while woodcutting". */
  requirement: string;
  /** Toolbelt / potion slot the item would go into. */
  slot?: { id: string; name: string };
  /**
   * True when the requirement is already met and only the source itself is missing: an item in the bank or craftable / buyable now,
   * a shop purchase whose requirements are met (the price is not checked). Mastery ranks, pets, astrology nodes and bonuses behind a
   * level are never ready.
   */
  ready?: boolean;
  /**
   * Toolbelt items used up while working (grappling hooks, potions, lockpicks…). They are only `ready` when some are in the bank:
   * being able to buy them is not enough, because they cost their price again and again. `unitCost` is the shop price per item
   * (price / stack size) when the item is bought in the shop.
   */
  consumable?: { inBank: number; stack?: number; unitCost?: { id: string; name: string; amount: number }[] };
  /** Label of the stat this entry was computed for (set by `missingForStats`). */
  stat?: string;
}

/** One toolbelt / potion slot: its best missing item and every item that fits (best first). */
export interface MissingSlotGroup {
  slot: { id: string; name: string };
  kind: 'toolbelt' | 'potion';
  /** Currently equipped item and what it contributes to this stat (absent when the slot is empty). */
  equipped?: { item: string; name: string; icon?: string; value: number };
  best: MissingEntry;
  /** All fitting items with a beneficial contribution, sorted by benefit (best first); `best` is the first. */
  all: MissingEntry[];
}

export interface StatPotential {
  /** SkillRates.skillBonuses key. */
  stat: string;
  statRef?: { type: string; name: string };
  total: number;
  /** total if every missing source were added (per slot: best item replaces the equipped one). >= total in benefit terms. */
  maxPossible: number;
  /** Same as maxPossible, but only with the sources that are `ready` (requirements already met). */
  maxNow: number;
  /** Non-slot missing sources, grouped by kind order (mastery, shop, pet, astrology), largest benefit first. */
  missing: MissingEntry[];
  slots: MissingSlotGroup[];
}

export interface SkillPotential {
  skill: string;
  stats: Record<string, StatPotential>;
}

// ===================================================================================================== helpers
const EPS = 1e-12;

const trim = (s: string) => s.replace(/\.0+$|(\.\d*?)0+$/, '$1');
function compact(n: number): string {
  if (n >= 1e6) return `${trim((n / 1e6).toFixed(n >= 1e8 ? 0 : 2))}M`;
  if (n >= 1e4) return `${trim((n / 1e3).toFixed(n >= 1e5 ? 0 : 1))}k`;
  return Math.round(n).toLocaleString('en-US');
}

const reqLabels = (rc: RateContext, reqs: readonly Requirement[] | readonly unknown[] | undefined, onlyUnmet: boolean): string[] => {
  const out: string[] = [];
  for (const r of reqs ?? []) {
    const s = requirementStatus(rc, r as { type: string });
    if (onlyUnmet && s.met === true) continue;
    out.push(s.label);
  }
  return out;
};

function costText(rc: RateContext, p: ShopPurchase): string {
  const parts: string[] = [];
  for (const c of p.costs?.currencies ?? []) {
    const name = c.currency === 'MelvorBase:GoldPieces' ? 'gp' : (rc.data.currencies.find((x) => x.id === c.currency)?.name ?? c.currency.replace(/^.*:/, '')).toLowerCase();
    parts.push(`${compact(c.quantity)} ${name}`);
  }
  for (const i of p.costs?.items ?? []) parts.push(`${compact(i.quantity)}x ${itemName(rc.ix, i.item)}`);
  return parts.join(' + ') || 'free';
}

interface AcquireIndex {
  craft: Map<string, { skill?: string; reqs?: Requirement[] }>;
  shop: Map<string, ShopPurchase>;
  thieving: Map<string, string>;
  combat: Map<string, string>;
  upgrade: Map<string, string>;
}
const acquireCache = new WeakMap<RateContext['data'], AcquireIndex>();

function acquireIndex(rc: RateContext): AcquireIndex {
  const hit = acquireCache.get(rc.data);
  if (hit) return hit;
  const { data } = rc;
  const idx: AcquireIndex = { craft: new Map(), shop: new Map(), thieving: new Map(), combat: new Map(), upgrade: new Map() };
  const tables: { id: string; skill?: string; requirements?: Requirement[]; products?: { item: string }[]; product?: { item: string } }[][] = [
    data.recipes.artisan, data.recipes.cooking, data.recipes.herblore, data.recipes.firemaking, data.recipes.grainMill.recipes,
  ] as never;
  for (const rows of tables) {
    for (const r of rows) {
      for (const item of [...(r.products ?? []).map((x) => x.item), ...(r.product ? [r.product.item] : [])]) {
        if (!idx.craft.has(item)) idx.craft.set(item, { skill: r.skill, reqs: r.requirements });
      }
    }
  }
  for (const p of data.shop.purchases) for (const prov of p.provides?.items ?? []) if (!idx.shop.has(prov.item)) idx.shop.set(prov.item, p);
  for (const r of data.recipes.thieving) {
    for (const t of [r.commonDropTable, r.rareDropTable, r.completionDropTable]) {
      for (const d of t ?? []) if (!idx.thieving.has(d.item)) idx.thieving.set(d.item, r.name ?? r.id);
    }
  }
  for (const e of rc.ix.enemies.values()) {
    const items = [...(e.drops?.fixedItems ?? []).map((f) => f.item), ...(e.drops?.itemTables ?? []).flatMap((t) => t.table.map((d) => d.item))];
    for (const item of items) if (!idx.combat.has(item)) idx.combat.set(item, e.name);
  }
  for (const u of data.itemUpgrades) if (!idx.upgrade.has(u.upgradedItem)) idx.upgrade.set(u.upgradedItem, u.rootItems[0] ?? '');
  acquireCache.set(rc.data, idx);
  return idx;
}

/** Shortest requirement to get `item`: craft level -> shop -> thieving -> combat drop -> upgrade -> "Not obtainable yet". */
export function acquireText(rc: RateContext, item: string): string {
  const idx = acquireIndex(rc);
  const c = idx.craft.get(item);
  if (c) {
    const levels = (c.reqs ?? []).filter((r) => r.type === 'MelvorBase:Level');
    const labels = reqLabels(rc, levels.length ? levels : c.reqs, false);
    return labels.length ? labels.join(', ') : `Craft${c.skill ? ` (${skillName(rc.ix, c.skill)})` : ''}`;
  }
  const p = idx.shop.get(item);
  if (p) {
    const unmet = reqLabels(rc, p.requirements, true);
    return unmet.length ? unmet[0]! : costText(rc, p);
  }
  const t = idx.thieving.get(item);
  if (t) return `Drop from ${t} (thieving)`;
  const e = idx.combat.get(item);
  if (e) return `Drop from ${e}`;
  const u = idx.upgrade.get(item);
  if (u) return `Upgrade of ${itemName(rc.ix, u)}`;
  return 'Not obtainable yet';
}

/** The item is in the bank, or can be crafted / bought right now (requirements met; the price is not checked). */
function itemReady(rc: RateContext, item: string): boolean {
  if ((rc.player.bank.totals[item] ?? 0) > 0) return true;
  const idx = acquireIndex(rc);
  const c = idx.craft.get(item);
  if (c) return reqLabels(rc, c.reqs, true).length === 0;
  const p = idx.shop.get(item);
  if (p) return reqLabels(rc, p.requirements, true).length === 0;
  return false;
}

/** Bank count and shop price per item of a consumable toolbelt item. */
function consumableInfoOf(rc: RateContext, item: string): NonNullable<MissingEntry['consumable']> {
  const inBank = rc.player.bank.totals[item] ?? 0;
  const shop = acquireIndex(rc).shop.get(item);
  const stack = shop?.provides?.items?.find((x) => x.item === item)?.quantity;
  if (!shop || !stack) return { inBank };
  const unitCost = [
    ...(shop.costs?.currencies ?? []).map((c) => ({
      id: c.currency,
      name: c.currency === 'MelvorBase:GoldPieces' ? 'gp' : (rc.data.currencies.find((x) => x.id === c.currency)?.name ?? c.currency.replace(/^.*:/, '')),
      amount: c.quantity / stack,
    })),
    ...(shop.costs?.items ?? []).map((i) => ({ id: i.item, name: itemName(rc.ix, i.item), amount: i.quantity / stack })),
  ];
  return { inBank, stack, unitCost };
}

// ===================================================================================================== candidates
interface Cand {
  id: string;
  kind: MissingKind;
  label: string;
  icon?: string;
  mini: ModifierEngine;
  requirement: () => string;
  /** Requirement already met, only the source is missing (see MissingEntry.ready). */
  ready: () => boolean;
  slot?: { id: string; name: string };
  item?: string;
  consumable?: () => MissingEntry['consumable'];
}

interface SlotType {
  type: string;
  kind: 'toolbelt' | 'potion';
  slots: { id: string; name: string; equipped?: { item: string; name: string; icon?: string; mini: ModifierEngine | null } }[];
  cands: Cand[];
}

interface Candidates {
  flat: Cand[];
  types: SlotType[];
}

const candCache = new WeakMap<RateContext, Map<string, Candidates>>();

function mkMini(rc: RateContext, src: ModifierSource): ModifierEngine {
  return new ModifierEngine(rc.data, [src], rc.player);
}

function buildCandidates(rc: RateContext, skill: string): Candidates {
  const { data, ix, player } = rc;
  const active = new Set(rc.engine.sources.map((s) => s.id));
  const flat: Cand[] = [];
  const memo = <T,>(f: () => T) => { let v: T | undefined; return () => (v ??= f()); };

  // ---- mastery guild ranks
  const rankById = new Map(data.mastery.ranks.map((r) => [r.id, r]));
  for (const b of data.mastery.bonuses) {
    const bonuses = b.rewards?.bonuses;
    if (!bonuses?.length || active.has(`mastery:${b.id}`)) continue;
    const g = rc.guild[b.skill];
    if (!g) continue;
    const rankReq = (b.requirements ?? []).find((r) => r.type === 'MelvorBase:MasteryGuildRank');
    const rank = rankReq ? rankById.get(rankReq.rank as string) : undefined;
    const label = rank?.name ?? b.name ?? b.id.replace(/^.*:/, '');
    const other = b.skill !== skill ? ` (${skillName(ix, b.skill)})` : '';
    flat.push({
      id: `mastery:${b.id}`, kind: 'mastery-rank', label: label + other,
      mini: mkMini(rc, { id: `mastery:${b.id}`, kind: 'mastery-rank', label, values: bonuses, multiplier: 1 }),
      requirement: () => (rank ? `${pointsForRank(g.totalPoints, rank.pointPercentRequired)} guild points${other}` : reqLabels(rc, b.requirements, true).join(', ')),
      ready: () => false,
    });
  }

  // ---- pets
  for (const pet of data.pets) {
    if (player.pets[pet.id] || !pet.bonuses?.length || active.has(`pet:${pet.id}`)) continue;
    const comp = String(pet.trigger?.component ?? '');
    const sk = comp.split('/')[0] ?? '';
    flat.push({
      id: `pet:${pet.id}`, kind: 'pet', label: pet.name, icon: pet.icon,
      mini: mkMini(rc, { id: `pet:${pet.id}`, kind: 'pet', label: pet.name, values: pet.bonuses, multiplier: 1 }),
      requirement: () => (sk ? `Found while ${skillName(ix, sk).toLowerCase()}` : 'Not obtainable yet'),
      ready: () => false,
    });
  }

  // ---- shop
  for (const p of data.shop.purchases) {
    const bonuses = p.provides?.bonuses;
    if (!bonuses?.length) continue;
    const owned = player.shop[p.id] ?? 0;
    const limit = p.defaultBuyLimit ?? 0;
    const remaining = limit > 0 ? limit - owned : 1;
    if (remaining <= 0) continue;
    flat.push({
      id: `shop:${p.id}`, kind: 'shop', label: remaining > 1 ? `${p.name} (x${remaining})` : p.name, icon: p.icon,
      mini: mkMini(rc, { id: `shop:${p.id}`, kind: 'shop', label: p.name, values: bonuses, multiplier: remaining }),
      requirement: () => { const u = reqLabels(rc, p.requirements, true); return u.length ? u[0]! : costText(rc, p); },
      ready: () => reqLabels(rc, p.requirements, true).length === 0,
    });
  }

  // ---- astrology
  const astro = player.skillExtras['MelvorBase:Astrology']?.action as {
    constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }>;
  } | undefined;
  const nodes = new Map(data.recipes.astrology.nodes.map((n) => [n.id, n]));
  for (const c of data.recipes.astrology.constellations) {
    const st = astro?.constellations?.[c.id];
    const minors = new Set(st?.unlockedMinorNodes ?? []);
    const majors = new Set(st?.unlockedMajorNodes ?? []);
    // Knowledge only grows while studying, so a constellation that cannot be studied yet blocks all its nodes.
    const studyBlock = (): string | undefined => {
      const s = requirementsStatus(rc, [...(c.requirements ?? []), ...(c.secondaryRequirements ?? [])]);
      return s.unlocked ? undefined : (s.reason ?? 'Requires more levels').replace(/^Requires /, '');
    };
    const add = (nid: string, idx: number, major: boolean) => {
      const n = nodes.get(nid);
      if (!n?.bonuses?.length || (major ? majors : minors).has(nid)) return;
      flat.push({
        id: `astrology:${nid}`, kind: 'astrology', label: `${c.name} ${n.name} (${major ? 'major' : 'minor'})`, icon: c.icon,
        mini: mkMini(rc, { id: `astrology:${nid}`, kind: 'astrology', label: n.name, values: n.bonuses, multiplier: 1 }),
        requirement: () => {
          const blocked = studyBlock();
          const labels = [...(blocked ? [blocked] : []), ...reqLabels(rc, n.unlockRequirements, true)];
          if (labels.length) return labels.join(', ');
          return major ? `${(idx + 1) * c.minorNodesPerMajorNode} minor nodes in ${c.name}` : `${compact(c.minorNodeUnlockKnowledge[idx] ?? 0)} ${c.name} knowledge`;
        },
        ready: () => false,
      });
    };
    c.minorNodes.forEach((nid, i) => add(nid, i, false));
    c.majorNodes.forEach((nid, i) => add(nid, i, true));
    const per = (c as unknown as { perMinorNodeBonuses?: import('../data/types.ts').ModifierValue[] }).perMinorNodeBonuses;
    const locked = c.minorNodes.filter((n) => !minors.has(n)).length;
    if (per?.length && locked > 0) {
      flat.push({
        id: `astrology:perMinor:${c.id}`, kind: 'astrology', label: `${c.name} (all minor nodes)`, icon: c.icon,
        mini: mkMini(rc, { id: `astrology:perMinor:${c.id}`, kind: 'astrology', label: c.name, values: per, multiplier: locked }),
        requirement: () => studyBlock() ?? `${locked} more minor nodes in ${c.name}`,
        ready: () => false,
      });
    }
  }

  // ---- thieving distractions (per location) and heist bonuses (per heist): applied by the game once their requirements are met
  if (skill === 'MelvorBase:Thieving') {
    type Def = { id: string; name: string; bonuses?: import('../data/types.ts').ModifierValue[]; requirements?: Requirement[]; linkedShopPurchase?: string };
    const distractions = new Map((data.recipes.thievingDistractions as unknown as Def[]).map((d) => [d.id, d]));
    for (const loc of data.recipes.thievingLocations as unknown as { id: string; name: string; availableDistractions?: string[] }[]) {
      for (const did of loc.availableDistractions ?? []) {
        const d = distractions.get(did);
        const id = `distraction:${loc.id}:${did}`;
        if (!d?.bonuses?.length || active.has(id)) continue;
        const purchase = d.linkedShopPurchase ? ix.purchases.get(d.linkedShopPurchase) : undefined;
        const src: ModifierSource = { id, kind: 'distraction', label: d.name, values: fillPlaceholders(d.bonuses, { Category: loc.id }), multiplier: 1 };
        flat.push({
          id, kind: purchase ? 'shop' : 'distraction', label: `${d.name} (${loc.name})`, icon: purchase?.icon, mini: mkMini(rc, src),
          requirement: () => {
            if (purchase) { const u = reqLabels(rc, purchase.requirements, true); return u.length ? u[0]! : costText(rc, purchase); }
            return reqLabels(rc, d.requirements, true).join(', ');
          },
          ready: () => !!purchase && reqLabels(rc, purchase.requirements, true).length === 0,
        });
      }
    }
    const heists = new Map((data.recipes.thievingHeistBonuses as unknown as Def[]).map((h) => [h.id, h]));
    for (const r of data.recipes.thieving) {
      for (const hid of (r.heistBonuses ?? []) as string[]) {
        const h = heists.get(hid);
        const id = `heist:${r.id}:${hid}`;
        if (!h?.bonuses?.length || active.has(id)) continue;
        const src: ModifierSource = { id, kind: 'heist', label: h.name, values: fillPlaceholders(h.bonuses, { Recipe: r.id }), multiplier: 1 };
        flat.push({
          id, kind: 'heist', label: `${h.name} (${r.name})`, mini: mkMini(rc, src),
          requirement: () => reqLabels(rc, h.requirements, true).join(', '),
          ready: () => false,
        });
      }
    }
  }

  // ---- toolbelt / potions
  const types = new Map<string, SlotType>();
  const sk = ix.skills.get(skill);
  const equipped = player.toolbelt[skill] ?? {};
  const equippedIds = new Set(Object.values(equipped).filter((e) => e.quantity > 0).map((e) => e.item));
  for (const sid of sk?.toolbeltSlots ?? []) {
    const slot = ix.toolbeltSlots.get(sid);
    if (!slot) continue;
    const eq = equipped[sid];
    const occupied = !!eq && eq.quantity > 0;
    if (!occupied && !strictRequirements(rc, slot.unlockRequirements).met) continue;
    let t = types.get(slot.fitsType);
    if (!t) types.set(slot.fitsType, (t = { type: slot.fitsType, kind: slot.fitsType.endsWith('Potion') ? 'potion' : 'toolbelt', slots: [], cands: [] }));
    const it = occupied ? ix.items.get(eq!.item) : undefined;
    const bonuses = it?.capabilities?.toolbelt?.bonuses;
    t.slots.push({
      id: sid, name: slot.name ?? sid.replace(/^.*:/, ''),
      equipped: occupied ? {
        item: eq!.item, name: itemName(ix, eq!.item), icon: it?.icon,
        mini: bonuses?.length ? mkMini(rc, { id: `toolbelt:${eq!.item}`, kind: t.kind, label: itemName(ix, eq!.item), values: bonuses, multiplier: 1 }) : null,
      } : undefined,
    });
  }
  if (types.size) {
    for (const item of data.items as Item[]) {
      const tb = item.capabilities?.toolbelt;
      if (!tb?.bonuses?.length) continue;
      const t = types.get(tb.fitsInSlot);
      if (!t || equippedIds.has(item.id) || active.has(`toolbelt:${item.id}`)) continue;
      const consumable = !!tb.canEquipQuantity && (tb.consumesOn?.length ?? 0) > 0;
      const equipUnmet = memo(() => reqLabels(rc, tb.requirements, true));
      const consumableInfo = memo(() => (consumable ? consumableInfoOf(rc, item.id) : undefined));
      t.cands.push({
        id: `toolbelt:${item.id}`, kind: t.kind, label: item.name, icon: item.icon, item: item.id,
        mini: mkMini(rc, { id: `toolbelt:${item.id}`, kind: t.kind, label: item.name, values: tb.bonuses, multiplier: 1 }),
        // The item's own equip requirement comes first: owning it does not help before it can be equipped.
        requirement: memo(() => {
          const unmet = equipUnmet();
          if (unmet.length) return unmet.join(', ');
          if (consumable && (rc.player.bank.totals[item.id] ?? 0) <= 0) {
            const shop = acquireIndex(rc).shop.get(item.id);
            if (shop && reqLabels(rc, shop.requirements, true).length === 0) {
              const stack = shop.provides?.items?.find((x) => x.item === item.id)?.quantity ?? 1;
              return `${costText(rc, shop)} per ${compact(stack)}`;
            }
          }
          return acquireText(rc, item.id);
        }),
        ready: memo(() => equipUnmet().length === 0 && (consumable ? (rc.player.bank.totals[item.id] ?? 0) > 0 : itemReady(rc, item.id))),
        ...(consumable ? { consumable: consumableInfo } : {}),
      });
    }
  }
  return { flat, types: [...types.values()] };
}


/** Potential of one stat: what the missing sources would add to `total` in the query context `objects` (see the module comment). */
function statPotential(cands: Candidates, stat: string, ref: StatRef | undefined, objects: Set<string> | undefined, total: number): StatPotential {
  const pot: StatPotential = { stat, ...(ref ? { statRef: ref } : {}), total, maxPossible: total, maxNow: total, missing: [], slots: [] };
  if (!ref || !objects) return pot;
  const ctx = { objects };
  const negative = getStatDef(ref)?.kind === 'Negative';
  const benefit = (v: number) => (negative ? -v : v);
  const valueOf = (c: { mini: ModifierEngine }) => c.mini.stat(ref, ctx).total;
  const entry = (c: Cand, value: number): MissingEntry => ({
    id: c.id, kind: c.kind, label: c.label, ...(c.icon ? { icon: c.icon } : {}), value, requirement: c.requirement(),
    ...(c.slot ? { slot: c.slot } : {}), ready: c.ready(),
    ...(c.consumable ? { consumable: c.consumable() } : {}),
  });

  for (const c of cands.flat) {
    const v = valueOf(c);
    if (Math.abs(v) < EPS || benefit(v) <= 0) continue;
    pot.missing.push(entry(c, v));
  }
  pot.missing.sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || benefit(b.value) - benefit(a.value));
  let max = total + pot.missing.reduce((s, e) => s + e.value, 0);
  let maxNow = total + pot.missing.filter((e) => e.ready).reduce((s, e) => s + e.value, 0);

  for (const t of cands.types) {
    const vals = t.cands
      .map((c) => ({ c, v: valueOf(c) }))
      .filter((x) => Math.abs(x.v) >= EPS && benefit(x.v) > 0)
      .sort((a, b) => benefit(b.v) - benefit(a.v));
    const eqVals = t.slots.map((s) => (s.equipped?.mini ? valueOf({ mini: s.equipped.mini }) : 0));
    const eqSum = eqVals.reduce((s, v) => s + v, 0);
    // best distinct items for the type's slots, equipped items compete too
    const best = (list: number[]) => [...list, ...eqVals].filter((v) => benefit(v) > 0).sort((a, b) => benefit(b) - benefit(a)).slice(0, t.slots.length).reduce((s, v) => s + v, 0);
    max += best(vals.map((x) => x.v)) - eqSum;
    maxNow += best(vals.filter((x) => x.c.ready()).map((x) => x.v)) - eqSum;
    if (!vals.length) continue;
    t.slots.forEach((s, i) => {
      const all = vals.map(({ c, v }) => entry({ ...c, slot: { id: s.id, name: s.name } }, v));
      pot.slots.push({
        slot: { id: s.id, name: s.name }, kind: t.kind,
        ...(s.equipped ? { equipped: { item: s.equipped.item, name: s.equipped.name, icon: s.equipped.icon, value: eqVals[i]! } } : {}),
        best: all[0]!, all,
      });
    });
  }
  pot.maxPossible = max;
  pot.maxNow = maxNow;
  return pot;
}

export interface StatSpec {
  /** Key of the result (and `MissingEntry.stat`). */
  label: string;
  ref: StatRef;
  /** Context objects the stat is queried with (e.g. a thieving target's context from `engine.ctx`). */
  objects: Set<string>;
  /** Current total of the stat in that context. */
  total: number;
}

/** Missing bonuses of arbitrary stats of `skill` in arbitrary contexts (e.g. the stealth stats of one thieving target). */
export function missingForStats(rc: RateContext, skill: string, specs: readonly StatSpec[]): Record<string, StatPotential> {
  let m = candCache.get(rc);
  if (!m) candCache.set(rc, (m = new Map()));
  let cands = m.get(skill);
  if (!cands) m.set(skill, (cands = buildCandidates(rc, skill)));
  const out: Record<string, StatPotential> = {};
  for (const sp of specs) {
    const pot = statPotential(cands, sp.label, sp.ref, sp.objects, sp.total);
    for (const e of pot.missing) e.stat = sp.label;
    for (const g of pot.slots) for (const e of g.all) e.stat = sp.label;
    out[sp.label] = pot;
  }
  return out;
}

// ===================================================================================================== main
const KIND_ORDER: Record<string, number> = { 'mastery-rank': 0, shop: 1, distraction: 2, heist: 3, pet: 4, astrology: 5, agility: 6 };
const potCache = new WeakMap<RateContext, Map<string, SkillPotential>>();

/** Missing bonuses per stat of `skill` (cached per RateContext). */
export function missingBonuses(rc: RateContext, skill: string): SkillPotential {
  let cache = potCache.get(rc);
  if (!cache) potCache.set(rc, (cache = new Map()));
  const hit = cache.get(skill);
  if (hit) return hit;

  const out: SkillPotential = { skill, stats: {} };
  const rates = baseRates(rc, skill).rates;
  if (rates.unsupported) { cache.set(skill, out); return out; }

  let cands = candCache.get(rc)?.get(skill);
  if (!cands) {
    let m = candCache.get(rc);
    if (!m) candCache.set(rc, (m = new Map()));
    m.set(skill, (cands = buildCandidates(rc, skill)));
  }

  for (const [stat, st] of Object.entries(rates.skillBonuses)) {
    out.stats[stat] = statPotential(cands, stat, st.stat, st.query?.objects as Set<string> | undefined, st.total);
  }
  cache.set(skill, out);
  return out;
}
