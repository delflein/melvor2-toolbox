/**
 * Number/time formatting shared by all pages. Keep numbers readable: no more precision than the
 * expected-value model supports.
 */

/** 1234 -> "1,234"; 1234567 -> "1.23M" when compact. Non-finite -> "—". */
export function fmtNum(n: number, opts: { compact?: boolean; digits?: number } = {}): string {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (opts.compact && a >= 1e6) return `${trim((n / 1e6).toFixed(a >= 1e8 ? 0 : 2))}M`;
  if (opts.compact && a >= 1e4) return `${trim((n / 1e3).toFixed(a >= 1e5 ? 0 : 1))}k`;
  const digits = opts.digits ?? (a >= 100 ? 0 : a >= 10 ? 1 : 2);
  return n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

const trim = (s: string) => s.replace(/\.0+$|(\.\d*?)0+$/, '$1');

/** Gold amount, compact: "12.3k gp". Signed when `signed`. */
export function fmtGp(n: number, opts: { signed?: boolean } = {}): string {
  if (!Number.isFinite(n)) return '—';
  const s = `${fmtNum(n, { compact: true })} gp`;
  return opts.signed && n > 0 ? `+${s}` : s;
}

/** Per-hour value: "45.2k/h". */
export function fmtRate(n: number): string {
  return Number.isFinite(n) ? `${fmtNum(n, { compact: true })}/h` : '—';
}

/** Fraction 0.123 -> "12.3%". */
export function fmtPct(frac: number, digits = 1): string {
  if (!Number.isFinite(frac)) return '—';
  return `${(frac * 100).toFixed(digits).replace(/\.0+$/, '')}%`;
}

/** Signed percent change from a percent value: 3.59 -> "+3.6%". */
export function fmtDeltaPct(pct: number, digits = 1): string {
  if (!Number.isFinite(pct)) return '—';
  const s = pct.toFixed(digits).replace(/\.0+$/, '');
  return pct > 0 ? `+${s}%` : `${s}%`;
}

/** Duration: "45 s", "12 min", "3 h 20 min", "2 d 4 h". Infinity -> "∞". */
export function fmtDur(ms: number): string {
  if (ms === Infinity) return '∞';
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** Hours as a duration. */
export const fmtHours = (h: number) => fmtDur(h * 3_600_000);

/** Clock time for a timestamp: today -> "14:32", otherwise "Tue 14:32" / "12 Dec 14:32". */
export function fmtClock(ts: number, now = Date.now()): string {
  if (!Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const days = Math.abs(ts - now) / 86_400_000;
  if (new Date(now).toDateString() === d.toDateString()) return time;
  if (days < 6) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}
