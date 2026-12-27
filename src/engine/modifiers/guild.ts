/**
 * Mastery Guild: points, rank, and which bonus rewards are unlocked.
 *
 * Game rules (MasteryGuildComponent / ActiveMasteryGuildTask):
 *  - TotalTaskPoints = sum over the skill's tasks of category.BasePoints (tasks = the skill's EntityConfig list).
 *  - A task is complete iff (no goal || goal complete) && (no condition goal || condition met) && (no trigger || TriggerGoalMet).
 *    Only the goal progress and TriggerGoalMet are persisted; a condition goal is evaluated live by the game.
 *  - CurrentPoints = sum of BasePoints of the complete tasks.
 *  - A rank is reached iff CurrentPoints >= ceil(TotalTaskPoints * rank.PointPercentRequired)
 *    (MasteryGuildRankCondition.CheckIfMet / GetPointsForRank); bonuses are active while their requirements are met.
 *
 * What PlayerState carries: `mastery[skill][task] = { progress, complete, triggerGoalMet }` where `complete` =
 * (stored goal complete or no goal) && TriggerGoalMet (the game sets TriggerGoalMet = "no trigger" for tasks without one, so this
 * is exact for goal and trigger tasks). The condition goal is not persisted; it is evaluated here from the PlayerState:
 * Level, PetUnlocked, Astrology node counts / total-node statistics, Agility technique levels and shortcuts created, Hunting
 * journal counts, and every dictionary/value statistic goal (ItemStatistic, AgilityCourseStatistic, AstrologyEventStatistic,
 * RanchingAnimalStatistic, SlayerMasterStatistic, HuntingAnimalSpecies, ValueStatistic) as `statistic >= value`
 * (DictionaryStatisticCondition / ValueStatisticCondition.CheckIfMet). Whatever remains is "unknown" and the status has
 * lower/upper bounds on the points.
 */
import type { GameData, MasteryTask } from '../../data/types.ts';
import type { PlayerState } from '../../model/player.ts';

export type Tri = 'yes' | 'no' | 'unknown';

export interface GuildStatus {
  skill: string;
  /** Points from tasks known to be complete (lower bound). */
  points: number;
  /** points + the points of tasks that could not be evaluated (upper bound). */
  maxPoints: number;
  totalPoints: number;
  completeTasks: number;
  unknownTasks: number;
  /** Index into the skill's rank list (ordered by required percent) reached with `points`. */
  rankIndex: number;
  rankId: string | null;
  /** True when the unknown tasks could change the rank. */
  uncertain: boolean;
  /** Rank ids reached (using `points`). */
  reachedRanks: string[];
}

export interface GuildOptions {
  /** Override the guild points of a skill (e.g. typed by the user when the save cannot tell). */
  masteryPoints?: Record<string, number>;
}

/** Total journal XP an animal needs for a journal level. */
export function huntingJournalXp(l: number): number {
  return l <= 1 ? 0
    : Math.floor((1 / 12) * (l * l - l + 100 * ((Math.pow(2, l / 3.5) - Math.pow(2, 1 / 7)) / (Math.pow(2, 1 / 7) - 1))));
}

/** Hunting journal level: HuntingAnimalExperienceTable, level cap 25. */
export function huntingJournalLevel(xp: number): number {
  let level = 1;
  while (level < 25 && huntingJournalXp(level + 1) <= xp) level++;
  return level;
}

/** Agility technique level: AgilityTechniqueExperienceTable, capped by the technique's levelCap. */
export function agilityTechniqueLevel(xp: number, cap: number): number {
  const xpFor = (l: number) => l < 1 ? 0
    : Math.floor((1 / 6) * (l * l - l + 600 * ((Math.pow(2, l / 3.25) - Math.pow(2, 1260 / 4095)) / (Math.pow(2, 1260 / 4095) - 1))));
  let level = 1;
  while (level < cap && xpFor(level + 1) <= xp) level++;
  return level;
}

const entityOf = (c: unknown): string | undefined => (typeof c === 'string' ? c.split('/')[0] : undefined);

type Extras = PlayerState['skillExtras'];
const HUNTING = 'MelvorBase:Hunting';
const ASTROLOGY = 'MelvorBase:Astrology';

/** Condition goal type -> the field holding the dictionary key of its statistic. */
const DICT_STAT_KEY: Record<string, string> = {
  'MelvorBase:ItemStatistic': 'item',
  'MelvorBase:AgilityCourseStatistic': 'course',
  'MelvorBase:AstrologyEventStatistic': 'event',
  'MelvorBase:RanchingAnimalStatistic': 'animal',
  'MelvorBase:SlayerMasterStatistic': 'master',
  'MelvorBase:HuntingAnimalSpecies': 'species',
  'MelvorBase:HuntingAnimalStatistic': 'animal',
  'MelvorBase:EnemyStatistic': 'enemy',
  'MelvorBase:DungeonStatistic': 'dungeon',
};

/** Statistic ids are globally unique, so search every entity's Statistics. Undefined when not in the save. */
function statisticValue(p: PlayerState, id: string): number | Record<string, number> | undefined {
  for (const stats of Object.values(p.statistics ?? {})) if (id in stats) return stats[id];
  return undefined;
}

/**
 * Quest conditions (QuestActiveStepCondition / QuestCompleteCondition / QuestActiveTaskGoalCondition). `Step` / `Task` index the ordered
 * `ActiveSteps` / `ActiveTasks` lists (0-based, not ids). Step and task states are re-derived like ActiveQuest.OnSaveLoaded does:
 * Unstarted -> everything inactive; Completed/Claimed -> everything complete; InProgress -> a step is active when all earlier steps are
 * complete (or saved active), a task is active when the step is active and all earlier tasks are complete.
 * QuestComplete means state Claimed (the game checks `State == Claimed`). QuestTaskGoalActive = `ActiveGoal.IsActive`, which after a load is
 * "task active and goal not complete" (ActiveQuestTask.OnSaveLoaded). The optional GoalIdIncomplete of QuestStepActive is not read by the game.
 * Returns 'unknown' when the save has no Quests component.
 */
function evalQuest(g: Record<string, unknown> & { type: string }, p: PlayerState): Tri {
  if (!p.quests || !Object.keys(p.quests).length) return 'unknown';
  const q = p.quests[g.quest as string];
  if (g.type === 'MelvorBase:QuestComplete') return q?.state === 'Claimed' ? 'yes' : 'no';
  if (!q || q.state === 'Unstarted') return 'no';
  const done = q.state === 'Completed' || q.state === 'Claimed';
  const stepIx = Number(g.step ?? 0);
  const step = q.steps[stepIx];
  if (!step) return 'no';
  if (done) return 'no'; // every step is complete
  const prevDone = q.steps.slice(0, stepIx).every((s) => s.state === 'Complete');
  const stepState = step.state === 'Complete' ? 'Complete' : prevDone ? 'Active' : 'Inactive';
  if (stepState !== 'Active') return 'no';
  if (g.task == null) return g.type === 'MelvorBase:QuestStepActive' ? 'yes' : 'no';
  const taskIx = Number(g.task);
  const task = step.tasks[taskIx];
  if (!task) return 'no';
  const taskActive = task.state !== 'Complete' && step.tasks.slice(0, taskIx).every((t) => t.state === 'Complete');
  if (g.type === 'MelvorBase:QuestStepActive') return taskActive ? 'yes' : 'no';
  const goal = task.goals[String(g.goalId)];
  return taskActive && goal && !goal.complete ? 'yes' : 'no';
}

function evalGoalLike(g: Record<string, unknown> & { type: string }, p: PlayerState, data: GameData): Tri {
  const ex: Extras = p.skillExtras;
  switch (g.type) {
    case 'MelvorBase:QuestStepActive':
    case 'MelvorBase:QuestTaskGoalActive':
    case 'MelvorBase:QuestComplete': return evalQuest(g, p);
    case 'MelvorBase:DemoLocked': return 'no'; // full game
    case 'MelvorBase:Level': {
      const e = entityOf(g.component);
      return e && p.skills[e] ? (p.skills[e]!.level >= (g.level as number) ? 'yes' : 'no') : 'unknown';
    }
    case 'MelvorBase:PetUnlocked': return p.pets[g.pet as string] ? 'yes' : 'no';
    case 'MelvorBase:AstrologyMajorNodeUnlockCount':
    case 'MelvorBase:AstrologyMinorNodeUnlockCount': {
      const a = ex[ASTROLOGY]?.action as { constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined;
      const c = a?.constellations?.[g.constellation as string];
      if (!a) return 'unknown';
      const n = g.type.includes('Major') ? c?.unlockedMajorNodes.length ?? 0 : c?.unlockedMinorNodes.length ?? 0;
      return n >= (g.count as number) ? 'yes' : 'no';
    }
    case 'MelvorBase:HuntingMaxLevelAnimals': {
      const j = ex[HUNTING]?.journal as { entries: Record<string, { xp: number }> } | undefined;
      if (!j) return 'unknown';
      const n = Object.values(j.entries).filter((e) => huntingJournalLevel(e.xp) >= (g.level as number)).length;
      return n >= (g.count as number) ? 'yes' : 'no';
    }
    case 'MelvorBase:HuntingUniqueRareSpeciesFound':
    case 'MelvorBase:HuntingUniqueCollectablesFound': {
      const j = ex[HUNTING]?.journal as { uniqueRareSpeciesFound: number; uniqueCollectablesFound: number } | undefined;
      if (!j) return 'unknown';
      const n = g.type.includes('Rare') ? j.uniqueRareSpeciesFound : j.uniqueCollectablesFound;
      return n >= (g.count as number) ? 'yes' : 'no';
    }
    case 'MelvorBase:AgilityTechniqueLevel':
    case 'MelvorBase:AgilityNumTechniquesLevel': {
      const xps = ex['MelvorBase:Agility']?.techniques as Record<string, number> | undefined;
      if (!xps) return 'unknown';
      const caps = new Map(data.recipes.agility.techniques.map((t) => [t.id, (t.levelCap as number | undefined) ?? 99]));
      const lvl = (id: string) => agilityTechniqueLevel(xps[id] ?? 0, caps.get(id) ?? 99);
      if (g.type === 'MelvorBase:AgilityTechniqueLevel') return lvl(g.technique as string) >= (g.level as number) ? 'yes' : 'no';
      const n = [...caps.keys()].filter((id) => lvl(id) >= (g.level as number)).length;
      return n >= (g.numTechniques as number) ? 'yes' : 'no';
    }
    case 'MelvorBase:ValueStatistic': {
      const id = g.statistic as string;
      const v = statisticValue(p, id);
      if (typeof v === 'number') return v >= (g.value as number) ? 'yes' : 'no';
      // Aggregate statistics are recomputed by the game on load and not saved.
      if (id === 'MelvorBase:AstrologyTotalMajorNodesUnlocked' || id === 'MelvorBase:AstrologyTotalMinorNodesUnlocked') {
        const a = ex[ASTROLOGY]?.action as { constellations?: Record<string, { unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined;
        if (!a?.constellations) return 'unknown';
        const major = id.includes('Major');
        const n = Object.values(a.constellations).reduce((t, c) => t + (major ? c.unlockedMajorNodes.length : c.unlockedMinorNodes.length), 0);
        return n >= (g.value as number) ? 'yes' : 'no';
      }
      return 'unknown';
    }
    case 'MelvorBase:AgilityShortcutsCreated': {
      const a = ex['MelvorBase:Agility']?.action as { courses?: Record<string, { paths: Record<string, { obstacles: Record<string, { shortcutCreated: boolean }> }> }> } | undefined;
      if (!a?.courses) return 'unknown';
      let n = 0;
      for (const course of Object.values(a.courses)) for (const path of Object.values(course.paths)) for (const o of Object.values(path.obstacles)) if (o.shortcutCreated) n++;
      return n >= (g.count as number) ? 'yes' : 'no';
    }
    case 'MelvorBase:ToolbeltItemEquipped': {
      // Trigger goals are permanent once met: an item equipped right now proves it was met; otherwise unknown.
      const item = g.item as string;
      const eq = Object.values(p.toolbelt).some((slots) => Object.values(slots).some((s) => s.item === item));
      return eq ? 'yes' : 'unknown';
    }
    case 'MelvorBase:EquipmentItemEquipped': {
      const item = g.item as string;
      return Object.values(p.equipment).some((s) => s.item === item) ? 'yes' : 'unknown';
    }
    default: {
      // Dictionary statistic goals: { statistic, <key field>, value }, met when statistic[key] >= value.
      const keyField = DICT_STAT_KEY[g.type];
      if (keyField && typeof g.statistic === 'string') {
        const v = statisticValue(p, g.statistic);
        if (v === undefined || typeof v === 'number') return 'unknown';
        return (v[g[keyField] as string] ?? 0) >= (g.value as number) ? 'yes' : 'no';
      }
      return 'unknown';
    }
  }
}

/** Evaluates a live condition / requirement object ({type, ...}) against the save: 'yes' | 'no' | 'unknown'. */
export function evalCondition(cond: Record<string, unknown> & { type: string }, p: PlayerState, data: GameData): Tri {
  return evalGoalLike(cond, p, data);
}

/**
 * Whether a ConditionGroup of live requirements is met (e.g. a thieving distraction / heist bonus): a requirement flagged `isOr`
 * is OR-ed with the previous ones, the resulting groups are AND-ed. Level, shop purchase and "item equipped" requirements are exact;
 * the rest is evaluated by `evalCondition`, and a requirement that cannot be evaluated counts as NOT met (a bonus is never
 * granted on a guess).
 */
export function requirementsMet(reqs: readonly unknown[] | undefined, p: PlayerState, data: GameData): boolean {
  const one = (r: Record<string, unknown> & { type: string }): boolean => {
    switch (r.type) {
      case 'MelvorBase:ShopPurchase': return (p.shop[r.shopPurchase as string] ?? 0) >= Number(r.amount ?? 1);
      case 'MelvorBase:ToolbeltItemEquipped': {
        const slots = p.toolbelt[entityOf(r.component) ?? ''] ?? {};
        return Object.values(slots).some((e) => e.item === r.item && e.quantity > 0);
      }
      case 'MelvorBase:EquipmentItemEquipped': return Object.values(p.equipment).some((e) => e.item === r.item);
      default: return evalCondition(r, p, data) === 'yes';
    }
  };
  const groups: (Record<string, unknown> & { type: string })[][] = [];
  for (const r of (reqs ?? []) as (Record<string, unknown> & { type: string })[]) {
    if (r.isOr && groups.length) groups[groups.length - 1]!.push(r);
    else groups.push([r]);
  }
  return groups.every((g) => g.some(one));
}

export function taskState(task: MasteryTask, p: PlayerState, data: GameData): Tri {
  const prog = p.mastery[task.skill]?.[task.id];
  let state: Tri = 'yes';
  const and = (t: Tri) => { if (t === 'no' || state === 'no') state = 'no'; else if (t === 'unknown') state = 'unknown'; };
  // Goal and trigger parts together: `complete` = (stored goal complete) && TriggerGoalMet.
  if (task.goal || task.triggerGoal) {
    if (prog) and(prog.complete ? 'yes' : 'no');
    else if (task.goal) and('no');
    else and(evalGoalLike(task.triggerGoal as never, p, data)); // no mastery data for the skill: best effort
  }
  if (task.conditionGoal) and(evalGoalLike(task.conditionGoal as never, p, data));
  return state;
}

/** Points required for a rank: ceil(TotalTaskPoints * PointPercentRequired). */
export const pointsForRank = (total: number, pct: number): number => Math.ceil(total * pct);

export function guildStatus(data: GameData, p: PlayerState, skillId: string, opts: GuildOptions = {}): GuildStatus | null {
  const skill = data.skills.find((s) => s.id === skillId);
  if (!skill || !skill.masteryTaskIds.length) return null;
  const cat = new Map(data.mastery.categories.map((c) => [c.id, c.basePoints]));
  const tasks = new Map(data.mastery.tasks.map((t) => [t.id, t]));
  let total = 0, points = 0, unknownPts = 0, complete = 0, unknown = 0;
  for (const tid of skill.masteryTaskIds) {
    const t = tasks.get(tid);
    if (!t) continue;
    const bp = cat.get(t.category) ?? 0;
    total += bp;
    const st = taskState(t, p, data);
    if (st === 'yes') { points += bp; complete++; } else if (st === 'unknown') { unknownPts += bp; unknown++; }
  }
  const override = opts.masteryPoints?.[skillId];
  if (override != null) { points = override; unknownPts = 0; unknown = 0; }
  const ranks = (skill.order.masteryGuildRanks ?? [])
    .map((id) => data.mastery.ranks.find((r) => r.id === id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => a.pointPercentRequired - b.pointPercentRequired);
  const reach = (pts: number) => ranks.filter((r) => pts >= pointsForRank(total, r.pointPercentRequired)).map((r) => r.id);
  const reached = reach(points);
  const reachedMax = reach(points + unknownPts);
  return {
    skill: skillId, points, maxPoints: points + unknownPts, totalPoints: total, completeTasks: complete, unknownTasks: unknown,
    rankIndex: reached.length - 1, rankId: reached[reached.length - 1] ?? null, uncertain: reachedMax.length !== reached.length,
    reachedRanks: reached,
  };
}

export function allGuildStatus(data: GameData, p: PlayerState, opts: GuildOptions = {}): Record<string, GuildStatus> {
  const out: Record<string, GuildStatus> = {};
  for (const s of data.skills) {
    const st = guildStatus(data, p, s.id, opts);
    if (st) out[s.id] = st;
  }
  return out;
}
