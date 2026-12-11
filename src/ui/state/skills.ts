/** Sidebar skill list: skills present in the save, in game order, with names/icons from GameData. */
import type { GameData } from '../../data/types.ts';
import type { PlayerState } from '../../model/player.ts';

export interface SkillEntry {
  id: string;
  name: string;
  level: number;
  /** Game icon path (res://...) when known. */
  icon?: string;
}

export function shortName(id: string): string {
  return id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
}

export function skillEntries(data: GameData | null, player: PlayerState | null): SkillEntry[] {
  if (!player) return [];
  const order = new Map<string, number>();
  const info = new Map<string, { name: string; icon?: string }>();
  (data?.skills ?? []).forEach((sk, i) => {
    order.set(sk.id, i);
    info.set(sk.id, { name: sk.name, icon: sk.icon });
  });
  return Object.entries(player.skills)
    .map(([id, s]) => ({ id, level: s.level, name: info.get(id)?.name ?? shortName(id), icon: info.get(id)?.icon }))
    .sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999) || a.name.localeCompare(b.name));
}
