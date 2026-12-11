import { fmtPct } from '../../../format.ts';

/** A probability that may be tiny: "0%", "<0.1%", "2.3%". */
export function fmtChance(frac: number): string {
  if (!Number.isFinite(frac)) return '—';
  if (frac <= 0) return '0%';
  if (frac < 0.001) return '<0.1%';
  return fmtPct(frac, frac < 0.1 ? 2 : 1);
}

/** Share of a drop per roll: more digits for rare drops ("1 in 250" is not needed, the percent is enough). */
export function fmtDropChance(frac: number): string {
  if (!Number.isFinite(frac)) return '—';
  if (frac <= 0) return '0%';
  if (frac < 0.0001) return '<0.01%';
  return fmtPct(frac, frac < 0.01 ? 3 : frac < 0.1 ? 2 : 1);
}

export const KIND_LABEL = { currency: 'Currency', common: 'Common', rare: 'Rare', completion: 'Completion' } as const;
export const KIND_ORDER = { currency: 0, common: 1, rare: 2, completion: 3 } as const;

/** "Citizen" style type label from a thieving type id ("MelvorBase:NPC" -> "NPC"). */
export function typeLabel(typeId: string): string {
  const s = typeId.replace(/^.*:/, '');
  return s === 'NPC' ? 'NPC' : s;
}
