/**
 * Shareable player summary (SPEC -> Friends). A small derived view of a PlayerState that fits in a URL:
 * `encodeSummary` -> JSON with short keys -> deflate-raw -> base64url; `decodeSummary` validates and expands it.
 */
import type { GameData } from '../data/types.ts';
import type { PlayerState } from '../model/player.ts';
import { bankOverview } from './bank.ts';
import { computeSkillRates } from './rates/index.ts';
import type { RateContext } from './rates/common.ts';
import { skillGrid } from './skill-grid.ts';
import { playerCombatLevel } from './upgrades.ts';

export const SUMMARY_VERSION = 1;

export interface SkillSummary {
  /** Skill id without the "MelvorBase:" namespace prefix. */
  id: string;
  name: string;
  xp: number;
  level: number;
  /** Mastery Guild points / total (absent for skills without a guild). */
  masteryPoints?: number;
  masteryTotal?: number;
  rank?: string;
  /** Best unlocked action by xp/h (absent without a rate context or for unsupported skills). */
  best?: { name: string; xpPerHour: number };
  /** Equipped toolbelt item names. */
  belt?: string[];
}

export interface PlayerSummary {
  v: number;
  name: string;
  mode: string;
  /** Save timestamp, unix ms. */
  ts: number;
  totalLevel: number;
  gold: number;
  /** Gold + item sell values (absent without a rate context). */
  bankValue?: number;
  combatLevel: number;
  pets: number;
  skills: SkillSummary[];
}

const PREFIX = 'MelvorBase:';
const short = (id: string) => (id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id);

export function summarize(data: GameData, player: PlayerState, rc?: RateContext): PlayerSummary {
  const items = new Map(data.items.map((i) => [i.id, i.name]));
  const tiles = skillGrid(data, player);
  const skills: SkillSummary[] = tiles.map((t) => {
    const s: SkillSummary = { id: short(t.id), name: t.name, xp: Math.round(t.xp), level: t.level };
    if (t.mastery) {
      s.masteryPoints = t.mastery.points;
      s.masteryTotal = t.mastery.totalPoints;
      if (t.mastery.rankName) s.rank = t.mastery.rankName;
    }
    if (rc) {
      const rows = computeSkillRates(rc, t.id).rows.filter((r) => r.unlocked && r.xpPerHour > 0);
      let best = rows[0];
      for (const r of rows) if (r.xpPerHour > best!.xpPerHour) best = r;
      if (best) s.best = { name: best.name, xpPerHour: Math.round(best.xpPerHour) };
    }
    const belt = Object.values(player.toolbelt[t.id] ?? {}).map((e) => items.get(e.item) ?? short(e.item));
    if (belt.length) s.belt = belt;
    return s;
  });
  const out: PlayerSummary = {
    v: SUMMARY_VERSION,
    name: player.meta.characterName,
    mode: player.meta.gamemode,
    ts: player.meta.timestamp,
    totalLevel: player.meta.totalLevel,
    gold: Math.round(player.gold),
    combatLevel: playerCombatLevel(player),
    pets: Object.values(player.pets).filter(Boolean).length,
    skills,
  };
  if (rc) out.bankValue = Math.round(bankOverview(rc).totalValue);
  return out;
}

// ---------------------------------------------------------------- wire format (short keys)

type Wire = {
  v: number; n: string; m: string; t: number; l: number; g: number; b?: number; c: number; p: number;
  s: [string, string, number, number, number?, number?, string?, string?, number?, string[]?][];
};

function toWire(s: PlayerSummary): Wire {
  return {
    v: s.v, n: s.name, m: s.mode, t: s.ts, l: s.totalLevel, g: s.gold, ...(s.bankValue != null ? { b: s.bankValue } : {}), c: s.combatLevel, p: s.pets,
    s: s.skills.map((k) => {
      const a: Wire['s'][number] = [k.id, k.name, k.xp, k.level, k.masteryPoints, k.masteryTotal, k.rank, k.best?.name, k.best?.xpPerHour, k.belt];
      while (a.length > 4 && a[a.length - 1] === undefined) a.pop();
      return a;
    }),
  };
}

const isStr = (x: unknown): x is string => typeof x === 'string';
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const bad = (why: string): never => { throw new Error(`Invalid snapshot link: ${why}`); };

function fromWire(w: unknown): PlayerSummary {
  if (!w || typeof w !== 'object') return bad('not an object');
  const o = w as Record<string, unknown>;
  if (o.v !== SUMMARY_VERSION) return bad(`unsupported version ${String(o.v)}`);
  if (!isStr(o.n) || !isStr(o.m) || !isNum(o.t) || !isNum(o.l) || !isNum(o.g) || !isNum(o.c) || !isNum(o.p) || !Array.isArray(o.s)) return bad('missing fields');
  if (o.b !== undefined && !isNum(o.b)) return bad('bad bank value');
  const skills = o.s.map((row: unknown): SkillSummary => {
    if (!Array.isArray(row) || !isStr(row[0]) || !isStr(row[1]) || !isNum(row[2]) || !isNum(row[3])) return bad('bad skill row');
    const r = row as unknown[];
    const k: SkillSummary = { id: r[0] as string, name: r[1] as string, xp: r[2] as number, level: r[3] as number };
    if (r[4] != null) {
      if (!isNum(r[4]) || !isNum(r[5])) return bad('bad mastery');
      k.masteryPoints = r[4]; k.masteryTotal = r[5];
    }
    if (r[6] != null) k.rank = String(r[6]);
    if (r[7] != null) {
      if (!isNum(r[8])) return bad('bad best row');
      k.best = { name: String(r[7]), xpPerHour: r[8] };
    }
    if (r[9] != null) {
      if (!Array.isArray(r[9]) || !r[9].every(isStr)) return bad('bad toolbelt');
      k.belt = r[9];
    }
    return k;
  });
  const out: PlayerSummary = { v: o.v, name: o.n, mode: o.m, ts: o.t, totalLevel: o.l, gold: o.g, combatLevel: o.c, pets: o.p, skills };
  if (o.b !== undefined) out.bankValue = o.b;
  return out;
}

// ---------------------------------------------------------------- codec

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  void w.write(bytes as unknown as BufferSource).catch(() => {});
  void w.close().catch(() => {});
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

function toB64Url(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(str: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return bad('not a valid link payload');
  const s = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function encodeSummary(s: PlayerSummary): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(toWire(s)));
  return toB64Url(await pipe(json, new CompressionStream('deflate-raw')));
}

export async function decodeSummary(str: string): Promise<PlayerSummary> {
  let json: string;
  try {
    const raw = await pipe(fromB64Url(str.trim()), new DecompressionStream('deflate-raw'));
    json = new TextDecoder().decode(raw);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Invalid snapshot link')) throw e;
    return bad('could not unpack the data');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return bad('unreadable content'); }
  return fromWire(parsed);
}
