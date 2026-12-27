/**
 * Engine output contracts shared by the per-skill rate engines and the UI.
 * All values are expected values (averages over randomness). Times in ms, rates per hour.
 */
import type { ItemId, SkillId } from '../model/player.ts';

export interface ItemAmount {
  item: ItemId;
  quantity: number;
}

/** Expected amount of a currency (gold, prayer points, ...) per action. */
export interface CurrencyAmount {
  currency: string;
  amount: number;
}

/** One modifier contribution, for "where does this come from" breakdowns. */
export interface SourceContribution {
  /** Human label, e.g. "Hobforge Gloves (toolbelt)", "Mastery: Apprentice Smith", "Shop: Iron Axe". */
  label: string;
  /** Source kind for grouping: toolbelt, potion, mastery-rank, shop, pet, astrology, agility, bonfire, bait, equipment, other. */
  kind: string;
  value: number;
}

/** A modified stat total plus where it comes from. */
export interface StatTotal {
  total: number;
  sources: SourceContribution[];
  /** The queried stat ({ type, name }); lets the UI look up STAT_DEFS (percent vs flat). */
  stat?: { type: string; name: string };
  /**
   * The context object set the stat was queried with (action context + FromContext, set by ModifierEngine.stat). Lets
   * consumers re-query hypothetical sources against the same context (engine/potential.ts). Not serialisable (Set).
   */
  query?: { objects: ReadonlySet<string> };
}

/** One line in a row's detail breakdown ("Base step time 2.0 s", "Skip step chance 4%", ...). */
export interface BreakdownLine {
  label: string;
  /** Pre-formatted display value. */
  value: string;
  /** Present when the line is a modified stat. */
  stat?: StatTotal;
}

export interface BankCoverage {
  /** True when the bank holds inputs for at least one full action. Always true for actions without inputs. */
  canMake: boolean;
  /** How long the current bank sustains this action (Infinity when it needs no inputs). */
  runsForMs: number;
  actionsPossible: number;
  /** Input that runs out first. */
  limitingItem?: ItemId;
  totalXp: number;
  /** Sell value of all outputs produced until the bank runs out (inputs are already owned). */
  totalOutputGp: number;
  /**
   * Equipped toolbelt consumable (potion, Lockpick, ...) that runs out first. It does NOT limit `runsForMs`: a depleted
   * slot is simply unequipped (ToolbeltComponent.ActiveSlotQuantityChangedHandler), nothing refills it from the bank, and
   * the action keeps running without the item's bonus (so later rates are lower than reported).
   */
  limitingConsumable?: ItemId;
  /** How long the stock of `limitingConsumable` lasts at this action's rate (equipped stock; thieving food: the bank count). */
  consumableRunsOutMs?: number;
  /**
   * What ends `runsForMs`: 'inputs' = an input runs out in the bank; 'death' = the action is expected to stop before that because the
   * player dies (thieving: failed steals deal damage, food while it lasts); 'lockpicks' = the chest's equipped lockpicks run out first. Absent when nothing limits the action.
   */
  limitReason?: 'inputs' | 'death' | 'lockpicks';
  /** Expected time until the first death (thieving: thieving stops then). Set whenever a death can happen, also when it is not the limit. */
  stopsAfterMs?: number;
}

/** One way to do an action when the player can choose (hunting: a trap item, or trapless). */
export interface ActionMethod {
  /** Trap item id, or 'trapless'. */
  id: string;
  label: string;
  /** The trap item; absent for trapless. */
  item?: ItemId;
  /** Usable now: requirements met, or the trap is owned / craftable / buyable. */
  available: boolean;
  /** Usable without making anything first: the trap is in the bank, or nothing is needed. */
  owned: boolean;
  /** What it takes, met or not, e.g. "Hunting level 66, Strength level 56". */
  requirement?: string;
  /** The action done this way (its own `methods` is not set). */
  rate: ActionRate;
}

export interface ActionRate {
  skill: SkillId;
  /** Recipe / target id (artisan recipe, tree, rock, fishing spot, thieving target, ...). */
  actionId: string;
  name: string;
  /** res:// icon path (resolve with iconUrl). */
  icon?: string;
  category?: string;
  levelRequired: number;
  unlocked: boolean;
  /** Why it is locked, e.g. "Requires Smithing 60", "Requires shop purchase: Iron Axe". */
  lockedReason?: string;

  /** Expected time per completed action (craft / catch / cut ...), all steps, skips and modifiers included. */
  timePerActionMs: number;
  actionsPerHour: number;
  xpPerAction: number;
  xpPerHour: number;
  /** Other skills gaining XP from this action (e.g. Prayer), per hour. */
  otherXpPerHour?: { skill: SkillId; xpPerHour: number }[];

  /** Expected consumption per action after preservation / cost modifiers. */
  inputsPerAction: ItemAmount[];
  /** Expected production per action incl. chances, doubling and quantity modifiers. */
  outputsPerAction: ItemAmount[];
  /**
   * Expected drop events per action for random drops (item -> events), when the engine knows them (thieving). With
   * `outputsPerAction` this gives the average quantity per drop. Absent: unknown (one item per event is assumed).
   */
  dropEventsPerAction?: Record<ItemId, number>;
  /** Currency consumed per action (e.g. GP costs), by currency id. */
  currencyCostPerAction?: Record<string, number>;
  /**
   * Equipped toolbelt items used up per action (expected trigger fires per action x trigger chance x (1 - toolbelt
   * preservation chance); thieving: also the selected food, eaten from the bank). Valued in inputGpPerHour / netGpPerHour; see
   * BankCoverage.limitingConsumable. Set by finishRow.
   */
  consumablesPerAction?: ItemAmount[];
  /** Expected currency produced per action (gold from thieving / fishing junk / Sacrificial Anvil, prayer points, ...). Gold is valued in outputGpPerHour. */
  currencyPerAction?: CurrencyAmount[];

  /** Sell value of outputs per hour. */
  outputGpPerHour: number;
  /** Sell value of inputs consumed per hour. */
  inputGpPerHour: number;
  /** outputGpPerHour - inputGpPerHour (gathering: equals outputGpPerHour). */
  netGpPerHour: number;

  /** Based on the player's current bank. */
  bank: BankCoverage;

  /** Every way to do this action, when there is a choice. The row itself is the usable one with the most XP/h (see pickMethod). */
  methods?: ActionMethod[];
  /** Which of `methods` this row's numbers are for. */
  method?: { id: string; label: string };
  /** Hunting: the journal level of the animal (its bonuses are part of the numbers). */
  journal?: { level: number; maxLevel: number };

  /** Row detail: how the time / XP / outputs are computed. */
  breakdown: BreakdownLine[];
  /** Caveats, e.g. "Random events not modeled". */
  notes?: string[];
}

export interface SkillRates {
  skill: SkillId;
  rows: ActionRate[];
  /** Skill-wide modifier totals for the Improve tab's bonus breakdown (keyed by a readable stat label). */
  skillBonuses: Record<string, StatTotal>;
  /** Set when this skill has no rate engine yet. */
  unsupported?: string;
}
