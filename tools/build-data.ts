/**
 * Builds public/data/game-data.json from gamedata/raw/MelvorBase.json.
 *
 *   npm run build-data
 *
 * The raw package is normalized generically:
 *  - keys camelCased, ids namespaced ("IronBar" -> "MelvorBase:IronBar"), `DisplayName` -> `name`
 *  - null / false / empty arrays / empty objects are dropped (absent = null / false / empty)
 *  - UI-only noise (audio, textures, sprites, colours, dialogue, ...) is dropped
 *  - `{Entity, Component}` -> "Entity/Component"; `{Type, Data}` -> `{type, ...data}`
 *  - `[{Key,Value}]`, `[{Stat,Value}]`, `[{DamageType,Value}]` -> Records
 *  - every bonus container / modifier is converted to `ModifierValue[]` (see src/data/types.ts)
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RAW = resolve(ROOT, "gamedata/raw/MelvorBase.json");
const META = resolve(ROOT, "gamedata/raw/meta.json");
const OUT = resolve(ROOT, "public/data/game-data.json");

type J = any;
const raw: J = JSON.parse(readFileSync(RAW, "utf8").replace(/^﻿/, ""));
const meta: J = JSON.parse(readFileSync(META, "utf8").replace(/^﻿/, ""));
const NS: string = raw.Namespace;
const O: Record<string, J[]> = raw.Objects;
const EC: Record<string, J> = raw.EntityConfig;

const pref = (id: string): string => (id.includes(":") ? id : `${NS}:${id}`);
const lower = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
const local = (id: string): string => id.slice(id.indexOf(":") + 1);

const DROP_KEY =
  /Audio$|Texture|Sprite|Hex$|Colou?r|Background|Music|LabelSettings|^Images?$|Images$|MouseReaction|SoundEffects|ShowInMilestones|OnlyShowWhenRecipesAvailable|ShowSubcategoryButtons|LogToEventLog|ShowPurchasedIndicator|ShowBuyLimit|IgnoreCompletion|CompletionDialogue|Dialogue|GridPosition|AltGridPositions|SightingText|UnlockText|VisualOnly|InvertedMedia|LeafMedia|ButtonTextures|^Height$|ExcludeFromJump|^LegacyIcon|OverrideIngredientError|^Observation$/;

// ---------- modifiers ----------

function isStatObj(s: J): boolean {
  return s && typeof s === "object" && "StatsType" in s;
}
function isModifier(o: J): boolean {
  return o && typeof o === "object" && !Array.isArray(o) && "Value" in o && (isStatObj(o.Stat) || "StatGroup" in o);
}
function ctxString(c: J): string {
  if (c && typeof c === "object" && "Entity" in c && "Component" in c) return `${c.Entity}/${c.Component}`;
  return String(c);
}
function toContext(lc: J): { component?: string; context: Record<string, string> } {
  const context: Record<string, string> = {};
  let component: string | undefined;
  if (lc && typeof lc === "object") {
    for (const [k, v] of Object.entries(lc)) {
      if (v == null) continue;
      if (k === "Component") component = ctxString(v);
      else context[k] = typeof v === "string" ? v : ctxString(v);
    }
  }
  return component === undefined ? { context } : { component, context };
}
function toModifier(m: J): J {
  const out: J = {};
  if (m.StatGroup !== undefined && !m.Stat) out.stat = { group: m.StatGroup };
  else out.stat = { type: m.Stat.StatsType, name: m.Stat.Name };
  out.value = m.Value;
  Object.assign(out, toContext(m.LocalContext));
  if (!out.context) out.context = {};
  if (m.FromContext) {
    const d = m.FromContext.Data ?? {};
    const fc = toContext(d);
    out.fromContext = { type: m.FromContext.Type, ...(fc.component ? { component: fc.component } : {}), context: fc.context };
  }
  if (m.Condition) out.condition = norm(m.Condition);
  if (m.Scaling) out.scaling = norm(m.Scaling);
  return out;
}
function toCombatEffectModifier(ce: J): J {
  return {
    stat: { type: "CombatEffect", name: "Effect" },
    value: ce.Chance ?? 1,
    context: {},
    ...(ce.Condition ? { condition: norm(ce.Condition) } : {}),
    ...(ce.Scaling ? { scaling: norm(ce.Scaling) } : {}),
    combatEffect: { character: ctxString(ce.Character), modifier: ce.Modifier },
  };
}
function isBonusContainer(o: J): boolean {
  return o && typeof o === "object" && Array.isArray(o.Global) && Array.isArray(o.Component) && Array.isArray(o.CombatEffect);
}
function toBonuses(o: J): J[] {
  return [
    ...o.Global.map(toModifier),
    ...o.Component.map(toModifier),
    ...o.CombatEffect.map(toCombatEffectModifier),
  ];
}

// ---------- generic normalizer ----------

function onlyKeys(o: J, keys: string[]): boolean {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => k.includes(x));
}
function recordFrom(arr: J[], kk: string): J | undefined {
  if (!arr.length) return undefined;
  if (!arr.every((e) => e && typeof e === "object" && !Array.isArray(e) && onlyKeys(e, [kk, "Value"]) && typeof e[kk] === "string")) return undefined;
  const r: Record<string, number> = {};
  // duplicate keys are summed (what the game's modifier sum would do)
  for (const e of arr) r[e[kk]] = (r[e[kk]] ?? 0) + e.Value;
  return r;
}

function norm(v: J): J {
  if (v === null || v === undefined || v === false || v === "") return undefined;
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) {
    for (const kk of ["Key", "Stat", "DamageType"]) {
      const r = recordFrom(v, kk);
      if (r) return r;
    }
    const a = v.map(norm).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (isBonusContainer(v)) {
    const b = toBonuses(v);
    return b.length ? b : undefined;
  }
  if (isModifier(v)) return toModifier(v);
  if (onlyKeys(v, ["Entity", "Component"])) return ctxString(v);
  if (onlyKeys(v, ["Type", "Data"]) && v.Data && typeof v.Data === "object") {
    const out: J = { type: v.Type };
    for (const [k, x] of Object.entries(v.Data)) {
      if (k === "Id" && typeof x === "string" && /^\d+$/.test(x)) continue;
      if (DROP_KEY.test(k)) continue;
      const n = norm(x);
      if (n !== undefined) out[lower(k)] = n;
    }
    return out;
  }
  const out: J = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "DisplayName" && x && typeof x === "object") {
      const d = x as J;
      out.name = d.Singular;
      if (d.Plural && d.Plural !== d.Singular) out.plural = d.Plural;
      continue;
    }
    if (k === "DisplayName") {
      out.name = x;
      continue;
    }
    if (DROP_KEY.test(k)) continue;
    const n = norm(x);
    if (n === undefined) continue;
    if (k === "Media" || k === "Icon") {
      if (typeof n !== "string" || n.includes("missing_artwork")) continue;
      out.icon = n;
      continue;
    }
    out[lower(k)] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Normalize a top-level object: namespaced id, generic normalization. */
function normObj(o: J): J {
  const { Id, ...rest } = o;
  const n = norm(rest) ?? {};
  return { id: pref(Id), ...n };
}

// ---------- skill ownership (EntityConfig) ----------

const SKIP_LIST_KEY =
  /Statistics$|Sidebar|HeaderOptions|CompletionOrder|DefaultItemOrder|^NPCs$|^Quests$|CustomNPCIcons|DaySegments|WeatherTypes|GlobalTimedEvents|GlobalActionEvents|^GlobalEvents$/;
// Ids are only unique within one object type (Woodcutting "OakTree" vs Farming "OakTree"), so ownership is keyed by
// `${objectType}|${id}`. Each EntityConfig list is mapped to the object type(s) whose ids it lists.
const NOT_OWNED_TYPES = new Set(["Item", "Quest"]);
const idsByType = new Map<string, Set<string>>();
for (const [t, rows] of Object.entries(O)) idsByType.set(t, new Set(rows.map((r) => r.Id && pref(r.Id)).filter(Boolean)));
function typesForList(key: string, ids: string[]): string[] {
  const cover = [...idsByType.entries()]
    .filter(([t]) => !NOT_OWNED_TYPES.has(t))
    .map(([t, s]) => [t, ids.filter((i) => s.has(i)).length] as const)
    .filter(([, n]) => n > 0);
  let full = cover.filter(([, n]) => n === ids.length).map(([t]) => t);
  if (full.length > 1 && key !== "Purchases") full = full.filter((t) => t !== "ShopPurchase");
  if (full.length) return full.slice(0, 1);
  return cover.filter(([, n]) => n >= ids.length * 0.1).map(([t]) => t); // mixed lists (Combat.Areas = areas + dungeons)
}
const ownerOf = new Map<string, Set<string>>();
const ordersBySkill: Record<string, Record<string, string[]>> = {};
for (const [ent, cfg] of Object.entries(EC)) {
  for (const [key, list] of Object.entries<J>(cfg)) {
    if (!Array.isArray(list) || !list.length || SKIP_LIST_KEY.test(key)) continue;
    if (!list.every((e) => e && typeof e.Id === "string")) continue;
    const sorted = [...list].sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0)).map((e) => pref(e.Id));
    (ordersBySkill[ent] ??= {})[lower(key)] = sorted;
    if (key === "Categories" || /Items$/.test(key)) continue; // categories are shared between skills; *Items lists hold items
    for (const t of typesForList(key, sorted)) {
      for (const id of sorted) {
        const k = `${t}|${id}`;
        if (!ownerOf.has(k)) ownerOf.set(k, new Set());
        ownerOf.get(k)!.add(ent);
      }
    }
  }
}
function withSkill(type: string, o: J): J {
  const s = ownerOf.get(`${type}|${o.id}`);
  if (s && s.size === 1 && !o.skill) return { ...o, skill: [...s][0] };
  return o;
}
function table(type: string, f: (o: J) => J = (o) => o, owner = true): J[] {
  return (O[type] ?? []).map((o) => {
    const n = normObj(o);
    const r = owner ? withSkill(type, n) : n;
    return f(r);
  });
}

// ---------- items ----------

function shortCap(k: string): string {
  return lower(local(k));
}
const items = (O.Item ?? []).map((it) => {
  const n = normObj(it);
  if (n.capabilities) {
    const caps: J = {};
    for (const [k, v] of Object.entries<J>(n.capabilities)) caps[shortCap(k)] = v;
    n.capabilities = caps;
  }
  if (n.bankTags) n.bankTags = n.bankTags.map((t: J) => ({ tag: t.bankTag, ...(t.isProduct ? { isProduct: true } : {}), ...(t.isIngredient ? { isIngredient: true } : {}) }));
  return n;
});

// ---------- combat (lean) ----------

function combatLevel(l: Record<string, number>): number {
  const g = (k: string) => l[`${NS}:${k}`] ?? 1;
  const base = 0.25 * (g("Defence") + g("Hitpoints"));
  const melee = 0.325 * (g("Attack") + g("Strength"));
  const ranged = 0.325 * Math.floor(1.5 * g("Ranged"));
  const magic = 0.325 * Math.floor(1.5 * g("Magic"));
  return Math.floor(base + Math.max(melee, ranged, magic));
}
const enemies = table("Enemy", (e) => {
  const levels = e.levels ?? {};
  const out: J = {
    id: e.id,
    name: e.name,
    combatLevel: combatLevel(levels),
    hitpoints: levels[`${NS}:Hitpoints`] ?? 0,
    levels,
  };
  if (e.stats?.stats?.[`${NS}:AttackInterval`]) out.attackInterval = e.stats.stats[`${NS}:AttackInterval`];
  if (e.drops) out.drops = e.drops;
  if (e.requirements) out.requirements = e.requirements;
  if (e.displayRequirements) out.displayRequirements = e.displayRequirements;
  return out;
}, false);

// ---------- quests (minimal) ----------

const quests = (O.Quest ?? []).map((q) => {
  const n = normObj({ Id: q.Id, DisplayName: q.DisplayName, Category: q.Category, Rewards: q.Rewards, Requirements: q.Requirements });
  return n;
});

// ---------- skills ----------

const navByEntity = new Map<string, J>();
for (const t of ["SkillNavigationOption", "LegacySkillNavigationOption"]) {
  for (const n of O[t] ?? []) if (n.Entity && !navByEntity.has(n.Entity)) navByEntity.set(n.Entity, n);
}
const COMBAT_SKILLS = new Set(["Combat", "Attack", "Strength", "Defence", "Hitpoints", "Ranged", "Magic", "Prayer", "Slayer"].map(pref));

// used for subcategory discovery
const allRecipeLike = new Map<string, J>();

const R = {
  artisan: table("ArtisanRecipe"),
  cooking: table("CookingRecipe"),
  woodcutting: table("WoodcuttingRecipe"),
  woodcuttingCategories: table("WoodcuttingRecipeCategory", (x) => x, false),
  mining: table("MiningRecipe"),
  miningCategories: table("MiningRecipeCategory", (x) => x, false),
  fishingLocations: table("FishingLocation"),
  fishing: table("FishingRecipe"),
  firemaking: table("FiremakingRecipe"),
  bonfires: table("FiremakingBonfire"),
  firemakingEvents: table("FiremakingEvent"),
  herblore: table("HerbloreRecipe"),
  potionGroups: table("HerblorePotionGroup"),
  potionPotencies: table("HerblorePotionPotency", (x) => x, false),
  potionClasses: table("HerblorePotionClass", (x) => x, false),
  thievingLocations: table("ThievingLocation"),
  thieving: table("ThievingRecipe"),
  thievingTypes: table("ThievingRecipeType", (x) => x, false),
  thievingDistractions: table("ThievingDistraction"),
  thievingHeistBonuses: table("ThievingHeistBonus"),
  hunting: {
    animals: table("HuntingAnimal"),
    locations: table("HuntingLocation"),
    tools: table("HuntingTool", (x) => x, false),
    trapTypes: table("HuntingTrapType", (x) => x, false),
    journalBonuses: table("HuntingJournalBonus"),
    species: table("HuntingAnimalSpecies", (x) => x, false),
  },
  agility: {
    courses: table("AgilityCourse"),
    locations: table("AgilityLocation"),
  obstacles: table("AgilityObstacle", (o) => (o.skill ? o : { ...o, skill: pref("Agility") })), // type is Agility-only; some are unlisted
    techniques: table("AgilityTechnique", (x) => x, false),
    paths: table("AgilityCoursePath"),
  },
  astrology: {
    constellations: table("AstrologyConstellation"),
    nodes: table("AstrologyNode"),
    starNodes: table("AstrologyStarNode", (x) => x, false),
    nodeTypes: table("AstrologyNodeType", (x) => x, false),
    eventTypes: table("AstrologyEventType", (x) => x, false),
    bonusEvents: table("AstrologyBonusesEvent", (x) => x, false),
    itemEvents: table("AstrologyItemEvent", (x) => x, false),
    observationEvents: table("AstrologyObservationEvent", (x) => x, false),
    tableEvents: table("AstrologyTableEvent", (x) => x, false),
  },
  farming: {
    plots: table("FarmingPlot"),
    recipes: table("FarmingRecipe"),
    categories: table("FarmingCategory", (x) => x, false),
  },
  ranching: {
    animals: table("RanchingAnimal"),
    variants: table("RanchingAnimalVariant", (x) => x, false),
    lands: table("RanchingLand"),
    categories: table("RanchingCategory", (x) => x, false),
    enclosures: table("RanchingEnclosure"),
    enclosureUpgrades: table("RanchingEnclosureUpgrade"),
  },
  grainMill: {
    mills: table("GrainMill"),
    recipes: table("GrainMillRecipe"),
    categories: table("FarmingMillCategory", (x) => x, false),
  },
  categories: table("RecipeCategory", (x) => x, false),
  subcategories: table("RecipeSubcategory", (x) => x, false),
  goalCategories: table("RecipeGoalCategory", (x) => x, false),
  rewardModes: [...table("SacrificialAnvilRewardMode"), ...table("AstralOfferingsRewardMode")],
  overgrowthEffects: table("OvergrowthEffect"),
};
const recipeSources: J[][] = [
  R.artisan, R.cooking, R.woodcutting, R.mining, R.fishing, R.firemaking, R.herblore, R.thieving,
  R.hunting.animals, R.agility.courses, R.astrology.constellations, R.farming.recipes, R.ranching.animals, R.grainMill.recipes,
];
for (const src of recipeSources) for (const r of src) allRecipeLike.set(r.id, r);

const skills: J[] = [];
for (const [ent, cfg] of Object.entries<J>(EC)) {
  const hasSkillShape = cfg.MasteryGuildCategories || cfg.ToolbeltSlots;
  if (!hasSkillShape) continue;
  const ord = ordersBySkill[ent] ?? {};
  const nav = navByEntity.get(ent);
  const recipeIds = ord.recipes ?? ord.animals ?? ord.courses ?? ord.constellations ?? [];
  const catIds = ord.categories ?? ord.locations ?? [];
  const categories = catIds.map((c) => {
    const subs: string[] = [];
    for (const rid of recipeIds) {
      const r = allRecipeLike.get(rid);
      if (r && r.category === c && r.subcategory && !subs.includes(r.subcategory)) subs.push(r.subcategory);
    }
    return subs.length ? { id: c, subcategories: subs } : { id: c };
  });
  const order: Record<string, string[]> = {};
  for (const [k, ids] of Object.entries(ord)) {
    if (["categories", "recipes", "toolbeltSlots", "pets", "animals", "courses", "constellations", "masteryGuildTasks"].includes(k)) continue;
    order[k] = ids;
  }
  skills.push({
    id: ent,
    name: nav?.DisplayName ?? local(ent),
    ...(nav?.Icon ? { icon: nav.Icon } : {}),
    ...(COMBAT_SKILLS.has(ent) ? { isCombat: true } : {}),
    toolbeltSlots: ord.toolbeltSlots ?? [],
    categories,
    recipeIds,
    pets: ord.pets ?? [],
    masteryTaskIds: ord.masteryGuildTasks ?? [],
    order,
  });
}

// ---------- mastery ----------

const mastery = {
  categories: table("MasteryGuildCategory", (x) => x, false),
  ranks: table("MasteryGuildRank"),
  bonuses: table("MasteryGuildBonus"),
  // Tasks missing from every skill's EntityConfig list are dead data: kept, flagged `inactive`, skill from the id prefix.
  tasks: table("MasteryGuildTask", (t) => {
    if (t.skill) return t;
    const m = /^(?:\w+:)?([A-Za-z]+?)(?:Pet)?Task\d+$/.exec(t.id);
    const skill = m ? `${NS}:${m[1]}` : undefined;
    return { ...t, ...(skill && EC[skill] ? { skill } : {}), inactive: true };
  }),
};

// ---------- shop ----------

const shop = {
  categories: table("ShopCategory", (x) => x, false),
  subcategories: table("ShopSubcategory", (x) => x, false),
  purchases: table("ShopPurchase", (x) => x, false),
};

// ---------- modifier descriptions ----------

const modifierDescriptions = {
  global: (raw.GlobalModifierDescriptions ?? []).map((d: J) => ({ group: d.StatGroup, template: d.TemplateString, kind: d.Kind })),
  component: (raw.ComponentModifierDescriptions ?? []).map((d: J) => ({
    stat: { type: d.Key.Stat.StatsType, name: d.Key.Stat.Name },
    contextKeys: d.Key.LocalContextObjectCombination ?? [],
    ...(d.Key.FromContextType ? { fromContextType: d.Key.FromContextType } : {}),
    ...(d.Key.FromContextObjectCombination ? { fromContextKeys: d.Key.FromContextObjectCombination } : {}),
    template: d.TemplateString,
  })),
};

const data = {
  meta: {
    gameVersion: meta.gameVersion,
    gameSubversion: meta.gameSubversion,
    builtAt: meta.extractedAt, // deterministic: the committed file must not churn on rebuilds
    namespace: NS,
  },
  skills,
  items,
  recipes: R,
  mastery,
  shop,
  pets: table("Pet", (p) => {
    // Master pets are unlisted in EntityConfig; the skill is in the id ("WoodcuttingMasterPet").
    const m = !p.skill && /^(?:\w+:)?([A-Za-z]+)MasterPet$/.exec(p.id);
    return m && EC[pref(m[1]!)] ? { ...p, skill: pref(m[1]!) } : p;
  }),
  toolbelt: {
    slots: table("ToolbeltSlot", (x) => x, false),
    slotTypes: table("ToolbeltSlotType", (x) => x, false),
    categories: table("ToolbeltSlotCategory", (x) => x, false),
  },
  equipment: {
    slots: table("EquipmentSlot", (x) => x, false),
    types: table("EquipmentType", (x) => x, false),
    setBonuses: table("EquipmentSetBonus", (x) => x, false),
  },
  itemUpgrades: table("ItemUpgrade", (x) => x, false),
  bankTagCategories: table("BankTagCategory", (x) => x, false),
  currencies: table("Currency", (x) => x, false),
  combat: {
    enemies,
    areas: table("CombatArea", (x) => x, false),
    areaCategories: table("CombatAreaCategory", (x) => x, false),
    dungeons: table("Dungeon", (x) => x, false),
    slayerMasters: table("SlayerMaster", (x) => x, false).map((m: J) => ({
      id: m.id, name: m.name, areas: m.areas, unlockRequirements: m.unlockRequirements, baseTaskLength: m.baseTaskLength,
    })),
  },
  quests,
  modifierDescriptions,
};

mkdirSync(dirname(OUT), { recursive: true });
const json = JSON.stringify(data);
writeFileSync(OUT, json);
const sizes = Object.entries(data)
  .map(([k, v]) => `${k}=${(JSON.stringify(v).length / 1024).toFixed(0)}KB`)
  .join(" ");
console.log(`wrote ${OUT} ${(json.length / 1024 / 1024).toFixed(2)} MB`);
console.log(sizes);
