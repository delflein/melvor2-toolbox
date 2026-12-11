/**
 * Normalized game data shipped as public/data/game-data.json. Built ONLY by tools/build-data.ts
 * from the raw MelvorBase.json package.
 *
 * Conventions
 *  - All ids are full namespaced strings ("MelvorBase:IronBar"). Objects defined by the package have their bare
 *    ids prefixed with the namespace; references already are namespaced.
 *  - Field names are the game's names, camelCased. `DisplayName` -> `name` (+ `plural` for items/animals/events).
 *  - ABSENT means null / false / empty: absent booleans are false, absent arrays are empty, absent objects are
 *    null. That is why most array fields below are optional — read them with `?? []`.
 *  - `{Entity, Component}` references are strings "Entity/Component" (e.g. "MelvorBase:Smithing/Experience").
 *  - Game "Type + Data" objects (requirements, mastery goals, triggers, consumesOn) are flattened to
 *    `{ type, ...data }`.
 *  - Times are ms, chances 0..1, icons are raw `res://Assets/...` paths (UI maps them to public/icons).
 *  - `skill` on a table entry is set when the entry belongs to exactly one skill (derived from EntityConfig).
 *  - Long-tail tables use the loose {@link Entry} base (index signature) — only fields the engines rely on are typed.
 */

export type Id = string;

/** Base for every table row. */
export interface Entry {
  id: Id;
  name?: string;
  icon?: string;
  /** Owning skill entity id, when unambiguous. */
  skill?: Id;
  /** Game DisplayRequirements: the object is only listed in the game while these are met (absent = always). */
  displayRequirements?: Requirement[];
  [key: string]: unknown;
}

// ---------------------------------------------------------------- modifiers

/** Which stat a modifier changes. Component stats have `type`+`name`; global stats have only `group`. */
export type ModifierStat =
  | { type: string; name: string; group?: undefined } // e.g. { type: "MelvorBase:ArtisanAction", name: "PercentInterval" }
  | { group: string; type?: undefined; name?: undefined }; // e.g. { group: "GlobalPercentActionInterval" }

/**
 * One bonus, in the game's own shape. The game applies a modifier to a query when the modifier's context
 * (component + context keys) is a SUBSET of the query's context; matching values are summed (additive).
 *
 * Context keys seen (non-exhaustive, all kept): Category, Subcategory, Recipe, Item, Effect, Plot, Animal, Location,
 * Tool, TrapType, Course, Obstacle, Path, Technique, RecipeType, CombatStyle, AttackStance, CombatLevel, CombatStat,
 * DamageType, Element. A value of "Placeholder:Placeholder" marks a template slot filled in at runtime
 * (compost, watering, bait, journal bonuses, ...).
 *
 * Global values (stat.group) have an empty context unless the game attached one.
 * Combat effects ("CombatEffect" list in the raw bonus container) are converted too: stat {type:"CombatEffect",
 * name:"Effect"}, value = chance, and the raw effect in `combatEffect`.
 */
export interface ModifierValue {
  stat: ModifierStat;
  value: number;
  /** LocalContext component as "Entity/Component", e.g. "MelvorBase:Smithing/Action". Absent for globals. */
  component?: string;
  /** Every other LocalContext key (null ones dropped), value = namespaced id (or "Entity/Component" if a component). */
  context: Record<string, string>;
  /** Source context: the modifier only applies to values coming from this kind of action (e.g. XP gained from a recipe). */
  fromContext?: { type: string; component?: string; context: Record<string, string> };
  /** Game condition flattened like requirements: `{ type, ...data }` (in-area, using spell, slot equipped, ...). Engine interprets. */
  condition?: TypedData;
  /** Game scaling flattened the same way, e.g. `{ type: "MelvorBase:Level", experience: "MelvorBase:Strength/Experience" }`. */
  scaling?: TypedData;
  /** Only for stat.type === "CombatEffect": raw effect description. */
  combatEffect?: unknown;
}

/** `{ type, ...data }` with camelCased data keys; `{Entity,Component}` values are "Entity/Component" strings. */
export interface TypedData { type: string; [key: string]: unknown }

/** A list of modifier values; used everywhere bonuses appear. */
export type Bonuses = ModifierValue[];

// ---------------------------------------------------------------- shared shapes

/** `{ type, ...data }`. Common types: "MelvorBase:Level" {component, level}, "MelvorBase:ShopPurchase" {shopPurchase, amount}, "MelvorBase:MasteryGuildRank" {rank}, ... */
export interface Requirement {
  type: string;
  /** "Entity/Component", e.g. "MelvorBase:Smithing/Experience" for level requirements. */
  component?: string;
  level?: number;
  [key: string]: unknown;
}
export interface ItemQty { item: Id; quantity: number }
export interface CurrencyQty { currency: Id; quantity: number }
export interface Costs { items?: ItemQty[]; currencies?: CurrencyQty[] }
export interface ProductChance { item: Id; quantity: number; chance: number }
/** Weighted drop table row. */
export interface WeightedDrop { item: Id; minQuantity: number; maxQuantity: number; weight: number }
export interface Drops {
  fixedItems?: { item: Id; minQuantity: number; maxQuantity: number }[];
  itemTables?: { chance: number; table: WeightedDrop[] }[];
  fixedCurrencies?: { currency: Id; minQuantity: number; maxQuantity: number }[];
}

// ---------------------------------------------------------------- items

export interface EquipmentCapability {
  /** EquipmentType id, e.g. "MelvorBase:Weapon". */
  type: string;
  occupiesSlots?: Id[];
  requirements?: Requirement[];
  stats?: {
    /** EquipmentStat id -> value (e.g. "MelvorBase:AttackInterval": 4000). */
    stats?: Record<string, number>;
    /** DamageType id -> value. */
    powerRatings?: Record<string, number>;
    protectionRatings?: Record<string, number>;
  };
  bonuses?: Bonuses;
  canEquipQuantity?: boolean;
  ammoType?: Id;
  attacks?: unknown[];
  consumesOn?: unknown[];
}
export interface ToolbeltCapability {
  /** ToolbeltSlotType id (NOT a slot id), e.g. "MelvorBase:SmithingGloves" or "MelvorBase:SmithingUtility" (fits Utility1/2). Slots list their `fitsType`. */
  fitsInSlot: Id;
  requirements?: Requirement[];
  bonuses?: Bonuses;
  canEquipQuantity?: boolean;
  /** When the item is consumed (potions, utility items): list of `{type, ...}` triggers. */
  consumesOn?: unknown[];
}
export interface OpenableCapability {
  alwaysDrops?: ItemQty[];
  dropTable?: WeightedDrop[];
  [key: string]: unknown;
}
export interface ItemCapabilities {
  equipment?: EquipmentCapability;
  weapon?: { type: string; damageType?: string; elements?: string[]; requiredAmmoType?: string; [k: string]: unknown };
  toolbelt?: ToolbeltCapability;
  openable?: OpenableCapability;
  /** `bonuses.component` is the food component ("MelvorBase:Thieving/Food") the modifiers apply to while the food is selected and in stock. */
  food?: { baseHealing: number; bonuses?: { component: string; modifiers: Bonuses } };
  /** Farming compost: `compostModifierTemplate` has placeholder-context modifiers. */
  compost?: { compostModifierTemplate?: Bonuses };
  fishingBait?: { bonuses?: Bonuses };
  bury?: { currencyGain?: CurrencyQty };
  huntingTrap?: { trapType: Id; trapBonuses?: Bonuses; failBonuses?: Bonuses };
}
export interface Item extends Entry {
  name: string;
  /** Only present when different from `name`. */
  plural?: string;
  description?: string;
  sellsFor: { currency: Id; quantity: number };
  capabilities?: ItemCapabilities;
  /** In-game bank tab tags; isProduct / isIngredient say how the tagging skill uses the item. */
  bankTags?: { tag: Id; isProduct?: boolean; isIngredient?: boolean }[];
}

// ---------------------------------------------------------------- recipes

export interface RecipeBase extends Entry {
  name: string;
  category?: Id;
  subcategory?: Id;
  baseExperience?: number;
  requirements?: Requirement[];
  goalCategories?: Id[];
}
/** Smithing, Crafting, Fletching, Runecrafting, Beastcrafting (+ any ArtisanAction skill). Time per step = baseInterval. */
export interface ArtisanRecipe extends RecipeBase {
  baseInterval: number;
  steps: number;
  ingredients?: Costs;
  products: ProductChance[];
}
export interface CookingRecipe extends RecipeBase {
  baseInterval: number;
  steps?: number;
  difficulty?: number;
  ingredients?: Costs;
  products: ProductChance[];
}
export interface WoodcuttingRecipe extends RecipeBase {
  baseInterval: number;
  level?: number;
  baseMaxHealth: number;
  product: ItemQty;
  randomProductsPerHit?: ProductChance[];
  randomProductsPerCut?: ProductChance[];
}
export interface MiningRecipe extends RecipeBase {
  baseInterval: number;
  /** Chance a hit yields the product. */
  baseProductChance: number;
  product: ItemQty;
  randomProductsPerHit?: ProductChance[];
  barItem?: Id;
  stoneItem?: Id;
  essenceItem?: Id;
}
export interface FishingRecipe extends RecipeBase {
  location: Id;
  baseMinInterval: number;
  baseMaxInterval: number;
  fishChance: number;
  junkItem: Id;
  randomProducts: { item: Id; minQuantity: number; maxQuantity: number; weight: number }[];
  specialProducts?: ProductChance[];
}
export interface FiremakingRecipe extends RecipeBase {
  baseInterval: number;
  ingredients?: Costs;
  products?: ProductChance[];
  currencyReward?: unknown;
}
export interface Bonfire extends Entry {
  name: string;
  /** Number of logs' worth of burn time (see game). */
  maxDuration: number;
  bonuses?: Bonuses;
  costs?: Costs;
  requirements?: Requirement[];
  previousBonfire?: Id;
}
export interface HerbloreRecipe extends RecipeBase {
  potionGroup: Id;
  potency: Id;
  potionClass: Id;
  basePreparingInterval: number;
  baseHeatingInterval: number;
  baseStirringInterval: number;
  baseBottlingInterval: number;
  steps?: number;
  ingredients?: Costs;
  products: ProductChance[];
}
export interface ThievingRecipe extends RecipeBase {
  recipeType: Id;
  baseInterval: number;
  stages: number;
  damage: number;
  perception: number;
  baseCurrencyLootChance: number;
  currencyReward?: { currency: Id; minQuantity: number; maxQuantity: number };
  baseCommonLootChance: number;
  commonDropTable?: WeightedDrop[];
  baseRareLootChance: number;
  rareDropTable?: WeightedDrop[];
  completionDropTable?: WeightedDrop[];
  heistBonuses?: unknown[];
  accessRequirements?: Requirement[];
}
export interface HuntingAnimal extends RecipeBase {
  location: Id;
  tool?: Id;
  trapType: Id;
  preferredBait?: Id;
  baitModifierTemplate?: Bonuses;
  baseMinTrackingSteps: number;
  baseMaxTrackingSteps: number;
  baseMinTrackInterval: number;
  baseMaxTrackInterval: number;
  baseMinTrapInterval: number;
  baseMaxTrapInterval: number;
  baseTrackSuccessChance: number;
  baseTrapSuccessChance: number;
  products: ProductChance[];
  surveyingProducts?: ProductChance[];
  rareSpecies?: { species: Id; weight: number }[];
  baseRareSpeciesChance: number;
  enableTrapless?: boolean;
  traplessBonuses?: Bonuses;
  traplessRequirements?: Requirement[];
}
export interface AgilityCourse extends RecipeBase {
  location: Id;
  paths: Id[];
  givesTechniqueXP?: boolean;
  entryCost?: Costs;
  completionRewards?: unknown;
  timedCompletionRewards?: unknown;
}
export interface AgilityPath extends Entry {
  name: string;
  obstacles: Id[];
  baseExperience: number;
  baseTechniqueExperience: number;
  randomObstacleProducts?: ProductChance[];
}
export interface AgilityObstacle extends Entry {
  name: string;
  baseInterval: number;
  technique?: Id;
  difficulty: number;
  damage: number;
  isTrap?: boolean;
}
export interface AstrologyConstellation extends RecipeBase {
  baseInterval: number;
  baseKnowledge: number;
  secondaryRequirements?: Requirement[];
  minorNodeUnlockKnowledge: number[];
  minorNodes: Id[];
  minorNodesPerMajorNode: number;
  majorNodes: Id[];
  starNodes: Id[];
}
export interface AstrologyNode extends Entry {
  name: string;
  nodeType: Id;
  bonuses?: Bonuses;
  unlockRequirements?: Requirement[];
}
export interface FarmingRecipe extends RecipeBase {
  baseInterval: number;
  product: ItemQty;
  ingredients?: Costs;
  regrows?: number;
  regrowInterval?: number;
  grownInterval?: number;
  diseaseValueAdjuster?: number;
  pestValueAdjuster?: number;
  bonusesWhenGrown?: Bonuses;
  automationRequirements?: Requirement[];
  automationCosts?: Costs;
  freeAutoWateringRequirements?: Requirement[];
}
export interface RanchingAnimal extends RecipeBase {
  plural?: string;
  purchaseCosts?: Costs;
  baseVariantInterval: number;
  lifespanInterval: number;
  productInterval: number;
  baseVariant: Id;
  variants: { variant: Id; weight: number }[];
  products: ItemQty[];
  eats?: ItemQty[];
  treats?: { item: Id; quantity: number; satisfaction: number }[];
  requiresPets?: boolean;
  packSatisfactionBonuses?: { animalCount: number; satisfaction: number }[];
}
export interface GrainMillRecipe extends RecipeBase {
  product: ItemQty;
  ingredients?: Costs;
}

export interface Recipes {
  artisan: ArtisanRecipe[];
  cooking: CookingRecipe[];
  woodcutting: WoodcuttingRecipe[];
  woodcuttingCategories: Entry[];
  mining: MiningRecipe[];
  miningCategories: Entry[];
  fishingLocations: Entry[];
  fishing: FishingRecipe[];
  firemaking: FiremakingRecipe[];
  bonfires: Bonfire[];
  firemakingEvents: Entry[];
  herblore: HerbloreRecipe[];
  potionGroups: Entry[];
  potionPotencies: Entry[];
  potionClasses: Entry[];
  thievingLocations: Entry[];
  thieving: ThievingRecipe[];
  thievingTypes: Entry[];
  thievingDistractions: Entry[];
  thievingHeistBonuses: Entry[];
  hunting: {
    animals: HuntingAnimal[]; locations: Entry[]; tools: Entry[]; trapTypes: Entry[];
    journalBonuses: Entry[]; species: Entry[];
  };
  agility: {
    courses: AgilityCourse[]; locations: Entry[]; obstacles: AgilityObstacle[]; techniques: Entry[]; paths: AgilityPath[];
  };
  astrology: {
    constellations: AstrologyConstellation[]; nodes: AstrologyNode[]; starNodes: Entry[]; nodeTypes: Entry[];
    eventTypes: Entry[]; bonusEvents: Entry[]; itemEvents: Entry[]; observationEvents: Entry[]; tableEvents: Entry[];
  };
  farming: { plots: Entry[]; recipes: FarmingRecipe[]; categories: Entry[] };
  ranching: {
    animals: RanchingAnimal[]; variants: Entry[]; lands: Entry[]; categories: Entry[]; enclosures: Entry[];
    enclosureUpgrades: Entry[];
  };
  grainMill: { mills: Entry[]; recipes: GrainMillRecipe[]; categories: Entry[] };
  /** Recipe categories (Smithing "StoneGear", Cooking "BasicRecipes", ...). Shared by artisan/cooking/firemaking/herblore/... */
  categories: Entry[];
  subcategories: Entry[];
  goalCategories: Entry[];
  /** Alternative reward modes (Sacrificial Anvil, Astral Offerings). */
  rewardModes: Entry[];
  overgrowthEffects: Entry[];
}

// ---------------------------------------------------------------- skills

export interface SkillCategory {
  id: Id;
  /** Subcategories used by this category's recipes, in display order. */
  subcategories?: Id[];
}
export interface Skill {
  id: Id;
  name: string;
  icon?: string;
  /** Combat / combat-support skills (Attack..Prayer, Slayer, Combat itself). Everything else is non-combat. */
  isCombat?: boolean;
  /** ToolbeltSlot ids in display order. */
  toolbeltSlots: Id[];
  /** Recipe categories (or locations for fishing/thieving/hunting) in display order. */
  categories: SkillCategory[];
  /**
   * Recipe-like ids in display order: artisan/cooking/... recipes, hunting animals, agility courses,
   * astrology constellations, ranching animals.
   */
  recipeIds: Id[];
  pets: Id[];
  /** Mastery guild task ids in display order. */
  masteryTaskIds: Id[];
  /**
   * Other ordered id lists from the skill's EntityConfig, keyed by camelCased name:
   * masteryGuildCategories (tier order Novice..Expert), masteryGuildRanks, masteryGuildBonuses, locations, bonfires,
   * potionGroups, plots, enclosures, techniques, obstacles, ...
   */
  order: Record<string, Id[]>;
}

// ---------------------------------------------------------------- mastery guild

export interface MasteryCategory extends Entry {
  /** Points awarded by a task of this tier. Tier order = skill.order.masteryGuildCategories. */
  basePoints: number;
}
export interface MasteryGoal {
  /** e.g. "MelvorBase:SmithingCraft", "MelvorBase:WoodcuttingCutTree", "MelvorBase:CombatKillEnemy", ... */
  type: string;
  component?: string;
  maxProgress?: number;
  /** Targets, depending on type: recipe, category, subcategory, item, location, animal, enemy, targetType, potency, ... */
  recipe?: Id;
  category?: Id;
  subcategory?: Id;
  item?: Id;
  conditions?: Requirement[];
  [key: string]: unknown;
}
export interface MasteryTask extends Entry {
  skill: Id;
  /** Tier (MasteryCategory id). */
  category: Id;
  goal?: MasteryGoal;
  conditionGoal?: MasteryGoal;
  /** For "unlock X" style tasks. */
  triggerGoal?: MasteryGoal;
  /** The previous task in the chain (lower tier). */
  linkedTask?: Id;
  customDescription?: string;
  /** True when the task is in no skill's EntityConfig list (dead data; use skill.masteryTaskIds as the active set). */
  inactive?: boolean;
}
export interface MasteryRank extends Entry {
  skill: Id;
  /** Fraction (0..1) of the skill's total guild points needed. Rank order = skill.order.masteryGuildRanks. */
  pointPercentRequired: number;
}
export interface MasteryBonus extends Entry {
  skill: Id;
  requirements?: Requirement[]; // usually a MasteryGuildRank requirement
  rewards?: { items?: ItemQty[]; currencies?: CurrencyQty[]; bonuses?: Bonuses };
  customDescription?: string;
}
export interface MasteryGuild {
  categories: MasteryCategory[];
  ranks: MasteryRank[];
  bonuses: MasteryBonus[];
  tasks: MasteryTask[];
}

// ---------------------------------------------------------------- shop, pets, etc.

export interface ShopPurchase extends Entry {
  name: string;
  description?: string;
  subcategory: Id;
  costs?: Costs;
  provides?: { items?: ItemQty[]; currencies?: CurrencyQty[]; bonuses?: Bonuses };
  /** 0 / absent = unlimited-or-not-applicable; see game. */
  defaultBuyLimit?: number;
  allowBulkPurchase?: boolean;
  requirements?: Requirement[];
}
export interface Shop {
  categories: Entry[];
  subcategories: Entry[];
  purchases: ShopPurchase[];
}
export interface Pet extends Entry {
  name: string;
  description?: string;
  /** How the pet drops, e.g. {type:"MelvorBase:ChancePerExperience", component, scaleFactor}. */
  trigger?: { type: string; [k: string]: unknown };
  /** Alternative unlock: complete a goal (e.g. mastery guild pet task). */
  goal?: { type: string; [k: string]: unknown };
  bonuses?: Bonuses;
}
export interface ItemUpgrade extends Entry {
  upgradedItem: Id;
  costs?: Costs;
  quantityPerUpgrade: number;
  rootItems: Id[];
  requirements?: Requirement[];
}
export interface ToolbeltSlot extends Entry {
  /** ToolbeltSlotType id. */
  fitsType: Id;
  unlockRequirements?: Requirement[];
}
export interface EquipmentSlot extends Entry {
  fitsType: Id;
  unlockRequirements?: Requirement[];
}

// ---------------------------------------------------------------- combat (lean)

export interface Enemy {
  id: Id;
  name: string;
  /** Derived with the classic Melvor formula (floor(0.25*(Def+HP) + max(melee, ranged, magic))). Approximation. */
  combatLevel: number;
  hitpoints: number;
  /** Combat skill id -> level. */
  levels: Record<Id, number>;
  attackInterval?: number;
  drops?: Drops;
  requirements?: Requirement[];
  displayRequirements?: Requirement[];
}
export interface CombatArea extends Entry {
  category?: Id;
  difficulty?: Id;
  unlockRequirements?: Requirement[];
  /** Areas: enemy ids. Dungeons: see {@link Dungeon}. */
  enemies?: Id[];
}
export interface Dungeon extends Entry {
  category?: Id;
  unlockRequirements?: Requirement[];
  /** Fight order: groups of enemies (weighted pick) with a repeat count. */
  enemies?: { enemies: { enemy: Id; weight: number }[]; count: number }[];
  /** Completion rewards. */
  rewards?: Drops;
}
export interface SlayerMaster { id: Id; name: string; areas?: Id[]; unlockRequirements?: Requirement[]; baseTaskLength?: number }
export interface Combat {
  enemies: Enemy[];
  areas: CombatArea[];
  areaCategories: Entry[];
  dungeons: Dungeon[];
  slayerMasters: SlayerMaster[];
}

export interface Quest {
  id: Id;
  name: string;
  category?: Id;
  rewards?: { items?: ItemQty[]; currencies?: CurrencyQty[]; [k: string]: unknown };
  requirements?: Requirement[];
}

// ---------------------------------------------------------------- modifier descriptions

export interface GlobalModifierDescription {
  group: string;
  /** Game template string, e.g. "{Value:+0.##%;-#.##%} global action interval". */
  template: string;
  /** "Positive" | "Negative" (is a positive value good or bad). */
  kind: string;
}
export interface ComponentModifierDescription {
  stat: { type: string; name: string };
  /** LocalContext keys that must be present for this description (e.g. ["Component","Recipe"]). */
  contextKeys: string[];
  fromContextType?: string;
  fromContextKeys?: string[];
  template: string;
}

// ---------------------------------------------------------------- root

export interface GameMeta {
  gameVersion: string;
  gameSubversion: string;
  /** ISO timestamp of the build. */
  builtAt: string;
  namespace: string;
}

export interface GameData {
  meta: GameMeta;
  skills: Skill[];
  items: Item[];
  recipes: Recipes;
  mastery: MasteryGuild;
  shop: Shop;
  pets: Pet[];
  toolbelt: { slots: ToolbeltSlot[]; slotTypes: Entry[]; categories: Entry[] };
  equipment: { slots: EquipmentSlot[]; types: Entry[]; setBonuses: Entry[] };
  itemUpgrades: ItemUpgrade[];
  bankTagCategories: Entry[];
  currencies: Entry[];
  combat: Combat;
  quests: Quest[];
  modifierDescriptions: { global: GlobalModifierDescription[]; component: ComponentModifierDescription[] };
}
