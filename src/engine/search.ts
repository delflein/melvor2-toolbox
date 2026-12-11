/**
 * Global search (SPEC -> Search). Pure: an index over all game items and all action rows of every skill with a rate
 * engine, built once per RateContext, plus a scorer. Facts only; no verdicts.
 *
 * Matching: case-insensitive; every whitespace-separated query word must match. A word that starts a word of the name
 * beats a plain substring. Owned items / unlocked actions rank above others at equal quality, shorter names first.
 */
import type { ActionRate } from './types.ts';
import { getBankIndex } from './bank.ts';
import { skillName, type RateContext } from './rates/common.ts';

export interface SearchEntry {
  kind: 'item' | 'action';
  id: string;
  /** Actions only. */
  skillId?: string;
  name: string;
  icon?: string;
  /** Muted hint: "Smithing · lvl 30" / "owned 1,240" / "". */
  hint: string;
  /** Items: owned quantity (0 when none). */
  owned?: number;
  /** Actions: unlocked for this player. */
  unlocked?: boolean;
  lower: string;
}

export interface SearchResult extends Omit<SearchEntry, 'lower'> {
  score: number;
}

export interface SearchIndex {
  entries: SearchEntry[];
}

const cache = new WeakMap<RateContext, SearchIndex>();

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const words = (q: string) => norm(q).split(' ').filter(Boolean);
const fmtQty = (n: number) => Math.round(n).toLocaleString('en-US');

export function buildSearchIndex(rc: RateContext): SearchIndex {
  const hit = cache.get(rc);
  if (hit) return hit;
  const entries: SearchEntry[] = [];
  const totals = rc.player.bank.totals;
  for (const it of rc.data.items) {
    if (!it.name) continue;
    const owned = totals[it.id] ?? 0;
    entries.push({
      kind: 'item',
      id: it.id,
      name: it.name,
      icon: it.icon,
      hint: owned > 0 ? `owned ${fmtQty(owned)}` : '',
      owned,
      lower: norm(it.name),
    });
  }
  for (const row of getBankIndex(rc).rows) {
    entries.push({
      kind: 'action',
      id: row.actionId,
      skillId: row.skill,
      name: row.name,
      icon: row.icon,
      hint: `${skillName(rc.ix, row.skill)} · lvl ${row.levelRequired}`,
      unlocked: row.unlocked,
      lower: norm(row.name),
    });
  }
  const idx = { entries };
  cache.set(rc, idx);
  return idx;
}

/** 0 = no match; 2 = every word starts a word of the text; 1 = all words found as substrings. */
function matchQuality(lower: string, qWords: string[]): number {
  let q = 2;
  for (const w of qWords) {
    const i = lower.indexOf(w);
    if (i < 0) return 0;
    if (!(i === 0 || lower.charCodeAt(i - 1) === 32 || lower.includes(` ${w}`))) q = 1;
  }
  return q;
}

export function search(index: SearchIndex, query: string, opts: { limit?: number } = {}): SearchResult[] {
  const qWords = words(query);
  if (qWords.length === 0) return [];
  const full = qWords.join(' ');
  const limit = opts.limit ?? 12;
  const scored: SearchResult[] = [];
  for (const e of index.entries) {
    const mq = matchQuality(e.lower, qWords);
    if (!mq) continue;
    const exact = e.lower === full;
    const tier = exact ? 4 : e.lower.startsWith(full) ? 3.5 : mq === 2 ? 3 : 2;
    const good = e.kind === 'item' ? (e.owned ?? 0) > 0 : !!e.unlocked;
    const score = tier * 1000 + (good ? 100 : 0) + (exact && e.kind === 'item' ? 150 : 0) - Math.min(e.lower.length, 99);
    const { lower: _l, ...rest } = e;
    scored.push({ ...rest, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

/** Skill-page filter: all words must match the row name, any input name or any output name (substring). */
export function rowMatches(row: ActionRate, query: string, itemName: (id: string) => string): boolean {
  const qWords = words(query);
  if (qWords.length === 0) return true;
  const hay = [row.name, ...row.inputsPerAction.map((a) => itemName(a.item)), ...row.outputsPerAction.map((a) => itemName(a.item))].map((s) => s.toLowerCase());
  return qWords.every((w) => hay.some((h) => h.includes(w)));
}
