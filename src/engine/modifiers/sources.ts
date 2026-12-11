/**
 * Modifier sources: everything that registers ModifierValues with the game's ModifierSystem, restricted to what
 * is persisted in the save. Each section mirrors the game rules that add the values (see docs/internal/ENGINE.md (local maintainer notes), "Modifiers").
 */
import type { GameData, Item, ModifierValue } from '../../data/types.ts';
import type { PlayerState } from '../../model/player.ts';
import { resolveValues, type EvalNotes } from './eval.ts';
import { allGuildStatus, agilityTechniqueLevel, huntingJournalLevel, requirementsMet, type GuildOptions, type GuildStatus } from './guild.ts';
import { runtimeObjectId, obj, deriveContext, valueObjects } from './contexts.ts';

export interface ModifierSource {
  /** Unique id, e.g. "toolbelt:MelvorBase:HobforgeGloves". Used by withChanges to remove a source. */
  id: string;
  /** toolbelt, potion, set-bonus, equipment, mastery-rank, shop, pet, astrology, astrology-event, bonfire, bait, hunting, farming, overgrowth, agility, distraction, heist, food, other. */
  kind: string;
  /** Readable label for breakdowns, e.g. "Hobforge Gloves (toolbelt)". */
  label: string;
  values: ModifierValue[];
  /** Quantity multiplier (ModifierSystem.Add multiplier): shop purchases owned, minor nodes unlocked, trap fails, ... */
  multiplier: number;
  /** Additional context objects every value of this source requires (per-instance runtime objects: hunting animal, agility obstacle). */
  extraObjects?: string[];
}

export interface CollectOptions extends GuildOptions {
  /** "Now" for time-based sources (bonfire burn time left, toolbelt potions). Default: the save timestamp. */
  now?: number;
}

export interface CollectResult {
  sources: ModifierSource[];
  notes: string[];
  /** Mastery guild status per skill (points, rank, uncertainty). */
  guild: Record<string, GuildStatus>;
}

const PLACEHOLDER = 'Placeholder:Placeholder';

/** Replaces `Placeholder:Placeholder` context entries of the given keys (templates: compost, watering, overgrowth). */
export function fillPlaceholders(values: readonly ModifierValue[], fill: Record<string, string>): ModifierValue[] {
  const sub = (ctx: Record<string, string>) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(ctx)) out[k] = v === PLACEHOLDER && fill[k] ? fill[k]! : v;
    return out;
  };
  return values.map((v) => ({
    ...v,
    context: sub(v.context ?? {}),
    ...(v.fromContext ? { fromContext: { ...v.fromContext, context: sub(v.fromContext.context ?? {}) } } : {}),
  }));
}

const nameOf = (x: { id: string; name?: string } | undefined, fallback: string) => x?.name ?? fallback.slice(fallback.indexOf(':') + 1);

export function collectModifierSources(data: GameData, player: PlayerState, opts: CollectOptions = {}): CollectResult {
  const sources: ModifierSource[] = [];
  const notes = new Set<string>();
  const en: EvalNotes = { add: (n) => notes.add(n) };
  const items = new Map<string, Item>(data.items.map((i) => [i.id, i]));
  const skillName = (id: string) => data.skills.find((s) => s.id === id)?.name ?? id;

  const add = (src: Omit<ModifierSource, 'multiplier'> & { multiplier?: number }) => {
    const values = resolveValues(src.values, player, en);
    if (!values.length || (src.multiplier ?? 1) === 0) return;
    sources.push({ multiplier: 1, ...src, values });
  };

  // ------------------------------------------------------------------ toolbelt (+ potions, utility items, set bonuses)
  // ToolbeltComponent.LoadBonuses: every equipped item adds its ToolbeltCapability.Bonuses with multiplier 1.
  // Requirements are only checked when equipping (TryEquipItem), never on load, so an equipped item is always active.
  const toolbeltSlotType = new Map(data.toolbelt.slots.map((s) => [s.id, s.fitsType]));
  const equippedToolbelt = new Set<string>();
  for (const [skill, slots] of Object.entries(player.toolbelt)) {
    for (const [slot, eq] of Object.entries(slots)) {
      if (!(eq.quantity > 0)) continue;
      const item = items.get(eq.item);
      const bonuses = item?.capabilities?.toolbelt?.bonuses;
      equippedToolbelt.add(eq.item);
      if (!bonuses?.length || !item) continue;
      const fits = toolbeltSlotType.get(slot) ?? '';
      const potion = fits.endsWith('Potion');
      add({
        id: `toolbelt:${eq.item}`, kind: potion ? 'potion' : 'toolbelt',
        label: `${item.name} (${skillName(skill)} ${potion ? 'potion' : 'toolbelt'})`, values: bonuses,
      });
    }
  }
  // Set bonuses (Toolbelt and Equipment): ActiveToolbeltSetBonus / ActiveEquipmentSetBonus. A bonus tier is active when
  // at least `itemCount` distinct items of the set are equipped.
  const equippedGear = new Set<string>();
  for (const e of Object.values(player.equipment)) equippedGear.add(e.item);
  // ToolbeltComponent.OnDataLoaded / EquipmentComponent: a component only tracks set bonuses whose AppliesTo is empty or
  // contains that component; items are counted per component (each skill's toolbelt separately, combat equipment separately).
  const toolbeltCounts = Object.entries(player.toolbelt).map(([skill, slots]) => ({
    skill, items: new Set(Object.values(slots).filter((e) => e.quantity > 0).map((e) => e.item)),
  }));
  for (const set of data.equipment.setBonuses as unknown as {
    id: string; name: string; items: string[]; appliesTo?: string[]; bonuses: { itemCount: number; modifiers: ModifierValue[] }[];
  }[]) {
    const applies = (component: string) => !set.appliesTo?.length || set.appliesTo.includes(component);
    const scopes: { suffix: string; count: number }[] = [];
    if (applies('MelvorBase:Combat/Equipment')) scopes.push({ suffix: '', count: set.items.filter((i) => equippedGear.has(i)).length });
    for (const t of toolbeltCounts) {
      if (applies(`${t.skill}/Toolbelt`)) scopes.push({ suffix: `:toolbelt:${t.skill}`, count: set.items.filter((i) => t.items.has(i)).length });
    }
    for (const sc of scopes) {
      for (const tier of set.bonuses ?? []) {
        if (sc.count >= tier.itemCount) {
          add({ id: `set:${set.id}:${tier.itemCount}${sc.suffix}`, kind: 'set-bonus', label: `${set.name} set (${tier.itemCount} pieces)`, values: tier.modifiers });
        }
      }
    }
  }

  // ------------------------------------------------------------------ combat equipment (skilling capes etc. also modify skilling stats)
  // EquipmentComponent.LoadBonuses: every equipped item adds EquipmentCapability.Bonuses. Items listed once (multi-slot items).
  for (const item of equippedGear) {
    const it = items.get(item);
    const bonuses = it?.capabilities?.equipment?.bonuses;
    if (it && bonuses?.length) add({ id: `equipment:${item}`, kind: 'equipment', label: `${it.name} (equipped)`, values: bonuses });
  }

  // ------------------------------------------------------------------ mastery guild
  // MasteryGuildComponent.LoadBonuses: every MasteryGuildBonus whose requirements (a MasteryGuildRank condition) are met
  // adds Rewards.Bonuses with multiplier 1. Rank reached: points >= ceil(TotalTaskPoints * PointPercentRequired).
  const guild = allGuildStatus(data, player, opts);
  const rankById = new Map(data.mastery.ranks.map((r) => [r.id, r]));
  for (const b of data.mastery.bonuses) {
    const bonuses = b.rewards?.bonuses;
    if (!bonuses?.length) continue;
    const g = guild[b.skill];
    if (!g) continue;
    let met = true;
    for (const req of b.requirements ?? []) {
      if (req.type === 'MelvorBase:MasteryGuildRank') met &&= g.reachedRanks.includes(req.rank as string);
      else { notes.add(`Mastery guild bonus ${b.id}: unhandled requirement ${req.type}, assumed met`); }
    }
    if (!met) continue;
    const rankReq = (b.requirements ?? []).find((r) => r.type === 'MelvorBase:MasteryGuildRank');
    const rank = rankReq ? rankById.get(rankReq.rank as string) : undefined;
    add({ id: `mastery:${b.id}`, kind: 'mastery-rank', label: `Mastery Guild: ${nameOf(rank, b.id)} (${skillName(b.skill)})`, values: bonuses });
  }
  for (const g of Object.values(guild)) {
    if (g.uncertain) notes.add(`${skillName(g.skill)} Mastery Guild: rank uncertain (${g.unknownTasks} tasks could not be evaluated from the save; ${g.points}-${g.maxPoints} of ${g.totalPoints} points)`);
  }

  // ------------------------------------------------------------------ pets
  // PetsComponent.LoadBonuses: unlocked pets add Pet.Bonuses (multiplier 1).
  for (const pet of data.pets) {
    if (player.pets[pet.id] && pet.bonuses?.length) add({ id: `pet:${pet.id}`, kind: 'pet', label: `Pet: ${pet.name}`, values: pet.bonuses });
  }

  // ------------------------------------------------------------------ shop
  // ShopComponent.LoadBonuses: AddOrUpdate(purchase, Provides.Bonuses, quantity purchased).
  for (const p of data.shop.purchases) {
    const qty = player.shop[p.id] ?? 0;
    const bonuses = p.provides?.bonuses;
    if (qty > 0 && bonuses?.length) add({ id: `shop:${p.id}`, kind: 'shop', label: `Shop: ${p.name}`, values: bonuses, multiplier: qty });
  }

  // ------------------------------------------------------------------ astrology
  // ActiveAstrologyConstellation.LoadBonuses: every unlocked minor/major node adds its Bonuses (x1); PerMinorNodeBonuses
  // is added with multiplier = number of unlocked minor nodes. ActiveBonusesEvent adds Event.Bonuses while IsActivated.
  const astro = player.skillExtras['MelvorBase:Astrology']?.action as {
    constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }>;
    activeBonuses?: { event: string; isActivated: boolean; chargesLeft: number } | null;
  } | undefined;
  if (astro) {
    const nodes = new Map(data.recipes.astrology.nodes.map((n) => [n.id, n]));
    for (const c of data.recipes.astrology.constellations) {
      const st = astro.constellations?.[c.id];
      if (!st) continue;
      for (const nid of [...st.unlockedMinorNodes, ...st.unlockedMajorNodes]) {
        const n = nodes.get(nid);
        if (n?.bonuses?.length) add({ id: `astrology:${nid}`, kind: 'astrology', label: `Astrology: ${c.name} ${n.name} (${n.nodeType.replace(/.*:/, '').toLowerCase()} node)`, values: n.bonuses });
      }
      const per = (c as unknown as { perMinorNodeBonuses?: ModifierValue[] }).perMinorNodeBonuses;
      if (per?.length && st.unlockedMinorNodes.length > 0) {
        add({ id: `astrology:perMinor:${c.id}`, kind: 'astrology', label: `Astrology: ${c.name} (per minor node)`, values: per, multiplier: st.unlockedMinorNodes.length });
      }
    }
    if (astro.activeBonuses?.isActivated) {
      const ev = data.recipes.astrology.bonusEvents.find((e) => e.id === astro.activeBonuses!.event) as unknown as { name: string; bonuses?: ModifierValue[] } | undefined;
      if (ev?.bonuses?.length) add({ id: `astrology-event:${astro.activeBonuses.event}`, kind: 'astrology-event', label: `Astrology event: ${ev.name}`, values: ev.bonuses });
    }
  }

  // ------------------------------------------------------------------ firemaking bonfire
  // FiremakingBonfireComponent.LoadBonuses: current bonfire's Bonuses while IsActive and the burn timer has time left.
  const bonfire = player.skillExtras['MelvorBase:Firemaking']?.bonfire as { bonfire: string | null; isActive: boolean; timer: { ticksLeft: number } } | undefined;
  if (bonfire?.bonfire && bonfire.isActive && bonfire.timer.ticksLeft > 0) {
    const bf = data.recipes.bonfires.find((b) => b.id === bonfire.bonfire);
    if (bf?.bonuses?.length) add({ id: `bonfire:${bf.id}`, kind: 'bonfire', label: `Bonfire: ${bf.name}`, values: bf.bonuses });
  } else if (bonfire?.bonfire) {
    notes.add('Firemaking bonfire is not burning (no time left or not active): its bonuses are not applied');
  }

  // ------------------------------------------------------------------ fishing bait
  // FishingBaitComponent.AddBaitModifiers: selected bait while at least 1 is in the bank.
  const bait = player.skillExtras['MelvorBase:Fishing']?.bait as string | null | undefined;
  if (bait && (player.bank.totals[bait] ?? 0) >= 1) {
    const it = items.get(bait);
    const bonuses = it?.capabilities?.fishingBait?.bonuses;
    if (it && bonuses?.length) add({ id: `bait:${bait}`, kind: 'bait', label: `Bait: ${it.name}`, values: bonuses });
  }

  // ------------------------------------------------------------------ woodcutting overgrowth
  // ActiveOvergrowthEffect: Effect.Bonuses with the Recipe placeholder filled with the tree; active while stacks are left.
  const wc = player.skillExtras['MelvorBase:Woodcutting']?.action as { trees?: Record<string, { effects: Record<string, number> }> } | undefined;
  if (wc?.trees) {
    for (const [tree, st] of Object.entries(wc.trees)) {
      for (const [effectId, stacks] of Object.entries(st.effects ?? {})) {
        if (!(stacks > 0)) continue;
        const eff = data.recipes.overgrowthEffects.find((e) => e.id === effectId) as unknown as { name: string; bonuses?: ModifierValue[] } | undefined;
        if (eff?.bonuses?.length) {
          add({ id: `overgrowth:${tree}:${effectId}`, kind: 'overgrowth', label: `${eff.name} on ${nameOf(data.recipes.woodcutting.find((t) => t.id === tree), tree)}`, values: fillPlaceholders(eff.bonuses, { Recipe: tree }) });
        }
      }
    }
  }

  // ------------------------------------------------------------------ hunting (per animal, bound to the animal's runtime object)
  collectHunting(data, player, add, items);

  // ------------------------------------------------------------------ agility (technique difficulty-met bonuses, per obstacle)
  collectAgility(data, player, add, sources);

  // ------------------------------------------------------------------ farming plots
  collectFarming(data, player, add, items, notes);

  // ------------------------------------------------------------------ thieving: distractions, heist bonuses, food bonuses
  collectThieving(data, player, add, items);

  // Not persisted / not modelled
  notes.add('Not modelled: ranching variants/enclosure upgrades, rare events, combat prayers/food/potions, farming plots that are still growing (need the farming engine).');

  return { sources, notes: [...notes], guild };
}

type AddFn = (src: Omit<ModifierSource, 'multiplier'> & { multiplier?: number }) => void;

// ====================================================================================================== thieving
/**
 * Bonuses the game applies on its own while their requirements are met (nothing of this is stored in the save):
 *   - distraction (ActiveThievingLocation): the distraction's bonuses with the Category placeholder = the location id, multiplier 1,
 *     for every distraction listed in the location's AvailableDistractions.
 *   - heist bonus (ActiveThievingRecipe): the heist bonus' bonuses with the Recipe placeholder = the heist recipe id, multiplier 1,
 *     for every id in the recipe's HeistBonuses.
 *   - selected food (FoodComponent.SelectFood / LoadBonuses): Food.Bonuses.Modifiers while the food is selected on the component
 *     they name (Thieving/Food) and at least one is in the bank.
 */
function collectThieving(data: GameData, player: PlayerState, add: AddFn, items: Map<string, Item>): void {
  const distractions = new Map(data.recipes.thievingDistractions.map((d) => [d.id, d as unknown as ThievingBonusDef]));
  for (const loc of data.recipes.thievingLocations as unknown as { id: string; name: string; availableDistractions?: string[] }[]) {
    for (const did of loc.availableDistractions ?? []) {
      const d = distractions.get(did);
      if (!d?.bonuses?.length || !requirementsMet(d.requirements, player, data)) continue;
      add({ id: `distraction:${loc.id}:${did}`, kind: 'distraction', label: `Distraction: ${d.name} (${loc.name})`, values: fillPlaceholders(d.bonuses, { Category: loc.id }) });
    }
  }
  const heists = new Map(data.recipes.thievingHeistBonuses.map((h) => [h.id, h as unknown as ThievingBonusDef]));
  for (const r of data.recipes.thieving) {
    for (const hid of (r.heistBonuses ?? []) as string[]) {
      const h = heists.get(hid);
      if (!h?.bonuses?.length || !requirementsMet(h.requirements, player, data)) continue;
      add({ id: `heist:${r.id}:${hid}`, kind: 'heist', label: `Heist bonus: ${h.name} (${r.name})`, values: fillPlaceholders(h.bonuses, { Recipe: r.id }) });
    }
  }
  const food = player.thievingFood;
  if (food && (player.bank.totals[food] ?? 0) > 0) {
    const it = items.get(food);
    const b = it?.capabilities?.food?.bonuses;
    if (it && b?.modifiers?.length && b.component === 'MelvorBase:Thieving/Food') {
      add({ id: `food:${food}`, kind: 'food', label: `Food: ${it.name} (thieving)`, values: b.modifiers });
    }
  }
}

interface ThievingBonusDef { id: string; name: string; bonuses?: ModifierValue[]; requirements?: unknown[] }

// ====================================================================================================== hunting
function collectHunting(data: GameData, player: PlayerState, add: AddFn, items: Map<string, Item>): void {
  const action = player.skillExtras['MelvorBase:Hunting']?.action as {
    animals?: Record<string, { selectedTrap: string | null; useBait: boolean; trapFailCount: number; traplessEnabled: boolean }>;
  } | undefined;
  const journal = player.skillExtras['MelvorBase:Hunting']?.journal as { entries: Record<string, { xp: number }> } | undefined;
  if (!action && !journal) return;
  const jb = (data.recipes.hunting.journalBonuses as unknown as { id: string; unlockLevel: number; journalModifierTemplate?: ModifierValue[] }[]);
  for (const a of data.recipes.hunting.animals) {
    const extra = [obj('Runtime', runtimeObjectId('hunting', a.id))];
    const st = action?.animals?.[a.id];
    // ActiveHuntingAnimal.OnSaveLoaded -> AddJournalModifiers(1, journal level): level bonuses accumulate.
    const level = huntingJournalLevel(journal?.entries[a.id]?.xp ?? 0);
    for (const b of jb) {
      if (b.unlockLevel <= level && b.journalModifierTemplate?.length) {
        add({ id: `hunting:journal:${a.id}:${b.id}`, kind: 'hunting', label: `Hunting journal: ${a.name} level ${b.unlockLevel}`, values: b.journalModifierTemplate, extraObjects: extra });
      }
    }
    if (!st) continue;
    if (st.traplessEnabled) {
      if (a.traplessBonuses?.length) add({ id: `hunting:trapless:${a.id}`, kind: 'hunting', label: `Trapless: ${a.name}`, values: a.traplessBonuses, extraObjects: extra });
    } else if (st.selectedTrap) {
      const trap = items.get(st.selectedTrap);
      const cap = trap?.capabilities?.huntingTrap;
      if (trap && cap?.trapBonuses?.length) add({ id: `hunting:trap:${a.id}`, kind: 'hunting', label: `${trap.name} (trap, ${a.name})`, values: cap.trapBonuses, extraObjects: extra });
      if (trap && cap?.failBonuses?.length && st.trapFailCount > 0) {
        add({ id: `hunting:fail:${a.id}`, kind: 'hunting', label: `${trap.name} (failed traps, ${a.name})`, values: cap.failBonuses, extraObjects: extra, multiplier: st.trapFailCount });
      }
    }
    if (st.useBait && a.preferredBait && a.baitModifierTemplate?.length && (player.bank.totals[a.preferredBait] ?? 0) > 0) {
      add({ id: `hunting:bait:${a.id}`, kind: 'hunting', label: `Bait: ${items.get(a.preferredBait)?.name ?? a.preferredBait} (${a.name})`, values: a.baitModifierTemplate, extraObjects: extra });
    }
  }
}

// ====================================================================================================== agility
function collectAgility(data: GameData, player: PlayerState, add: AddFn, sources: readonly ModifierSource[]): void {
  const xps = player.skillExtras['MelvorBase:Agility']?.techniques as Record<string, number> | undefined;
  if (!xps) return;
  const techniques = (data.recipes.agility.techniques as unknown as { id: string; name?: string; levelCap?: number; difficultyMetBonuses?: ModifierValue[] }[])
    .filter((t) => t.difficultyMetBonuses?.length);
  // ActiveAgilityObstacle.UpdateTechniqueDifficultyModifiers: for EVERY obstacle, every technique adds its DifficultyMetBonuses
  // (bound to the obstacle's runtime object) while technique level >= Stats.ObstacleDifficulty
  // (= base difficulty + FlatObstacleDifficulty in the obstacle's context, clamped >= 0 by the stat).
  // No technique bonus touches FlatObstacleDifficulty, so the difficulty can be taken from the sources collected so far.
  const diffSources = sources.map((src) => ({ src, vals: src.values.filter((v) => v.stat.name === 'FlatObstacleDifficulty') })).filter((x) => x.vals.length);
  for (const o of data.recipes.agility.obstacles) {
    const query = deriveContext(data, 'AgilityAction', { skill: 'MelvorBase:Agility', obstacle: o.id }).objects;
    let flat = 0;
    for (const { src, vals } of diffSources) {
      for (const v of vals) {
        let ok = true;
        for (const x of valueObjects(v, src.extraObjects)) if (!query.has(x)) { ok = false; break; }
        if (ok) flat += v.value * src.multiplier;
      }
    }
    const difficulty = Math.max(0, o.difficulty + flat);
    for (const t of techniques) {
      const level = agilityTechniqueLevel(xps[t.id] ?? 0, t.levelCap ?? 99);
      if (level < difficulty) continue;
      add({ id: `agility:${t.id}:${o.id}`, kind: 'agility', label: `Agility: ${t.name ?? t.id} level ${level} (${o.name})`, values: t.difficultyMetBonuses!, extraObjects: [obj('Runtime', runtimeObjectId('agility', o.id))] });
    }
  }
}

// ====================================================================================================== farming
function collectFarming(data: GameData, player: PlayerState, add: AddFn, items: Map<string, Item>, notes: Set<string>): void {
  const passive = player.skillExtras['MelvorBase:Farming']?.passive as {
    plots: Record<string, { state: string; recipe: string | null; currentCompost: string | null; isWatered: boolean }>;
  } | undefined;
  if (!passive) return;
  const categories = new Map(data.recipes.farming.categories.map((c) => [c.id, c as unknown as { wateringModifierTemplate?: ModifierValue[] }]));
  const plotCat = new Map(data.recipes.farming.plots.map((p) => [p.id, p.category as string | undefined]));
  const recipes = new Map(data.recipes.farming.recipes.map((r) => [r.id, r]));
  for (const [plotId, st] of Object.entries(passive.plots)) {
    if (st.state === 'locked') continue;
    const fill = { Plot: plotId };
    // ProvidingBonusesState.LoadBonuses: BonusesWhenGrown x1 while the crop provides bonuses ("bonus" state).
    // GrowingState adds them x PercentBonusesWhileGrowing (a stat): not resolved here.
    if (st.recipe && st.state === 'bonus') {
      const r = recipes.get(st.recipe);
      if (r?.bonusesWhenGrown?.length) add({ id: `farming:bonus:${plotId}`, kind: 'farming', label: `${r.name} (grown on ${plotId.replace(/.*:/, '')})`, values: fillPlaceholders(r.bonusesWhenGrown, fill) });
    } else if (st.recipe && st.state === 'growing' && recipes.get(st.recipe)?.bonusesWhenGrown?.length) {
      notes.add('Farming: growing crops that give bonuses while growing are scaled by PercentBonusesWhileGrowing; not applied by the generic collector');
    }
    // ActiveFarmingPlot.AddCompostModifiers / AddWateringModifiers: template with the Plot placeholder filled.
    if (st.currentCompost) {
      const t = items.get(st.currentCompost)?.capabilities?.compost?.compostModifierTemplate;
      if (t?.length) add({ id: `farming:compost:${plotId}`, kind: 'farming', label: `${items.get(st.currentCompost)?.name} (compost on ${plotId.replace(/.*:/, '')})`, values: fillPlaceholders(t, fill) });
    }
    if (st.isWatered) {
      const t = categories.get(plotCat.get(plotId) ?? '')?.wateringModifierTemplate;
      if (t?.length) add({ id: `farming:water:${plotId}`, kind: 'farming', label: `Watering (${plotId.replace(/.*:/, '')})`, values: fillPlaceholders(t, fill) });
    }
  }
}
