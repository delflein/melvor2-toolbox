/**
 * Dashboard current-action forecast: for each action running in the save, when its inputs run out and the expected
 * result by then, relative to the wall clock `now`. Expected values; rates come from the rate engines (ActionRate).
 */
import type { ActiveActionState } from '../model/player.ts';
import { xpForLevel, levelFromXp } from '../game/experience.ts';
import { SKILL_LEVEL_CAP } from '../game/experience.ts';
import { computeSkillRates } from './rates/index.ts';
import { HOUR_MS, itemName, sellValue, skillName, type RateContext } from './rates/common.ts';
import type { ActionRate } from './types.ts';

export interface InputStock {
  item: string;
  name: string;
  icon?: string;
  /** Quantity in the bank at save time. */
  stock: number;
  /** Expected consumption per hour while the action runs. */
  perHour: number;
  /** How long the stock lasts for this input alone (ms; Infinity when it is not consumed). */
  lastsMs: number;
  /** Same in hours. */
  lastsHours: number;
  /** True for the input that runs out first. */
  limiting: boolean;
}

export interface ItemTotal { item: string; name: string; icon?: string; quantity: number; gp: number }

export interface LevelUp {
  skill: string;
  skillName: string;
  /** The level reached (capped at 99). */
  level: number;
  /** Expected time after the save at which this level is reached (ms). */
  atMs: number;
}

export interface ForecastResult {
  /** Duration after the save this result covers (ms). */
  durationMs: number;
  xp: { skill: string; skillName: string; xp: number; levelBefore: number; levelAfter: number }[];
  levelUps: LevelUp[];
  produced: ItemTotal[];
  consumed: ItemTotal[];
  /** Currency spent (currency id -> amount). */
  currencySpent: Record<string, number>;
  actions: number;
}

export type ForecastStatus =
  /** Inputs last past `now`: still running as far as the save can tell. */
  | 'running'
  /** The inputs ran out before `now`. */
  | 'likely-stopped'
  /** The action needs no inputs, so it never runs out by itself; the save may still be stale. */
  | 'indefinite';

export interface ActionForecast {
  skill: string;
  skillName: string;
  /** Action (recipe / target) name and icon from the matching rate row. */
  actionId: string | null;
  actionName: string;
  icon?: string;
  /** Null when no rate row matched (then only the notes are filled). */
  rate: ActionRate | null;
  xpPerHour: number;
  otherXpPerHour: { skill: string; skillName: string; xpPerHour: number }[];
  actionsPerHour: number;
  /** Run-out measured from the save time (ms; Infinity without inputs). */
  runsForMs: number;
  /** Absolute run-out time (unix ms; Infinity without inputs). */
  runsOutAt: number;
  /** Input (or currency id) that runs out first. */
  limitingInput: string | null;
  inputs: InputStock[];
  /** Expected result from the save until the run-out (or `horizonMs` when nothing runs out). */
  byRunout: ForecastResult;
  /** Expected result from the save until `now`, capped at the run-out. */
  sinceSave: ForecastResult;
  /** Wall clock the staleness was computed against. */
  now: number;
  saveTimestamp: number;
  /** now - save time. */
  ageMs: number;
  status: ForecastStatus;
  /** Set when status is likely-stopped: save time + run-out. */
  stoppedAt?: number;
  /** now - stoppedAt (> 0 when stopped). */
  stoppedAgoMs?: number;
  /** Remaining time from `now` while running (Infinity when indefinite). */
  remainingMs: number;
  /** Ready-to-show sentence, e.g. "likely stopped ~31 h ago" / "running, ~2 h 10 min left". */
  statusText: string;
  /** Steps left in the current craft when the save knows it (artisan). */
  stepsRemaining?: number;
  notes: string[];
}

export interface Forecast {
  actions: ActionForecast[];
  /** Why the list is empty (null when there are actions). */
  emptyReason: string | null;
}

export interface ForecastOptions {
  /** Wall clock in unix ms (default Date.now()). */
  now?: number;
  /** Result window for actions without inputs (default 8 h). */
  horizonMs?: number;
}

/** "31 h", "2 d 3 h", "12 min", "45 s". */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms)) return 'no limit';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 90) return `${min} min`;
  const h = Math.round(ms / HOUR_MS);
  if (h < 48) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h - d * 24} h`;
}

const NO_ACTION_REASON = 'Save string has no running action — import the .sav (drag & drop, or the desktop app)';

function findRow(rows: ActionRate[], a: ActiveActionState): ActionRate | undefined {
  const keys = [a.recipe, a.path, a.location].filter((k): k is string => typeof k === 'string' && k !== '');
  for (const k of keys) {
    const row = rows.find((r) => r.actionId === k);
    if (row) return row;
  }
  return undefined;
}

export function forecastActions(rc: RateContext, opts: ForecastOptions = {}): Forecast {
  const now = opts.now ?? Date.now();
  const horizonMs = opts.horizonMs ?? 8 * HOUR_MS;
  const active = rc.player.activeActions;
  if (!active.length) return { actions: [], emptyReason: NO_ACTION_REASON };
  const rates = new Map<string, ReturnType<typeof computeSkillRates>>();
  const actions = active.map((a) => {
    let sr = rates.get(a.skill);
    if (!sr) rates.set(a.skill, (sr = computeSkillRates(rc, a.skill)));
    return forecastOne(rc, a, findRow(sr.rows, a), sr.unsupported, now, horizonMs);
  });
  return { actions, emptyReason: null };
}

function forecastOne(rc: RateContext, a: ActiveActionState, row: ActionRate | undefined, unsupported: string | undefined, now: number, horizonMs: number): ActionForecast {
  const { ix, player } = rc;
  const saveTimestamp = player.meta.timestamp;
  const ageMs = now - saveTimestamp;
  const sName = skillName(ix, a.skill);
  const notes: string[] = [];
  const empty: ForecastResult = { durationMs: 0, xp: [], levelUps: [], produced: [], consumed: [], currencySpent: {}, actions: 0 };
  if (!row) {
    notes.push(unsupported ?? `No rate row matches ${a.recipe ?? 'the running action'}; no forecast possible.`);
    return {
      skill: a.skill, skillName: sName, actionId: a.recipe, actionName: a.recipe ? String(a.recipe).replace(/^.*:/, '') : sName,
      rate: null, xpPerHour: 0, otherXpPerHour: [], actionsPerHour: 0, runsForMs: Infinity, runsOutAt: Infinity,
      limitingInput: null, inputs: [], byRunout: empty, sinceSave: empty, now, saveTimestamp, ageMs, status: 'indefinite',
      remainingMs: Infinity, statusText: 'no forecast available', notes,
    };
  }

  // Run-out: bank stock vs expected consumption per hour; gold/currency costs limit too.
  const perHour = row.actionsPerHour;
  const inputs: InputStock[] = row.inputsPerAction.filter((i) => i.quantity > 0).map((i) => {
    const stock = player.bank.totals[i.item] ?? 0;
    const ph = i.quantity * perHour;
    const lastsHours = ph > 0 ? stock / ph : Infinity;
    return { item: i.item, name: itemName(ix, i.item), icon: ix.items.get(i.item)?.icon, stock, perHour: ph, lastsMs: lastsHours * HOUR_MS, lastsHours, limiting: false };
  });
  let runsForMs = Infinity;
  let limitingInput: string | null = null;
  for (const i of inputs) if (i.lastsMs < runsForMs) { runsForMs = i.lastsMs; limitingInput = i.item; }
  for (const [cur, cost] of Object.entries(row.currencyCostPerAction ?? {})) {
    if (cost <= 0) continue;
    const have = cur === 'MelvorBase:GoldPieces' ? player.gold : player.currencies[cur] ?? 0;
    const ms = perHour > 0 ? (have / (cost * perHour)) * HOUR_MS : Infinity;
    if (ms < runsForMs) { runsForMs = ms; limitingInput = cur; }
  }
  for (const i of inputs) i.limiting = i.item === limitingInput;

  const resultAt = (ms: number): ForecastResult => buildResult(rc, row, ms, perHour);
  const byRunout = resultAt(Number.isFinite(runsForMs) ? runsForMs : horizonMs);
  const sinceSave = resultAt(Math.max(0, Math.min(ageMs, runsForMs)));

  let status: ForecastStatus;
  let stoppedAt: number | undefined;
  let stoppedAgoMs: number | undefined;
  let remainingMs = Infinity;
  let statusText: string;
  if (!Number.isFinite(runsForMs)) {
    status = 'indefinite';
    statusText = 'needs no inputs, runs until stopped';
  } else if (ageMs > runsForMs) {
    status = 'likely-stopped';
    stoppedAt = saveTimestamp + runsForMs;
    stoppedAgoMs = now - stoppedAt;
    statusText = `likely stopped ~${fmtDuration(stoppedAgoMs)} ago`;
  } else {
    status = 'running';
    remainingMs = runsForMs - ageMs;
    statusText = `running, ~${fmtDuration(remainingMs)} left`;
  }

  if (a.stepsRemaining != null) {
    notes.push('The craft already in progress (partial steps and timer) is ignored; the effect is at most one craft.');
  } else {
    notes.push('Partial progress of the current action is ignored.');
  }
  if (a.bottlesRemaining != null) notes.push('Bottles left in the current brew are ignored.');
  if (row.notes) notes.push(...row.notes);

  return {
    skill: a.skill, skillName: sName, actionId: row.actionId, actionName: row.name, icon: row.icon, rate: row,
    xpPerHour: row.xpPerHour,
    otherXpPerHour: (row.otherXpPerHour ?? []).map((o) => ({ skill: o.skill, skillName: skillName(ix, o.skill), xpPerHour: o.xpPerHour })),
    actionsPerHour: perHour,
    runsForMs, runsOutAt: Number.isFinite(runsForMs) ? saveTimestamp + runsForMs : Infinity,
    limitingInput, inputs, byRunout, sinceSave, now, saveTimestamp, ageMs, status, stoppedAt, stoppedAgoMs, remainingMs, statusText,
    stepsRemaining: a.stepsRemaining, notes,
  };
}

function buildResult(rc: RateContext, row: ActionRate, ms: number, perHour: number): ForecastResult {
  const { ix, player } = rc;
  const actions = (ms / HOUR_MS) * perHour;
  const totals = (list: readonly { item: string; quantity: number }[]): ItemTotal[] =>
    list.filter((x) => x.quantity > 0).map((x) => ({
      item: x.item, name: itemName(ix, x.item), icon: ix.items.get(x.item)?.icon,
      quantity: x.quantity * actions, gp: x.quantity * actions * sellValue(ix, x.item),
    }));
  const gains: { skill: string; perHour: number }[] = [{ skill: row.skill, perHour: row.xpPerHour }];
  for (const o of row.otherXpPerHour ?? []) gains.push({ skill: o.skill, perHour: o.xpPerHour });
  const xp: ForecastResult['xp'] = [];
  const levelUps: LevelUp[] = [];
  for (const g of gains) {
    const have = player.skills[g.skill]?.xp ?? 0;
    const gained = (ms / HOUR_MS) * g.perHour;
    const before = levelFromXp(have, SKILL_LEVEL_CAP);
    const after = levelFromXp(have + gained, SKILL_LEVEL_CAP);
    xp.push({ skill: g.skill, skillName: skillName(ix, g.skill), xp: gained, levelBefore: before, levelAfter: after });
    for (let l = before + 1; l <= after; l++) {
      levelUps.push({ skill: g.skill, skillName: skillName(ix, g.skill), level: l, atMs: ((xpForLevel(l) - have) / g.perHour) * HOUR_MS });
    }
  }
  levelUps.sort((a, b) => a.atMs - b.atMs);
  const currencySpent: Record<string, number> = {};
  for (const [c, v] of Object.entries(row.currencyCostPerAction ?? {})) currencySpent[c] = v * actions;
  return { durationMs: ms, xp, levelUps, produced: totals(row.outputsPerAction), consumed: totals(row.inputsPerAction), currencySpent, actions };
}
