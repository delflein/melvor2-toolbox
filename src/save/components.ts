/**
 * Typed readers for individual save components. Each mirrors the game's WriteTo for that
 * component (layouts: docs/internal/RESEARCH.md (local maintainer notes), "Component formats"). Every component lives in its own
 * length-checked region, so a reader that falls out of date fails alone instead of corrupting
 * the rest of the save.
 *
 * Every reader takes `strict` as its last parameter. In strict mode the reader (and every nested
 * region) must consume its bytes exactly, otherwise a SaveFormatError is thrown. Tests run all
 * readers strict on real saves, so layout drift shows up as a failing test, not as silent garbage.
 *
 * Only the save version 33 (Alpha0_11_8) layout is implemented.
 */
import { BinaryReader, SaveFormatError } from './binary.ts';

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Runs `f` over a component's bytes; in strict mode asserts the reader consumed everything. */
function component<T>(b: Uint8Array, strict: boolean, name: string, f: (r: BinaryReader) => T): T {
  const r = new BinaryReader(b);
  const v = f(r);
  if (strict && !r.atEnd) throw new SaveFormatError(`${name}: ${r.remaining} unread byte(s) at ${r.pos}/${r.end}`);
  return v;
}

/** Reads one nested region with `f`; in strict mode asserts the region was consumed exactly. */
function inRegion<T>(r: BinaryReader, strict: boolean, name: string, f: (s: BinaryReader) => T): T {
  const s = r.region();
  const v = f(s);
  if (strict && !s.atEnd) throw new SaveFormatError(`${name} region: ${s.remaining} unread byte(s)`);
  return v;
}

/** `int count; per entry: string id, region { f }` -> id -> value (the game's "dictionary of regions"). */
function keyedRegions<T>(r: BinaryReader, strict: boolean, name: string, f: (s: BinaryReader, id: string) => T): Record<string, T> {
  const out: Record<string, T> = {};
  r.list((x) => {
    const id = x.string();
    out[id] = inRegion(x, strict, `${name}[${id}]`, (s) => f(s, id));
  });
  return out;
}

const optString = (r: BinaryReader): string | null => r.optional((x) => x.string());
const stringList = (r: BinaryReader): string[] => r.list((x) => x.string());

export interface TickTimerState {
  autoRestart: boolean;
  /** TickTimerState enum (0 = stopped, 1 = running, ... see game). */
  state: number;
  waitTicks: number;
  ticksLeft: number;
}

/** TickTimer.WriteTo: bool autoRestart, int state, int waitTicks, int ticksLeft. */
function readTimer(r: BinaryReader): TickTimerState {
  return { autoRestart: r.bool(), state: r.i32(), waitTicks: r.i32(), ticksLeft: r.i32() };
}

export interface QueuedTimerState {
  autoRestart: boolean;
  state: number;
  waitTicks: number;
  /** Absolute tick (of the owning TimerQueue) at which the timer fires. */
  scheduledTick: number;
  pausedTicksLeft: number;
}

/** QueuedTimer.WriteTo: bool, int state, int waitTicks, long scheduledTick, int pausedTicksLeft. */
function readQueuedTimer(r: BinaryReader): QueuedTimerState {
  return { autoRestart: r.bool(), state: r.i32(), waitTicks: r.i32(), scheduledTick: r.i64(), pausedTicksLeft: r.i32() };
}

// ---------------------------------------------------------------------------------------------
// Experience, wallet, bank, shop
// ---------------------------------------------------------------------------------------------

/** ExperienceComponent -> BaseExperience: a single double. */
export function readExperience(b: Uint8Array, strict = false): number {
  return component(b, strict, 'Experience', (r) => r.f64());
}

/** CurrencyWalletComponent: list of (long quantity, currency id). */
export function readWallet(b: Uint8Array, strict = false): Record<string, number> {
  return component(b, strict, 'Wallet', (r) => {
    const out: Record<string, number> = {};
    r.list((x) => {
      const qty = x.i64();
      out[x.string()] = qty;
    });
    return out;
  });
}

export interface ItemStack {
  item: string;
  quantity: number;
  isPlaceholder: boolean;
  isLocked: boolean;
}

export interface BankTab {
  label: string;
  stacks: ItemStack[];
}

/** StackableInventory.WriteTo. */
function readStackableInventory(r: BinaryReader): ItemStack[] {
  r.i32(); // MaxStacks
  r.i32(); // MinStackQuantity
  r.i32(); // MaxStackQuantity
  r.bool(); // AllowStackCombining
  r.bool(); // AllowSameItemStacks
  return r.list((x) => {
    const quantity = x.i32();
    const isPlaceholder = x.bool();
    const isLocked = x.bool();
    return { quantity, isPlaceholder, isLocked, item: x.string() };
  });
}

/**
 * BankInventoryComponent ("Inventory" on MelvorBase:Bank). Only the tabs are decoded; the trailing
 * data (locked items, default tabs, sort order, placeholders, flags) is intentionally ignored, so this
 * reader has no strict check on the tail.
 */
export function readBank(b: Uint8Array): BankTab[] {
  const r = new BinaryReader(b);
  r.i32(); // DefaultNewItemTab
  return r.list((x) => {
    const stacks = readStackableInventory(x);
    const label = x.string();
    x.list((t) => [t.bool(), t.bool(), t.string()]); // associated bank tags
    x.optional((t) => t.string()); // icon item
    return { label, stacks };
  });
}

/** Any component that is just a StackableInventory (e.g. Farming "GrainMillInventory"). */
export function readStackableInventoryComponent(b: Uint8Array, strict = false): ItemStack[] {
  return component(b, strict, 'StackableInventory', readStackableInventory);
}

/** ShopComponent: purchase id -> times bought. */
export function readShop(b: Uint8Array, strict = false): Record<string, number> {
  return component(b, strict, 'Shop', (r) => {
    r.bool(); // ShowPurchased
    r.bool(); // ShowLocked
    r.bool(); // HoldToBuy
    r.i32(); // CustomQuantity
    r.i32(); // PurchaseMode
    const out: Record<string, number> = {};
    r.list((x) => {
      const count = x.i32();
      out[x.string()] = count;
    });
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
// Toolbelt, equipment, loadouts
// ---------------------------------------------------------------------------------------------

export interface ToolbeltSlotState {
  quantity: number;
  item: string | null;
}

export interface ToolbeltState {
  /** Slot id -> slot state (includes empty slots with item = null). */
  slots: Record<string, ToolbeltSlotState>;
  /** Loadout id -> slot id -> slot state. */
  loadouts: Record<string, Record<string, ToolbeltSlotState>>;
}

function readToolbeltSlot(s: BinaryReader): ToolbeltSlotState {
  return { quantity: s.i32(), item: s.optional((x) => x.string()) };
}

/** ToolbeltComponent: active slots (id -> region{int qty, opt item}), then loadouts (id -> region{slots}). */
export function readToolbeltState(b: Uint8Array, strict = false): ToolbeltState {
  return component(b, strict, 'Toolbelt', (r) => {
    const slots = keyedRegions(r, strict, 'Toolbelt slot', readToolbeltSlot);
    const loadouts = keyedRegions(r, strict, 'Toolbelt loadout', (s) => keyedRegions(s, strict, 'Toolbelt loadout slot', readToolbeltSlot));
    return { slots, loadouts };
  });
}

/** Active toolbelt slots only (slot id -> state). */
export function readToolbelt(b: Uint8Array, strict = false): Record<string, ToolbeltSlotState> {
  return readToolbeltState(b, strict).slots;
}

export interface EquipmentSlotState {
  quantity: number;
  isOccupied: boolean;
  item: string | null;
}

export interface EquipmentState {
  /** Equipment slot id -> state (includes empty slots). */
  slots: Record<string, EquipmentSlotState>;
  /** Loadout id -> slot id -> state. */
  loadouts: Record<string, Record<string, EquipmentSlotState>>;
}

function readEquipmentSlot(s: BinaryReader): EquipmentSlotState {
  return { quantity: s.i32(), isOccupied: s.bool(), item: s.optional((x) => x.string()) };
}

/** EquipmentComponent ("Equipment" on Combat): slots (id -> region{int qty, bool occupied, opt item}), then loadouts. */
export function readEquipment(b: Uint8Array, strict = false): EquipmentState {
  return component(b, strict, 'Equipment', (r) => {
    const slots = keyedRegions(r, strict, 'Equipment slot', readEquipmentSlot);
    const loadouts = keyedRegions(r, strict, 'Equipment loadout', (s) => keyedRegions(s, strict, 'Equipment loadout slot', readEquipmentSlot));
    return { slots, loadouts };
  });
}

export interface LoadoutsState {
  currentLoadout: string;
  /** Loadout slot id -> {name, unlocked}. */
  loadouts: Record<string, { name: string; isUnlocked: boolean }>;
  displayOrder: string[];
}

/** LoadoutComponent ("Loadouts" on Combat). */
export function readLoadouts(b: Uint8Array, strict = false): LoadoutsState {
  return component(b, strict, 'Loadouts', (r) => {
    const currentLoadout = r.string();
    const loadouts = keyedRegions(r, strict, 'Loadout', (s) => ({ name: s.string(), isUnlocked: s.bool() }));
    return { currentLoadout, loadouts, displayOrder: stringList(r) };
  });
}

// ---------------------------------------------------------------------------------------------
// Goals: pets, mastery guild
// ---------------------------------------------------------------------------------------------

export interface GoalProgress {
  goalId: string;
  progress: number;
  isComplete: boolean;
  isActive: boolean;
}

/**
 * ActiveGoal.WriteTo: double progress, bool complete, bool active. WriteTo is not virtual and no goal
 * subclass appends data, so every goal region is exactly 10 bytes.
 */
function readGoal(r: BinaryReader, strict: boolean): GoalProgress {
  const goalId = r.string();
  return inRegion(r, strict, 'Goal', (g) => ({ goalId, progress: g.f64(), isComplete: g.bool(), isActive: g.bool() }));
}

export interface PetState {
  unlocked: boolean;
  goal: GoalProgress | null;
}

/** PetsComponent: pet id -> unlocked + progress toward unlocking. */
export function readPets(b: Uint8Array, strict = false): Record<string, PetState> {
  return component(b, strict, 'Pets', (r) =>
    keyedRegions(r, strict, 'Pet', (s) => ({ unlocked: s.bool(), goal: s.optional((x) => readGoal(x, strict)) })),
  );
}

export interface MasteryTaskState {
  goal: GoalProgress | null;
  triggerGoalMet: boolean;
}

export interface MasteryGuildState {
  selectedCategory: string | null;
  tasks: Record<string, MasteryTaskState>;
}

/** MasteryGuildComponent: task id -> goal progress. */
export function readMasteryGuild(b: Uint8Array, strict = false): MasteryGuildState {
  return component(b, strict, 'MasteryGuild', (r) => {
    const selectedCategory = optString(r);
    const tasks = keyedRegions(r, strict, 'MasteryTask', (s) => ({
      goal: s.optional((x) => readGoal(x, strict)),
      triggerGoalMet: s.bool(),
    }));
    return { selectedCategory, tasks };
  });
}

// ---------------------------------------------------------------------------------------------
// Crafting-style actions (Smithing, Crafting, Runecrafting, Fletching, Beastcrafting, Cooking, Firemaking, Herblore)
// ---------------------------------------------------------------------------------------------

export interface CraftingActionState {
  isStarted: boolean;
  timer: TickTimerState;
  selectedRecipe: string | null;
  creatingRecipe: string | null;
}

export interface CategorizedActionState extends CraftingActionState {
  selectedCategory: string | null;
}

export interface ArtisanActionState extends CategorizedActionState {
  /** Recipe id -> steps remaining in the current craft ("health"). */
  recipeHealth: Record<string, number>;
  /** Recipe id -> active alternative reward mode (e.g. Sacrificial Anvil), only when set. */
  rewardModes: Record<string, string>;
}

/** ActionComponent (bool IsStarted) + CraftingActionComponent (timer, opt selected recipe, opt creating recipe). */
function readCraftingPrefix(r: BinaryReader): CraftingActionState {
  const isStarted = r.bool();
  const timer = readTimer(r);
  const selectedRecipe = optString(r);
  const creatingRecipe = optString(r);
  return { isStarted, timer, selectedRecipe, creatingRecipe };
}

/** CategorizedCraftingActionComponent: opt selected category, then per-category regions (subcategory visibility). */
function readCategorizedPrefix(r: BinaryReader, strict: boolean): CategorizedActionState {
  const base = readCraftingPrefix(r);
  const selectedCategory = optString(r);
  keyedRegions(r, strict, 'ActiveCategory', (s) => s.list((x) => [x.bool(), x.string()])); // subcategory visibility (bool, id)
  return { ...base, selectedCategory };
}

/**
 * ArtisanActionComponent ("Action" on Smithing, Crafting, Fletching, Runecrafting, Beastcrafting):
 * crafting prefix, category data, then per-recipe region { int health (= steps remaining), opt reward mode }.
 */
export function readArtisanAction(b: Uint8Array, strict = false): ArtisanActionState {
  return component(b, strict, 'ArtisanAction', (r) => {
    const base = readCategorizedPrefix(r, strict);
    const rewardModes: Record<string, string> = {};
    const recipeHealth = keyedRegions(r, strict, 'ArtisanRecipe', (s, id) => {
      const health = s.i32();
      const mode = optString(s);
      if (mode) rewardModes[id] = mode;
      return health;
    });
    return { ...base, recipeHealth, rewardModes };
  });
}

/** "Action" on Cooking and Firemaking: categorized crafting action with nothing appended. */
export function readCategorizedAction(b: Uint8Array, strict = false): CategorizedActionState {
  return component(b, strict, 'CategorizedAction', (r) => readCategorizedPrefix(r, strict));
}

export interface HerbloreActionState extends CategorizedActionState {
  selectedPotionGroup: string | null;
  /** Recipe id -> brewing progress. */
  recipes: Record<string, { state: number; bottlesRemaining: number }>;
}

/** HerbloreActionComponent: categorized prefix, opt potion group, recipes -> region { int state, int bottlesRemaining }. */
export function readHerbloreAction(b: Uint8Array, strict = false): HerbloreActionState {
  return component(b, strict, 'HerbloreAction', (r) => {
    const base = readCategorizedPrefix(r, strict);
    const selectedPotionGroup = optString(r);
    const recipes = keyedRegions(r, strict, 'HerbloreRecipe', (s) => ({ state: s.i32(), bottlesRemaining: s.i32() }));
    return { ...base, selectedPotionGroup, recipes };
  });
}

// ---------------------------------------------------------------------------------------------
// Gathering actions
// ---------------------------------------------------------------------------------------------

export interface WoodcuttingActionState {
  isStarted: boolean;
  timer: TickTimerState;
  /** Tree (recipe) currently being cut. */
  cuttingTree: string | null;
  /** Tree id -> current health, hidden flag, active overgrowth effects (effect id -> stacks left). */
  trees: Record<string, { health: number; isHidden: boolean; effects: Record<string, number> }>;
  showHiddenTrees: boolean;
}

/** WoodcuttingActionComponent: bool started, timer, opt tree, trees -> region{int hp, effects, bool hidden}, bool showHidden. */
export function readWoodcuttingAction(b: Uint8Array, strict = false): WoodcuttingActionState {
  return component(b, strict, 'WoodcuttingAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const cuttingTree = optString(r);
    const trees = keyedRegions(r, strict, 'WoodcuttingTree', (s) => {
      const health = s.i32();
      const effects = keyedRegions(s, strict, 'OvergrowthEffect', (e) => e.i32());
      return { health, effects, isHidden: s.bool() };
    });
    return { isStarted, timer, cuttingTree, trees, showHiddenTrees: r.bool() };
  });
}

export interface MiningActionState {
  isStarted: boolean;
  timer: TickTimerState;
  currentRock: string | null;
  /** Rock id -> progress (accumulated damage, double) and hidden flag. */
  rocks: Record<string, { progress: number; isHidden: boolean }>;
  showHiddenRocks: boolean;
}

/** MiningActionComponent: bool started, timer, opt rock, rocks -> region{double progress, bool hidden}, bool showHidden. */
export function readMiningAction(b: Uint8Array, strict = false): MiningActionState {
  return component(b, strict, 'MiningAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const currentRock = optString(r);
    const rocks = keyedRegions(r, strict, 'MiningRock', (s) => ({ progress: s.f64(), isHidden: s.bool() }));
    return { isStarted, timer, currentRock, rocks, showHiddenRocks: r.bool() };
  });
}

export interface FishingActionState {
  isStarted: boolean;
  timer: TickTimerState;
  currentLocation: string | null;
  /** Fish (recipe) currently being fished. */
  currentRecipe: string | null;
  /** Location id -> recipe selected there. */
  locations: Record<string, { selectedRecipe: string | null }>;
  /** Recipe id -> priority product (item id) or null. */
  recipes: Record<string, { priorityProduct: string | null }>;
}

/** FishingActionComponent: bool started, timer, opt location, opt recipe, locations -> region{opt recipe}, recipes -> region{opt product}. */
export function readFishingAction(b: Uint8Array, strict = false): FishingActionState {
  return component(b, strict, 'FishingAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const currentLocation = optString(r);
    const currentRecipe = optString(r);
    const locations = keyedRegions(r, strict, 'FishingLocation', (s) => ({ selectedRecipe: optString(s) }));
    const recipes = keyedRegions(r, strict, 'FishingRecipe', (s) => ({ priorityProduct: optString(s) }));
    return { isStarted, timer, currentLocation, currentRecipe, locations, recipes };
  });
}

/** FishingBaitComponent ("BaitComponent" on Fishing): opt selected bait item. */
export function readFishingBait(b: Uint8Array, strict = false): { selectedBait: string | null } {
  return component(b, strict, 'FishingBait', (r) => ({ selectedBait: optString(r) }));
}

export interface HuntingAnimalState {
  tracks: number;
  currentStep: number;
  requiredSteps: number;
  selectedTrap: string | null;
  speciesSet: boolean;
  currentSpecies: string | null;
  /** HuntState: 0 idle, 1 surveying, 2 tracking, 3 trapping. */
  state: number;
  useBait: boolean;
  surveyFails: number;
  baitConsumed: boolean;
  trapFailCount: number;
  traplessEnabled: boolean;
}

export interface HuntingActionState {
  isStarted: boolean;
  timer: TickTimerState;
  animals: Record<string, HuntingAnimalState>;
  allowSurveyingProducts: boolean;
  selectedAnimal: string | null;
  currentAnimal: string | null;
  selectedLocation: string | null;
  autoSwapToNextTrap: boolean;
}

/** HuntingActionComponent. */
export function readHuntingAction(b: Uint8Array, strict = false): HuntingActionState {
  return component(b, strict, 'HuntingAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const animals = keyedRegions(r, strict, 'HuntingAnimal', (s) => ({
      tracks: s.i32(),
      currentStep: s.i32(),
      requiredSteps: s.i32(),
      selectedTrap: optString(s),
      speciesSet: s.bool(),
      currentSpecies: optString(s),
      state: s.i32(),
      useBait: s.bool(),
      surveyFails: s.i32(),
      baitConsumed: s.bool(),
      trapFailCount: s.i32(),
      traplessEnabled: s.bool(),
    }));
    return {
      isStarted,
      timer,
      animals,
      allowSurveyingProducts: r.bool(),
      selectedAnimal: optString(r),
      currentAnimal: optString(r),
      selectedLocation: optString(r),
      autoSwapToNextTrap: r.bool(),
    };
  });
}

export interface HuntingJournalState {
  /** Animal id -> journal entry (per-animal "mastery" XP, best catch). */
  entries: Record<string, { isDiscovered: boolean; xp: number; bestOverall: { size: number; weight: number } | null; bestSize: number; bestWeight: number }>;
  uniqueRareSpeciesFound: number;
  uniqueCollectablesFound: number;
}

/** HuntingJournalComponent ("Journal" on Hunting). */
export function readHuntingJournal(b: Uint8Array, strict = false): HuntingJournalState {
  return component(b, strict, 'HuntingJournal', (r) => {
    const entries = keyedRegions(r, strict, 'JournalEntry', (s) => ({
      isDiscovered: s.bool(),
      xp: s.f64(),
      bestOverall: s.optional((x) => ({ size: x.f64(), weight: x.f64() })),
      bestSize: s.f64(),
      bestWeight: s.f64(),
    }));
    return { entries, uniqueRareSpeciesFound: r.i32(), uniqueCollectablesFound: r.i32() };
  });
}

// ---------------------------------------------------------------------------------------------
// Firemaking bonfire
// ---------------------------------------------------------------------------------------------

export interface BonfireState {
  /** Remaining duration of the burning bonfire (FillableTimer: int maxTicks, int ticksLeft, bool paused). */
  timer: { maxTicks: number; ticksLeft: number; paused: boolean };
  bonfire: string | null;
  isActive: boolean;
}

/** FiremakingBonfireComponent ("Bonfire" on Firemaking). */
export function readBonfire(b: Uint8Array, strict = false): BonfireState {
  return component(b, strict, 'Bonfire', (r) => ({
    timer: { maxTicks: r.i32(), ticksLeft: r.i32(), paused: r.bool() },
    bonfire: optString(r),
    isActive: r.bool(),
  }));
}

// ---------------------------------------------------------------------------------------------
// Agility
// ---------------------------------------------------------------------------------------------

export interface AgilityPathState {
  isActive: boolean;
  currentObstacle: string | null;
  /** Obstacle id -> shortcut created. */
  obstacles: Record<string, { shortcutCreated: boolean }>;
  currentTick: number;
}

export interface AgilityCourseState {
  paths: Record<string, AgilityPathState>;
  selectedPath: string | null;
}

export interface AgilityActionState {
  isStarted: boolean;
  selectedLocation: string | null;
  currentCourse: string | null;
  currentPath: string | null;
  courses: Record<string, AgilityCourseState>;
  timer: TickTimerState;
}

/** AgilityActionComponent. */
export function readAgilityAction(b: Uint8Array, strict = false): AgilityActionState {
  return component(b, strict, 'AgilityAction', (r) => {
    const isStarted = r.bool();
    const selectedLocation = optString(r);
    let currentCourse: string | null = null;
    let currentPath: string | null = null;
    if (r.bool()) {
      currentCourse = r.string();
      currentPath = optString(r);
    }
    const courses = keyedRegions(r, strict, 'AgilityCourse', (s) => {
      const paths = keyedRegions(s, strict, 'AgilityPath', (p) => ({
        isActive: p.bool(),
        currentObstacle: optString(p),
        obstacles: keyedRegions(p, strict, 'AgilityObstacle', (o) => ({ shortcutCreated: o.bool() })),
        currentTick: p.i64(),
      }));
      return { paths, selectedPath: optString(s) };
    });
    return { isStarted, selectedLocation, currentCourse, currentPath, courses, timer: readTimer(r) };
  });
}

/** AgilityTechniquesComponent ("Techniques" on Agility): technique id -> technique XP. */
export function readAgilityTechniques(b: Uint8Array, strict = false): Record<string, number> {
  return component(b, strict, 'AgilityTechniques', (r) => keyedRegions(r, strict, 'AgilityTechnique', (s) => s.f64()));
}

// ---------------------------------------------------------------------------------------------
// Thieving, Astrology, Combat
// ---------------------------------------------------------------------------------------------

export interface ThievingActionState {
  isStarted: boolean;
  timer: TickTimerState;
  /** ThievingStunState enum. */
  stunState: number;
  /** Selected location (category). */
  selectedLocation: string | null;
  /** Target (recipe) currently being pickpocketed. */
  currentRecipe: string | null;
  /** Target id -> current stage (multi-stage heists). The per-target PRNG state (32 bytes) is skipped. */
  recipes: Record<string, { currentStage: number }>;
  currentTick: number;
}

/** ThievingActionComponent. */
export function readThievingAction(b: Uint8Array, strict = false): ThievingActionState {
  return component(b, strict, 'ThievingAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const stunState = r.i32();
    const selectedLocation = optString(r);
    const currentRecipe = optString(r);
    const recipes = keyedRegions(r, strict, 'ThievingRecipe', (s) => {
      const currentStage = s.i32();
      s.raw(32); // Xoshiro256** PRNG state: 4 x uint64
      return { currentStage };
    });
    return { isStarted, timer, stunState, selectedLocation, currentRecipe, recipes, currentTick: r.i64() };
  });
}

/** Loot history of one thieving target (the "ThievingHistory" region). Times are in milliseconds. */
export interface ThievingHistoryState {
  /** Successful steals of the target since the history was last reset (every success counts, not only completed actions). */
  timesLooted: number;
  items: Record<string, number>;
  currencies: Record<string, number>;
  /** Experience gained, keyed by "<entity>/<component>" (e.g. "MelvorBase:Thieving/Experience"). */
  experience: Record<string, number>;
  lastUpdatedTick: number;
  timeSpentMs: number;
  stealingMs: number;
  stunnedMs: number;
}

/** A TimeSpan is written as a 64-bit tick count (100 ns units); returned in milliseconds. */
const timeSpanMs = (r: BinaryReader): number => Number(r.i64Big()) / 10_000;

/**
 * "LootHistory" component of Thieving: `int count`, per entry a recipe id and a "ThievingHistory" region:
 * int timesLooted, items (int quantity, item id), currencies (long quantity, currency id), ulong lastUpdatedTick, TimeSpan timeSpent,
 * experience (double amount, component ref = entity id + component id), TimeSpan timeSpentStealing, TimeSpan timeSpentStunned.
 * The game keeps at most 15 histories (the least recently updated ones are dropped).
 */
export function readThievingLootHistory(b: Uint8Array, strict = false): Record<string, ThievingHistoryState> {
  return component(b, strict, 'ThievingLootHistory', (r) =>
    keyedRegions(r, strict, 'ThievingHistory', (s) => {
      const timesLooted = s.i32();
      const items: Record<string, number> = {};
      s.list((x) => {
        const q = x.i32();
        const id = x.string();
        items[id] = (items[id] ?? 0) + q;
      });
      const currencies: Record<string, number> = {};
      s.list((x) => {
        const q = x.i64();
        const id = x.string();
        currencies[id] = (currencies[id] ?? 0) + q;
      });
      const lastUpdatedTick = s.i64();
      const timeSpentMs = timeSpanMs(s);
      const experience: Record<string, number> = {};
      s.list((x) => {
        const amount = x.f64();
        const key = `${x.string()}/${x.string()}`;
        experience[key] = (experience[key] ?? 0) + amount;
      });
      const stealingMs = timeSpanMs(s);
      const stunnedMs = timeSpanMs(s);
      return { timesLooted, items, currencies, experience, lastUpdatedTick, timeSpentMs, stealingMs, stunnedMs };
    }));
}

/**
 * "Food" component (Thieving, Combat, Agility): bool hasSelected, [selected item id], favourites (item ids), hidden items (item ids),
 * bool hidePlaceholders, bool showHidden, int sortOrder, loadouts (slot id, item id). Only the selection is decoded, so the tail is
 * not length-checked.
 */
export function readFoodSelection(b: Uint8Array): string | null {
  const r = new BinaryReader(b);
  return r.bool() ? r.string() : null;
}

/** "Player" component of Combat: starts with the global hitpoints region (int current hitpoints); the rest is ignored. */
export function readGlobalHitpoints(b: Uint8Array): number {
  return new BinaryReader(b).region().i32();
}

export interface AstrologyActionState {
  isStarted: boolean;
  timer: TickTimerState;
  showConstellationImage: boolean;
  showConstellationLines: boolean;
  /** Constellation id -> knowledge (progress) and unlocked star nodes. */
  constellations: Record<string, { knowledge: number; unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }>;
  selectedConstellation: string | null;
  /** Constellation currently being studied (the running action). */
  studiedConstellation: string | null;
  /** Active bonuses event (e.g. a table/bonus event with charges), if any. */
  activeBonuses: { event: string; isActivated: boolean; chargesLeft: number } | null;
  showConstellationMiniMap: boolean;
}

/** AstrologyActionComponent. */
export function readAstrologyAction(b: Uint8Array, strict = false): AstrologyActionState {
  return component(b, strict, 'AstrologyAction', (r) => {
    const isStarted = r.bool();
    const timer = readTimer(r);
    const showConstellationImage = r.bool();
    const showConstellationLines = r.bool();
    const constellations = keyedRegions(r, strict, 'AstrologyConstellation', (s) => ({
      knowledge: s.f64(),
      unlockedMinorNodes: stringList(s),
      unlockedMajorNodes: stringList(s),
    }));
    const selectedConstellation = optString(r);
    const studiedConstellation = optString(r);
    const activeBonuses = r.optional((x) => {
      const event = x.string();
      return inRegion(x, strict, 'ActiveBonusesEvent', (s) => ({ event, isActivated: s.bool(), chargesLeft: s.i32() }));
    });
    return {
      isStarted, timer, showConstellationImage, showConstellationLines, constellations,
      selectedConstellation, studiedConstellation, activeBonuses, showConstellationMiniMap: r.bool(),
    };
  });
}

export interface CombatActionState {
  isStarted: boolean;
  spawnTimer: TickTimerState;
  /** CombatActionState enum. */
  state: number;
  isPaused: boolean;
}

/** CombatActionComponent ("Action" on Combat). */
export function readCombatAction(b: Uint8Array, strict = false): CombatActionState {
  return component(b, strict, 'CombatAction', (r) => ({
    isStarted: r.bool(), spawnTimer: readTimer(r), state: r.i32(), isPaused: r.bool(),
  }));
}

// ---------------------------------------------------------------------------------------------
// Farming and Ranching (passive components)
// ---------------------------------------------------------------------------------------------

/** One farming plot. `state` mirrors FarmingPlotState: locked, empty, growing, grown, regrowing, bonus (providing bonuses). */
export interface FarmingPlotData {
  isWatered: boolean;
  autoPlant: boolean;
  autoHarvest: boolean;
  autoCompost: boolean;
  autoWater: boolean;
  selectedRecipe: string | null;
  selectedCompost: string | null;
  /** Compost currently applied to the plot. */
  currentCompost: string | null;
  state: 'locked' | 'empty' | 'growing' | 'grown' | 'regrowing' | 'bonus';
  /** Planted crop (growing / grown / regrowing / bonus). */
  recipe: string | null;
  /** Growth timer (growing / regrowing / bonus). Ticks left = scheduledTick - FarmingPassiveState.currentTick. */
  timer: QueuedTimerState | null;
  /** Harvest waiting in the plot (grown). */
  products: { item: string; quantity: number } | null;
  regrowsRemaining: number | null;
}

export interface FarmingPassiveState {
  selectedCategory: string | null;
  /** The plot TimerQueue's current tick; plot timers fire at their scheduledTick. */
  currentTick: number;
  plots: Record<string, FarmingPlotData>;
}

const PLOT_STATES = ['locked', 'empty', 'growing', 'grown', 'regrowing', 'bonus'] as const;

function readFarmingPlot(s: BinaryReader): FarmingPlotData {
  const plot: FarmingPlotData = {
    isWatered: s.bool(), autoPlant: s.bool(), autoHarvest: s.bool(), autoCompost: s.bool(), autoWater: s.bool(),
    selectedRecipe: optString(s), selectedCompost: optString(s), currentCompost: optString(s),
    state: 'locked', recipe: null, timer: null, products: null, regrowsRemaining: null,
  };
  const kind = s.i32();
  const state = PLOT_STATES[kind];
  if (!state) throw new SaveFormatError(`Unknown farming plot state ${kind}`);
  plot.state = state;
  switch (state) {
    case 'growing': // recipe, QueuedTimer
    case 'bonus':
      plot.recipe = s.string();
      plot.timer = readQueuedTimer(s);
      break;
    case 'grown': // recipe, ItemQuantity (int qty, item), int regrowsRemaining
      plot.recipe = s.string();
      plot.products = { quantity: s.i32(), item: s.string() };
      plot.regrowsRemaining = s.i32();
      break;
    case 'regrowing': // recipe, QueuedTimer, int regrowsRemaining
      plot.recipe = s.string();
      plot.timer = readQueuedTimer(s);
      plot.regrowsRemaining = s.i32();
      break;
    default:
      break;
  }
  return plot;
}

/** FarmingPassiveComponent ("Passive" on Farming). */
export function readFarmingPassive(b: Uint8Array, strict = false): FarmingPassiveState {
  return component(b, strict, 'FarmingPassive', (r) => {
    const selectedCategory = optString(r);
    const currentTick = r.i64();
    const plots = keyedRegions(r, strict, 'FarmingPlot', readFarmingPlot);
    return { selectedCategory, currentTick, plots };
  });
}

export interface GrainMillState {
  isActive: boolean;
  timer: TickTimerState;
  selectedRecipe: string | null;
  readyToCollect: { item: string; quantity: number } | null;
}

/** FarmingGrainMillComponent ("GrainMill" on Farming). */
export function readFarmingGrainMill(b: Uint8Array, strict = false): GrainMillState {
  return component(b, strict, 'GrainMill', (r) => ({
    isActive: r.bool(),
    timer: readTimer(r),
    selectedRecipe: optString(r),
    readyToCollect: r.optional((x) => ({ quantity: x.i32(), item: x.string() })),
  }));
}

export interface RanchingAnimalData {
  isSick: boolean;
  hunger: number;
  safety: number;
  satisfaction: number;
  wantsPets: boolean;
  petCount: number;
  variant: string;
  /** Treat item -> consumed flag. */
  treats: Record<string, boolean>;
  lifespanTicks: number;
  variantTicks: number;
  petTicks: number;
}

export interface RanchingEnclosureData {
  breedTimer: QueuedTimerState;
  maintenance: number;
  /** In order; the same animal species can appear several times. */
  animals: { animal: string; data: RanchingAnimalData }[];
  autoBuyAnimals: string[];
  animalCustomTimer: QueuedTimerState;
  upgrades: string[];
}

export interface RanchingPassiveState {
  maintenanceTimer: TickTimerState;
  foodConsumptionTimer: TickTimerState;
  productTimer: TickTimerState;
  treatTimer: TickTimerState;
  landTimerTick: number;
  /** Land id -> purchased flag and built enclosure. */
  lands: Record<string, { isPurchased: boolean; enclosure: string | null; data: RanchingEnclosureData | null }>;
  /** Animal variant id -> times seen. */
  variantLog: Record<string, number>;
  blacklistedTreats: string[];
  landDisplayOrder: string[];
}

function readRanchingAnimal(s: BinaryReader): RanchingAnimalData {
  const isSick = s.bool();
  const hunger = s.f64();
  const safety = s.f64();
  const satisfaction = s.f64();
  const wantsPets = s.bool();
  const petCount = s.i32();
  const variant = s.string();
  const treats: Record<string, boolean> = {};
  s.list((x) => {
    const eaten = x.bool();
    treats[x.string()] = eaten;
  });
  return { isSick, hunger, safety, satisfaction, wantsPets, petCount, variant, treats, lifespanTicks: s.f64(), variantTicks: s.f64(), petTicks: s.f64() };
}

/** RanchingPassiveComponent ("Passive" on Ranching). */
export function readRanchingPassive(b: Uint8Array, strict = false): RanchingPassiveState {
  return component(b, strict, 'RanchingPassive', (r) => {
    const maintenanceTimer = readTimer(r);
    const foodConsumptionTimer = readTimer(r);
    const productTimer = readTimer(r);
    const treatTimer = readTimer(r);
    for (let i = 0; i < 9; i++) r.bool(); // tutorial flags
    const landTimerTick = r.i64();
    const lands: RanchingPassiveState['lands'] = {};
    r.list((x) => {
      const id = x.string();
      lands[id] = inRegion(x, strict, 'RanchingLand', (s) => {
        const isPurchased = s.bool();
        let enclosure: string | null = null;
        let data: RanchingEnclosureData | null = null;
        if (s.bool()) {
          enclosure = s.string();
          data = inRegion(s, strict, 'RanchingEnclosure', (e) => {
            const breedTimer = readQueuedTimer(e);
            const maintenance = e.f64();
            const animals: RanchingEnclosureData['animals'] = [];
            e.list((a) => {
              const animal = a.string();
              animals.push({ animal, data: inRegion(a, strict, 'RanchingAnimal', readRanchingAnimal) });
            });
            const autoBuyAnimals = stringList(e);
            const animalCustomTimer = readQueuedTimer(e);
            return { breedTimer, maintenance, animals, autoBuyAnimals, animalCustomTimer, upgrades: stringList(e) };
          });
        }
        return { isPurchased, enclosure, data };
      });
    });
    const variantLog: Record<string, number> = {};
    r.list((x) => {
      const count = x.i32();
      variantLog[x.string()] = count;
    });
    return { maintenanceTimer, foodConsumptionTimer, productTimer, treatTimer, landTimerTick, lands, variantLog, blacklistedTreats: stringList(r), landDisplayOrder: stringList(r) };
  });
}

// ---------------------------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------------------------

/**
 * Statistics component of every entity that has one (Bank, Shop, Quests, CharacterStatistics, skills, Combat, Slayer).
 * `StatisticsComponent.WriteTo` is: list(string id, region{double}) of the SimpleStatistics, then one
 * `WriteNamespacedPriorityState` group per dictionary-statistic kind: list(string id, region{ list(double value, string key) }).
 * The groups are item statistics, currency statistics and, depending on the skill, further groups (agility courses,
 * astrology constellations/events, combat enemies/dungeons/styles/effects/prayers, farming categories/recipes, hunting animals/
 * species, ranching animals, slayer masters/enemies, thieving recipes). The number of groups is not stored, but every group
 * is a list of regions, so groups are read until the component ends. Aggregate statistics are recomputed by the game on load
 * and never saved.
 *
 * Result: statistic id -> `number` (simple statistic) or `Record<key, number>` (dictionary statistic, key = the namespaced
 * id of the item/currency/course/... the value belongs to; keys never written are 0).
 */
export type StatisticValue = number | Record<string, number>;

export function readStatistics(b: Uint8Array, strict = false): Record<string, StatisticValue> {
  return component(b, strict, 'Statistics', (r) => {
    const out: Record<string, StatisticValue> = {};
    r.list((x) => {
      const id = x.string();
      out[id] = inRegion(x, strict, `Statistic[${id}]`, (s) => s.f64());
    });
    while (!r.atEnd) {
      r.list((x) => {
        const id = x.string();
        out[id] = inRegion(x, strict, `Statistic[${id}]`, (s) => {
          const dict: Record<string, number> = {};
          s.list((e) => {
            const value = e.f64();
            dict[e.string()] = value;
          });
          return dict;
        });
      });
    }
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
// Quests
// ---------------------------------------------------------------------------------------------

export type QuestStateName = 'Unstarted' | 'InProgress' | 'Completed' | 'Claimed';
export type QuestStepStateName = 'Inactive' | 'Active' | 'Complete';

export interface QuestGoalState { complete: boolean; active: boolean }
export interface QuestTaskState { id: string; state: QuestStepStateName; visible: boolean; goals: Record<string, QuestGoalState> }
export interface QuestStepState { id: string; state: QuestStepStateName; visible: boolean; tasks: QuestTaskState[] }
export interface QuestProgress { state: QuestStateName; steps: QuestStepState[] }

const QUEST_STATES: QuestStateName[] = ['Unstarted', 'InProgress', 'Completed', 'Claimed'];
const STEP_STATES: QuestStepStateName[] = ['Inactive', 'Active', 'Complete'];

/**
 * QuestsComponent (entity MelvorBase:Quests, component "Quests"): list(string quest, region ActiveQuest{int state,
 * list(string step, region ActiveQuestStep{list(string task, region ActiveQuestTask{list(string goal, region goal{double progress,
 * bool complete, bool active}), bool visible, bool costsMet, bool conditionGoalsConfirmed, int state}), bool visible, int state})}),
 * bool showCompleted, bool showLocked, opt(string selectedQuest), list(string npc, region CustomNPC) (skipped).
 * Step and task order is the game's order (`ActiveSteps[Step]` / `ActiveTasks[Task]` index into it).
 */
export function readQuests(b: Uint8Array, strict = false): Record<string, QuestProgress> {
  return component(b, strict, 'Quests', (r) => {
    const out: Record<string, QuestProgress> = {};
    r.list((x) => {
      const qid = x.string();
      out[qid] = inRegion(x, strict, `Quest[${qid}]`, (q) => {
        const state = QUEST_STATES[q.i32()] ?? 'Unstarted';
        const steps = q.list((sx) => {
          const id = sx.string();
          return inRegion(sx, strict, `QuestStep[${id}]`, (s): QuestStepState => {
            const tasks = s.list((tx) => {
              const tid = tx.string();
              return inRegion(tx, strict, `QuestTask[${tid}]`, (t): QuestTaskState => {
                const goals: Record<string, QuestGoalState> = {};
                t.list((gx) => {
                  const g = readGoal(gx, strict);
                  goals[g.goalId] = { complete: g.isComplete, active: g.isActive };
                });
                const visible = t.bool();
                t.bool(); // costsMet
                t.bool(); // conditionGoalsConfirmed
                return { id: tid, state: STEP_STATES[t.i32()] ?? 'Inactive', visible, goals };
              });
            });
            const visible = s.bool();
            return { id, state: STEP_STATES[s.i32()] ?? 'Inactive', visible, tasks };
          });
        });
        return { state, steps };
      });
    });
    r.bool(); // showCompleted
    r.bool(); // showLocked
    r.optional((x) => x.string()); // selected quest
    r.list((x) => { x.string(); x.region(); }); // custom NPCs
    return out;
  });
}
