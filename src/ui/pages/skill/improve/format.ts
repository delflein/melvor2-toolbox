import { fmtDeltaPct, fmtNum } from '../../../format.ts';
import { getStatDef } from '../../../../engine/modifiers/registry.ts';
import type { BonusGroup, ObtainMethod, UpgradeCost } from '../../../../engine/upgrades.ts';

export const GROUP_LABEL: Record<BonusGroup, string> = {
  toolbelt: 'Toolbelt / gear',
  potion: 'Potion',
  'mastery-rank': 'Mastery rank',
  shop: 'Shop',
  pet: 'Pet',
  astrology: 'Astrology',
  agility: 'Agility',
  other: 'Other',
};

export interface StatRefLike { type: string; name: string }

/** Unit of a stat: percent stats are stored as fractions (0.16 = 16%), flat intervals are milliseconds. */
export type StatUnit = 'pct' | 'ms' | 'plain';

export function statUnit(ref: StatRefLike | undefined, label: string): StatUnit {
  const def = ref ? getStatDef(ref) : undefined;
  if (def) return def.isPercent ? 'pct' : /interval/i.test(def.name) ? 'ms' : 'plain';
  if (/\(ms\)/i.test(label) || /flat interval/i.test(label)) return 'ms';
  if (/^flat (proficiency|steps|xp)/i.test(label)) return 'plain';
  if (/%|chance|interval|doubling|preservation|XP per|cost|quantity|loot|knowledge|per run|catch time|junk/i.test(label)) return 'pct';
  return 'plain';
}

export function fmtUnit(unit: StatUnit, v: number): string {
  if (!Number.isFinite(v)) return '—';
  const sign = v < 0 ? '-' : v > 0 ? '+' : '';
  const a = Math.abs(v);
  if (unit === 'pct') return `${sign}${fmtNum(a * 100, { digits: 2 })}%`;
  if (unit === 'ms') return `${sign}${fmtNum(a, { digits: 0 })} ms`;
  return `${sign}${fmtNum(a, { digits: 2 })}`;
}

/** Signed stat value; the unit comes from the stat definition when `ref` is known, else from the label. */
export function fmtStat(stat: string, v: number, ref?: StatRefLike): string {
  return fmtUnit(statUnit(ref, stat), v);
}

/** Engine gains are fractions (0.05 = +5%). */
export const fmtGain = (frac: number): string => (Number.isFinite(frac) ? fmtDeltaPct(frac * 100) : '—');
export const gainClass = (frac: number): string => (frac > 0.00005 ? 'pos' : frac < -0.00005 ? 'neg' : 'muted');

export const costText = (c: UpgradeCost): string => (c.kind === 'owned' ? 'owned' : c.kind === 'loot' ? 'no cost' : c.text);

export function obtainText(methods: readonly ObtainMethod[]): string {
  const m = methods[0];
  return m ? m.how : '';
}
