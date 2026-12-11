/**
 * "Progress since previous import": plain-fact diff of two PlayerStates (previous kept snapshot vs current).
 */
import type { GameData } from '../data/types.ts';
import { buildIndex, type GameIndex } from '../data/load.ts';
import type { PlayerState } from '../model/player.ts';
import { sellValue } from './rates/common.ts';
import { taskState } from './modifiers.ts';

export interface SkillProgress {
  skill: string;
  name: string;
  icon?: string;
  xpGained: number;
  levelBefore: number;
  levelAfter: number;
  levelsGained: number;
}

export interface ItemChange {
  item: string;
  name: string;
  icon?: string;
  /** Positive = more in the bank now. */
  delta: number;
  /** delta * sell value in GP (0 for items that do not sell for GP). */
  gp: number;
}

export interface MasteryTaskDone {
  skill: string;
  skillName: string;
  taskId: string;
  /** Task text is not stored in the data for most tasks; the id is always present. */
  name?: string;
  points: number;
}

export interface ProgressSince {
  /** Time between the two saves (ms); can be <= 0 when the "previous" save is not older. */
  elapsedMs: number;
  previousTimestamp: number;
  currentTimestamp: number;
  /** Skills with XP or level changes, sorted by XP gained (largest first). */
  skills: SkillProgress[];
  totalXpGained: number;
  totalLevelsGained: number;
  goldBefore: number;
  goldAfter: number;
  goldDelta: number;
  /** Top item changes by |gp| (gained and lost mixed, as signed deltas). */
  itemsByValue: ItemChange[];
  /** Top item changes by |quantity|. */
  itemsByQuantity: ItemChange[];
  /** Net sell value of all bank changes. */
  bankValueDelta: number;
  masteryTasksCompleted: MasteryTaskDone[];
  masteryPointsGained: number;
  /** Plain caveats (different character, previous save is newer, ...). */
  notes: string[];
}

export interface ProgressOptions {
  /** Entries per item list (default 10). */
  topItems?: number;
  ix?: GameIndex;
}

export function progressSince(data: GameData, previous: PlayerState, current: PlayerState, opts: ProgressOptions = {}): ProgressSince {
  const ix = opts.ix ?? buildIndex(data);
  const top = opts.topItems ?? 10;
  const notes: string[] = [];
  const elapsedMs = current.meta.timestamp - previous.meta.timestamp;
  if (previous.meta.uuid !== current.meta.uuid) notes.push('The two saves belong to different characters.');
  if (elapsedMs < 0) notes.push('The previous save is newer than the current one.');

  const skills: SkillProgress[] = [];
  for (const s of data.skills) {
    const a = previous.skills[s.id];
    const b = current.skills[s.id];
    if (!a && !b) continue;
    const xpGained = (b?.xp ?? 0) - (a?.xp ?? 0);
    const before = a?.level ?? 1;
    const after = b?.level ?? 1;
    if (xpGained === 0 && before === after) continue;
    skills.push({ skill: s.id, name: s.name, icon: s.icon, xpGained, levelBefore: before, levelAfter: after, levelsGained: after - before });
  }
  skills.sort((x, y) => y.xpGained - x.xpGained);

  const changes: ItemChange[] = [];
  const keys = new Set([...Object.keys(previous.bank.totals), ...Object.keys(current.bank.totals)]);
  for (const item of keys) {
    const delta = (current.bank.totals[item] ?? 0) - (previous.bank.totals[item] ?? 0);
    if (delta === 0) continue;
    const it = ix.items.get(item);
    changes.push({ item, name: it?.name ?? item.replace(/^.*:/, ''), icon: it?.icon, delta, gp: delta * sellValue(ix, item) });
  }
  const bankValueDelta = changes.reduce((n, c) => n + c.gp, 0);
  const byValue = [...changes].sort((x, y) => Math.abs(y.gp) - Math.abs(x.gp) || Math.abs(y.delta) - Math.abs(x.delta)).slice(0, top);
  const byQty = [...changes].sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, top);

  const cat = new Map(data.mastery.categories.map((c) => [c.id, c.basePoints]));
  const done: MasteryTaskDone[] = [];
  for (const s of data.skills) {
    for (const tid of s.masteryTaskIds) {
      const t = ix.masteryTasks.get(tid);
      if (!t) continue;
      if (taskState(t, current, data) === 'yes' && taskState(t, previous, data) !== 'yes') {
        done.push({ skill: s.id, skillName: s.name, taskId: tid, name: t.name, points: cat.get(t.category) ?? 0 });
      }
    }
  }

  return {
    elapsedMs,
    previousTimestamp: previous.meta.timestamp,
    currentTimestamp: current.meta.timestamp,
    skills,
    totalXpGained: skills.reduce((n, s) => n + s.xpGained, 0),
    totalLevelsGained: skills.reduce((n, s) => n + s.levelsGained, 0),
    goldBefore: previous.gold,
    goldAfter: current.gold,
    goldDelta: current.gold - previous.gold,
    itemsByValue: byValue,
    itemsByQuantity: byQty,
    bankValueDelta,
    masteryTasksCompleted: done,
    masteryPointsGained: done.reduce((n, d) => n + d.points, 0),
    notes,
  };
}
