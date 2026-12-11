/**
 * Dashboard skill grid: one tile per skill (data.skills order) with level progress and Mastery Guild progress.
 * Pure function of (GameData, PlayerState).
 */
import type { GameData } from '../data/types.ts';
import type { PlayerState } from '../model/player.ts';
import { xpForLevel } from '../game/experience.ts';
import { SKILL_LEVEL_CAP } from '../game/experience.ts';
import { allGuildStatus, pointsForRank, type GuildStatus } from './modifiers.ts';

export interface MasteryTile {
  /** Guild points from tasks known to be complete. */
  points: number;
  totalPoints: number;
  /** points / totalPoints, 0..1. */
  fraction: number;
  /** True when some tasks could not be evaluated from the save (points is a lower bound). */
  uncertain: boolean;
  /** Current rank (null before the first rank). */
  rankId: string | null;
  rankName: string | null;
  /** Next rank, null at the highest. */
  nextRankId: string | null;
  nextRankName: string | null;
  /** Guild points still needed for the next rank. */
  pointsToNextRank: number | null;
}

export interface SkillTile {
  id: string;
  name: string;
  icon?: string;
  isCombat: boolean;
  level: number;
  xp: number;
  /** XP at the start of the current level / at the next level (null at the level cap). */
  levelXp: number;
  nextLevelXp: number | null;
  /** XP gained inside the current level and needed for the whole level (0 at the cap). */
  xpIntoLevel: number;
  xpForNextLevel: number;
  /** Progress to the next level, 0..1 (1 at the cap). */
  fraction: number;
  /** Null for skills without a Mastery Guild. */
  mastery: MasteryTile | null;
}

export function skillGrid(data: GameData, player: PlayerState, guild: Record<string, GuildStatus> = allGuildStatus(data, player)): SkillTile[] {
  const ranks = new Map(data.mastery.ranks.map((r) => [r.id, r]));
  return data.skills.map((s) => {
    const st = player.skills[s.id];
    const xp = st?.xp ?? 0;
    const level = st?.level ?? 1;
    const atCap = level >= SKILL_LEVEL_CAP;
    const levelXp = xpForLevel(level);
    const nextLevelXp = atCap ? null : xpForLevel(level + 1);
    const span = nextLevelXp == null ? 0 : nextLevelXp - levelXp;
    const into = nextLevelXp == null ? 0 : Math.max(0, xp - levelXp);
    return {
      id: s.id,
      name: s.name,
      icon: s.icon,
      isCombat: !!s.isCombat,
      level,
      xp,
      levelXp,
      nextLevelXp,
      xpIntoLevel: into,
      xpForNextLevel: span,
      fraction: nextLevelXp == null || span <= 0 ? 1 : Math.min(1, Math.max(0, into / span)),
      mastery: masteryTile(data, ranks, s.order.masteryGuildRanks ?? [], guild[s.id]),
    };
  });
}

function masteryTile(
  _data: GameData,
  ranks: Map<string, GameData['mastery']['ranks'][number]>,
  rankOrder: string[],
  g: GuildStatus | undefined,
): MasteryTile | null {
  if (!g) return null;
  const sorted = rankOrder.map((id) => ranks.get(id)).filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => a.pointPercentRequired - b.pointPercentRequired);
  const next = sorted[g.rankIndex + 1];
  return {
    points: g.points,
    totalPoints: g.totalPoints,
    fraction: g.totalPoints > 0 ? Math.min(1, g.points / g.totalPoints) : 0,
    uncertain: g.uncertain,
    rankId: g.rankId,
    rankName: g.rankId ? ranks.get(g.rankId)?.name ?? null : null,
    nextRankId: next?.id ?? null,
    nextRankName: next?.name ?? null,
    pointsToNextRank: next ? Math.max(0, pointsForRank(g.totalPoints, next.pointPercentRequired) - g.points) : null,
  };
}
