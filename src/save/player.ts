/**
 * Builds the normalized PlayerState (src/model/player.ts) from a parsed save.
 * Never throws because of a single component: failures are collected in `PlayerState.warnings`.
 *
 * `skillExtras[skillId]` keys (each holds the reader output from components.ts unless noted):
 *   action             "Action" component of every skill with one. Shape depends on the skill:
 *                      ArtisanActionState (Smithing, Crafting, Runecrafting, Fletching, Beastcrafting),
 *                      CategorizedActionState (Cooking, Firemaking), HerbloreActionState, WoodcuttingActionState
 *                      (trees: health + overgrowth), MiningActionState (rocks: progress), FishingActionState,
 *                      HuntingActionState (animals: trap/bait/state), AgilityActionState (courses/paths/obstacles),
 *                      ThievingActionState, AstrologyActionState (constellations: knowledge + unlocked nodes,
 *                      activeBonuses), CombatActionState (Combat).
 *   bait               Fishing: string | null. Selected bait item id.
 *   bonfire            Firemaking: BonfireState (bonfire id, timer ticksLeft/maxTicks, isActive).
 *   techniques         Agility: Record<techniqueId, xp>.
 *   journal            Hunting: HuntingJournalState (per-animal xp/discovery, unique counts).
 *   passive            Farming: FarmingPassiveState (plots with crop, state, timers, compost);
 *                      Ranching: RanchingPassiveState (lands, enclosures, animals, upgrades).
 *   grainMill          Farming: GrainMillState.
 *   grainMillInventory Farming: Record<itemId, quantity> stored in the grain mill.
 */
import type {
  ActiveActionState, EquippedItem, MasteryTaskProgress, PlayerState, SkillId, SkillState,
} from '../model/player.ts';
import { levelFromXp, SKILL_LEVEL_CAP } from '../game/experience.ts';
import { saveInputToCompressed, type BrotliDecoder } from './decode.ts';
import { parseSaveStructure, type RawEntity, type SaveStructure } from './structure.ts';
import * as c from './components.ts';

export { SKILL_LEVEL_CAP };

export interface BuildOptions {
  /** Throw-free but byte-exact: a reader leaving unread bytes becomes a warning. Used by tests. */
  strict?: boolean;
  /** Ids of the mastery tasks that have a ConditionGoal (game data: `mastery.tasks.filter(t => t.conditionGoal)`); they get `needsEvaluation`. */
  conditionTaskIds?: ReadonlySet<string>;
}

type Reader<T> = (b: Uint8Array, strict: boolean) => T;

const BANK = 'MelvorBase:Bank';
const SHOP = 'MelvorBase:Shop';
const QUESTS = 'MelvorBase:Quests';
const COMBAT = 'MelvorBase:Combat';
const ARTISAN = new Set(['Smithing', 'Crafting', 'Runecrafting', 'Fletching', 'Beastcrafting']);

const short = (id: string) => id.slice(id.indexOf(':') + 1);

/** The reader for a skill's "Action" component, or null when the skill has none we know. */
function actionReader(entityId: string): Reader<unknown> | null {
  const s = short(entityId);
  if (ARTISAN.has(s)) return c.readArtisanAction;
  switch (s) {
    case 'Cooking': case 'Firemaking': return c.readCategorizedAction;
    case 'Herblore': return c.readHerbloreAction;
    case 'Woodcutting': return c.readWoodcuttingAction;
    case 'Mining': return c.readMiningAction;
    case 'Fishing': return c.readFishingAction;
    case 'Hunting': return c.readHuntingAction;
    case 'Agility': return c.readAgilityAction;
    case 'Thieving': return c.readThievingAction;
    case 'Astrology': return c.readAstrologyAction;
    case 'Combat': return c.readCombatAction;
    default: return null;
  }
}

function toEquipped(slots: Record<string, { quantity: number; item: string | null }>): Record<string, EquippedItem> {
  const out: Record<string, EquippedItem> = {};
  for (const [slot, s] of Object.entries(slots)) if (s.item) out[slot] = { item: s.item, quantity: s.quantity };
  return out;
}

/** Normalizes the running action of any skill into the contract's ActiveActionState. */
export function describeAction(skill: SkillId, component: string, action: unknown): ActiveActionState {
  const base: ActiveActionState = { skill, component, recipe: null };
  const withTimer = (t: c.TickTimerState | undefined) => (t ? { waitTicks: t.waitTicks, ticksLeft: t.ticksLeft } : {});
  const s = short(skill);
  if (ARTISAN.has(s)) {
    const a = action as c.ArtisanActionState;
    const recipe = a.creatingRecipe ?? a.selectedRecipe;
    return { ...base, recipe, stepsRemaining: recipe ? a.recipeHealth[recipe] : undefined, ...withTimer(a.timer) };
  }
  switch (s) {
    case 'Cooking': case 'Firemaking': {
      const a = action as c.CategorizedActionState;
      return { ...base, recipe: a.creatingRecipe ?? a.selectedRecipe, location: a.selectedCategory, ...withTimer(a.timer) };
    }
    case 'Herblore': {
      const a = action as c.HerbloreActionState;
      const recipe = a.creatingRecipe ?? a.selectedRecipe;
      return { ...base, recipe, bottlesRemaining: recipe ? a.recipes[recipe]?.bottlesRemaining : undefined, ...withTimer(a.timer) };
    }
    case 'Woodcutting': return { ...base, recipe: (action as c.WoodcuttingActionState).cuttingTree, ...withTimer((action as c.WoodcuttingActionState).timer) };
    case 'Mining': return { ...base, recipe: (action as c.MiningActionState).currentRock, ...withTimer((action as c.MiningActionState).timer) };
    case 'Fishing': {
      const a = action as c.FishingActionState;
      return { ...base, recipe: a.currentRecipe, location: a.currentLocation, ...withTimer(a.timer) };
    }
    case 'Hunting': {
      const a = action as c.HuntingActionState;
      return { ...base, recipe: a.currentAnimal ?? a.selectedAnimal, location: a.selectedLocation, ...withTimer(a.timer) };
    }
    case 'Agility': {
      const a = action as c.AgilityActionState;
      return { ...base, recipe: a.currentCourse, location: a.selectedLocation, path: a.currentPath, ...withTimer(a.timer) };
    }
    case 'Thieving': {
      const a = action as c.ThievingActionState;
      return { ...base, recipe: a.currentRecipe, location: a.selectedLocation, ...withTimer(a.timer) };
    }
    case 'Astrology': return { ...base, recipe: (action as c.AstrologyActionState).studiedConstellation, ...withTimer((action as c.AstrologyActionState).timer) };
    case 'Combat': return { ...base, ...withTimer((action as c.CombatActionState).spawnTimer) };
    default: return base;
  }
}

export function buildPlayerState(save: SaveStructure, options: BuildOptions = {}): PlayerState {
  const strict = options.strict ?? false;
  const warnings: string[] = [];

  /** Reads a component, turning any failure into a warning. */
  const read = <T>(entity: RawEntity, componentId: string, reader: Reader<T>): T | undefined => {
    const bytes = entity.components.get(componentId);
    if (!bytes) return undefined;
    try {
      return reader(bytes, strict);
    } catch (e) {
      warnings.push(`${entity.id}/${componentId}: ${(e as Error).message}`);
      return undefined;
    }
  };

  const h = save.header;
  const state: PlayerState = {
    meta: {
      characterName: h.characterName,
      gamemode: h.gamemode,
      saveVersion: h.version,
      saveVersionName: h.versionName,
      timestamp: h.timestamp,
      uuid: h.uuid,
      totalLevel: h.totalLevel,
    },
    skills: {},
    currencies: {},
    gold: h.gp,
    bank: { tabs: [], totals: {} },
    shop: {},
    quests: {},
    toolbelt: {},
    equipment: {},
    pets: {},
    statistics: {},
    mastery: {},
    skillExtras: {},
    equipmentLoadouts: {},
    toolbeltLoadouts: {},
    activeActions: [],
    warnings,
  };
  if (h.version !== 33) warnings.push(`Save version ${h.version} (${h.versionName}); the decoder targets version 33`);

  const extras = (skill: SkillId) => (state.skillExtras[skill] ??= {});
  const parsedActions = new Map<string, unknown>();

  for (const entity of save.entities.values()) {
    const id = entity.id;

    const xpBytes = entity.components.get('Experience');
    if (xpBytes) {
      const xp = read(entity, 'Experience', c.readExperience);
      if (xp !== undefined) state.skills[id] = { xp, level: levelFromXp(xp, SKILL_LEVEL_CAP) } satisfies SkillState;
    }

    const toolbelt = read(entity, 'Toolbelt', c.readToolbeltState);
    if (toolbelt) {
      state.toolbelt[id] = toEquipped(toolbelt.slots);
      const loadouts: Record<string, Record<string, EquippedItem>> = {};
      for (const [lid, slots] of Object.entries(toolbelt.loadouts)) loadouts[lid] = toEquipped(slots);
      if (Object.keys(loadouts).length) state.toolbeltLoadouts[id] = loadouts;
    }

    const stats = read(entity, 'Statistics', c.readStatistics);
    if (stats) state.statistics[id] = stats;

    const pets = read(entity, 'Pets', c.readPets);
    if (pets) for (const [pid, p] of Object.entries(pets)) state.pets[pid] = p.unlocked;

    const guild = read(entity, 'MasteryGuild', c.readMasteryGuild);
    if (guild) {
      // ActiveMasteryGuildTask.CheckIfMet: (no goal || goal complete) && (no condition || met) && (no trigger || TriggerGoalMet).
      // The constructor sets TriggerGoalMet = (TriggerGoal == null), so the saved flag is true for tasks without a trigger
      // and "no stored goal" means "no goal": `complete` below is exact for everything the save persists. Condition goals are
      // evaluated live by the game and not saved; tasks listed in `options.conditionTaskIds` (game data) get needsEvaluation.
      const tasks: Record<string, MasteryTaskProgress> = {};
      for (const [tid, t] of Object.entries(guild.tasks)) {
        const task: MasteryTaskProgress = {
          progress: t.goal?.progress ?? 0,
          complete: (t.goal ? t.goal.isComplete : true) && t.triggerGoalMet,
          triggerGoalMet: t.triggerGoalMet,
        };
        if (options.conditionTaskIds?.has(tid)) task.needsEvaluation = true;
        tasks[tid] = task;
      }
      state.mastery[id] = tasks;
    }

    const actionRead = actionReader(id);
    if (actionRead && entity.components.has('Action')) {
      const action = read(entity, 'Action', actionRead);
      if (action !== undefined) {
        parsedActions.set(id, action);
        extras(id).action = action;
      }
    }

    switch (short(id)) {
      case 'Thieving': {
        const history = read(entity, 'LootHistory', c.readThievingLootHistory);
        if (history) {
          state.thievingHistory = {};
          for (const [recipe, h] of Object.entries(history)) {
            state.thievingHistory[recipe] = {
              timesLooted: h.timesLooted, items: h.items, currencies: h.currencies,
              timeSpentMs: h.timeSpentMs, stealingMs: h.stealingMs, stunnedMs: h.stunnedMs,
            };
          }
        }
        const food = read(entity, 'Food', (b) => c.readFoodSelection(b));
        if (food) state.thievingFood = food;
        break;
      }
      case 'Fishing': {
        const bait = read(entity, 'BaitComponent', c.readFishingBait);
        if (bait) extras(id).bait = bait.selectedBait;
        break;
      }
      case 'Firemaking': {
        const bonfire = read(entity, 'Bonfire', c.readBonfire);
        if (bonfire) extras(id).bonfire = bonfire;
        break;
      }
      case 'Agility': {
        const techniques = read(entity, 'Techniques', c.readAgilityTechniques);
        if (techniques) extras(id).techniques = techniques;
        break;
      }
      case 'Hunting': {
        const journal = read(entity, 'Journal', c.readHuntingJournal);
        if (journal) extras(id).journal = journal;
        break;
      }
      case 'Farming': {
        const passive = read(entity, 'Passive', c.readFarmingPassive);
        if (passive) extras(id).passive = passive;
        const mill = read(entity, 'GrainMill', c.readFarmingGrainMill);
        if (mill) extras(id).grainMill = mill;
        const inv = read(entity, 'GrainMillInventory', c.readStackableInventoryComponent);
        if (inv) {
          const totals: Record<string, number> = {};
          for (const st of inv) if (!st.isPlaceholder) totals[st.item] = (totals[st.item] ?? 0) + st.quantity;
          extras(id).grainMillInventory = totals;
        }
        break;
      }
      case 'Ranching': {
        const passive = read(entity, 'Passive', c.readRanchingPassive);
        if (passive) extras(id).passive = passive;
        break;
      }
      default:
        break;
    }
  }

  // Bank, wallet, shop
  const bank = save.entities.get(BANK);
  if (bank) {
    const tabs = read(bank, 'Inventory', (b) => c.readBank(b));
    if (tabs) {
      for (const tab of tabs) {
        const items = tab.stacks.filter((s) => !s.isPlaceholder).map((s) => ({ item: s.item, quantity: s.quantity }));
        state.bank.tabs.push({ label: tab.label, items });
        for (const it of items) state.bank.totals[it.item] = (state.bank.totals[it.item] ?? 0) + it.quantity;
      }
    }
    const wallet = read(bank, 'Wallet', c.readWallet);
    if (wallet) state.currencies = wallet;
  } else warnings.push(`${BANK}: entity missing`);
  const goldFromWallet = state.currencies['MelvorBase:GoldPieces'];
  if (goldFromWallet !== undefined) state.gold = goldFromWallet;

  const questsEntity = save.entities.get(QUESTS);
  if (questsEntity) state.quests = read(questsEntity, 'Quests', c.readQuests) ?? {};

  const shop = save.entities.get(SHOP);
  if (shop) state.shop = read(shop, 'Shop', c.readShop) ?? {};

  // Combat equipment
  const combat = save.entities.get(COMBAT);
  if (combat) {
    const hp = read(combat, 'Player', (b) => c.readGlobalHitpoints(b));
    if (hp !== undefined) state.currentHitpoints = hp;
    const eq = read(combat, 'Equipment', c.readEquipment);
    if (eq) {
      state.equipment = toEquipped(eq.slots);
      for (const [lid, slots] of Object.entries(eq.loadouts)) state.equipmentLoadouts[lid] = toEquipped(slots);
    }
  }

  // Running actions
  for (const ref of save.activeActions) {
    const action = parsedActions.get(ref.entity);
    if (action !== undefined && ref.component === 'Action') {
      state.activeActions.push(describeAction(ref.entity, ref.component, action));
    } else {
      state.activeActions.push({ skill: ref.entity, component: ref.component, recipe: null });
      if (action === undefined && ref.component === 'Action') warnings.push(`${ref.entity}: active action could not be resolved`);
    }
  }

  return state;
}

/**
 * Convenience: Base64 save string or raw .sav bytes -> PlayerState.
 * `brotli` decompresses the (unterminated) Brotli stream in flush mode; see decode.ts.
 */
export async function decodeSaveBytes(
  input: string | Uint8Array,
  brotli: BrotliDecoder,
  options: BuildOptions = {},
): Promise<PlayerState> {
  const bytes = await brotli(saveInputToCompressed(input));
  return buildPlayerState(parseSaveStructure(bytes), options);
}
