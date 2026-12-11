/**
 * Normalized player snapshot built from a save (src/save/player.ts).
 * Engines and UI consume only this, never raw save bytes.
 * Fields may be extended; do not rename existing ones without updating all consumers.
 */

export type ItemId = string;
export type SkillId = string; // entity id, e.g. "MelvorBase:Smithing"

export interface SaveMeta {
  characterName: string;
  gamemode: string;
  saveVersion: number;
  saveVersionName: string;
  /** Unix ms when the game wrote the save. */
  timestamp: number;
  uuid: string;
  totalLevel: number;
}

export interface SkillState {
  xp: number;
  level: number;
}

export interface BankTabState {
  label: string;
  items: { item: ItemId; quantity: number }[];
}

export interface EquippedItem {
  item: ItemId;
  /** Charges / stack size where relevant (potions, ammo); 1 otherwise. */
  quantity: number;
}

export interface MasteryTaskProgress {
  progress: number;
  /**
   * Task completion as far as the save can tell: (no stored goal || goal complete) && (no trigger || triggerGoalMet).
   * For tasks with a ConditionGoal (`needsEvaluation`) this ignores the condition, which the game evaluates live:
   * the engine must evaluate it (statistics, levels, ...) and AND it with this value.
   */
  complete: boolean;
  /** The persisted TriggerGoalMet flag (true once the task's trigger fired; always written, also for tasks without trigger). */
  triggerGoalMet: boolean;
  /** True when the task has a ConditionGoal that is not stored in the save and must be evaluated by the engine. */
  needsEvaluation?: boolean;
}

export interface ActiveActionState {
  skill: SkillId;
  component: string;
  /** Recipe/target being worked on (artisan recipe, tree, rock, fishing spot, ...). */
  recipe: ItemId | string | null;
  /** Artisan: steps left in the current craft. */
  stepsRemaining?: number;
  /** Herblore: bottles left to brew in the current action (separate from artisan steps). */
  bottlesRemaining?: number;
  /** Current step/action timer. */
  waitTicks?: number;
  ticksLeft?: number;
  /** Location / category the target belongs to (fishing spot, hunting location, thieving location, agility course). */
  location?: string | null;
  /** Agility: the path being run on the course. */
  path?: string | null;
}

export type QuestStepStateName = 'Inactive' | 'Active' | 'Complete';
export interface QuestTaskProgress {
  id: string;
  state: QuestStepStateName;
  visible: boolean;
  /** Goal id -> saved goal state (active = goal still has to be completed; the game sets it active when the task starts). */
  goals: Record<string, { complete: boolean; active: boolean }>;
}
export interface QuestStepProgress { id: string; state: QuestStepStateName; visible: boolean; tasks: QuestTaskProgress[] }
export interface QuestProgress {
  state: 'Unstarted' | 'InProgress' | 'Completed' | 'Claimed';
  steps: QuestStepProgress[];
}

export interface ThievingHistory {
  timesLooted: number;
  items: Record<ItemId, number>;
  currencies: Record<string, number>;
  timeSpentMs: number;
  stealingMs: number;
  stunnedMs: number;
}

export interface PlayerState {
  meta: SaveMeta;
  skills: Record<SkillId, SkillState>;
  currencies: Record<string, number>;
  gold: number;
  bank: {
    tabs: BankTabState[];
    /** Item -> total quantity across all tabs (placeholders excluded). */
    totals: Record<ItemId, number>;
  };
  /** Shop purchase id -> times purchased. */
  shop: Record<string, number>;
  /**
   * Quest id -> progress (Quests component). `steps` are in game order: `ActiveSteps[Step]` / `ActiveTasks[Task]` of the quest
   * conditions index into `steps` / `steps[i].tasks`. Empty when the save has no Quests entity.
   */
  quests: Record<string, QuestProgress>;
  /** Skill -> toolbelt slot id -> equipped item (empty slots omitted). */
  toolbelt: Record<SkillId, Record<string, EquippedItem>>;
  /** Combat equipment slot id -> item (empty slots omitted). */
  equipment: Record<string, EquippedItem>;
  /** Pet id -> unlocked. */
  pets: Record<string, boolean>;
  /**
   * Statistics components: entity id -> statistic id -> value. Simple (value) statistics are numbers; dictionary statistics
   * (item, currency, agility course, astrology event, ranching animal, slayer master, enemy, ... statistics) are
   * key -> value maps (key = namespaced id of the item/course/...; absent key = 0). Aggregate statistics are not saved.
   * Entities: Bank, Shop, Quests, CharacterStatistics, every skill, Combat, Slayer. Statistic ids are globally unique.
   */
  statistics: Record<string, Record<string, number | Record<string, number>>>;
  /** Skill -> mastery guild task id -> progress. */
  mastery: Record<SkillId, Record<string, MasteryTaskProgress>>;
  /** Skill-specific selections that affect rates (bait, bonfire, astrology, agility course, ...). Keys documented in src/save/player.ts. */
  skillExtras: Record<SkillId, Record<string, unknown>>;
  /** Combat equipment loadout id -> slot id -> item (empty slots omitted). */
  equipmentLoadouts: Record<string, Record<string, EquippedItem>>;
  /** Skill -> toolbelt loadout id -> slot id -> item (empty slots omitted). */
  toolbeltLoadouts: Record<SkillId, Record<string, Record<string, EquippedItem>>>;
  /**
   * Thieving loot history (the game keeps the 15 most recently looted targets): recipe id -> totals since that target's history
   * was last reset. `timesLooted` counts successful steals (each success rolls loot). Times in ms.
   */
  thievingHistory?: Record<string, ThievingHistory>;
  /** Food selected on the Thieving entity (item id). Eaten from the bank. Absent when none is selected. */
  thievingFood?: ItemId;
  /** Current global hitpoints (shared by all skills and combat) when the save was written. */
  currentHitpoints?: number;
  /** Actions running when the save was written (empty for save strings copied at character select). */
  activeActions: ActiveActionState[];
  /** Components that failed to decode (the rest of the state is still valid). Empty when everything decoded. */
  warnings: string[];
}
