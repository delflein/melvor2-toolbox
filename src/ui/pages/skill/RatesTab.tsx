/** XP and Gold tabs: sortable action table, bank filter, inline row detail. */
import { useEffect, useMemo } from 'preact/hooks';
import type { ActionRate, SkillRates } from '../../../engine/types.ts';
import type { RateContext } from '../../../engine/rates/index.ts';
import { fmtDur, fmtGp, fmtNum, fmtRate } from '../../format.ts';
import { Empty, Toggle } from '../../components/kit.tsx';
import { Icon } from '../../components/Icon.tsx';
import { rowMatches } from '../../../engine/search.ts';
import { RowDetail } from './RowDetail.tsx';
import './skill.css';
import { useViewState } from '../../state/viewState.ts';
import { pickMethod } from '../../../engine/rates/methods.ts';
import { huntPlan, type HuntPlan } from '../../../engine/hunt-time.ts';
import { HuntingDetail } from './hunting/HuntingDetail.tsx';
import { HuntMaterials } from './hunting/HuntMaterials.tsx';

export type RatesMode = 'xp' | 'gold';
export type SortKey = 'name' | 'main' | 'actions' | 'runs' | 'total' | 'method' | 'journal' | 'hunt' | 'time';
export interface SortState { key: SortKey; dir: 1 | -1 }

/** A table row; `hunt` is set while the hunting time is included. */
type RowExtra = ActionRate & { hunt?: HuntPlan };

const LOCKED_SHOWN = 3;
/** The skill whose materials mostly come from hunting. */
const BEASTCRAFTING = 'MelvorBase:Beastcrafting';
const DEFAULT_CRAFTS = 100;

const mainOf = (r: RowExtra, mode: RatesMode) => (mode === 'xp' ? (r.hunt ?? r).xpPerHour : (r.hunt ?? r).netGpPerHour);
const totalOf = (r: ActionRate, mode: RatesMode) => (mode === 'xp' ? r.bank.totalXp : r.bank.totalOutputGp);

function sortValue(r: RowExtra, key: SortKey, mode: RatesMode): number | string {
  switch (key) {
    case 'name': return r.name;
    case 'main': return mainOf(r, mode);
    case 'actions': return r.actionsPerHour;
    case 'runs': return r.bank.canMake ? r.bank.runsForMs : -1;
    case 'total': return r.bank.canMake ? totalOf(r, mode) : -1;
    case 'method': return r.method?.label ?? '';
    case 'journal': return r.journal?.level ?? 0;
    case 'hunt': return r.hunt?.huntMs ?? 0;
    case 'time': return r.hunt?.totalMs ?? 0;
  }
}

export function sortRows(rows: RowExtra[], s: SortState, mode: RatesMode): RowExtra[] {
  return [...rows].sort((a, b) => {
    // Recipes whose animal cannot be hunted yet stay below the ones that can be done now.
    const locked = Number(!!a.hunt?.blocked) - Number(!!b.hunt?.blocked);
    if (locked) return locked;
    const x = sortValue(a, s.key, mode);
    const y = sortValue(b, s.key, mode);
    const c = typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y)) : x === y ? 0 : x < y ? -1 : 1;
    return c * s.dir || a.name.localeCompare(b.name);
  });
}

export function RatesTab(props: {
  rc: RateContext;
  skillId: string;
  rates: SkillRates;
  mode: RatesMode;
  initialBankOnly?: boolean;
  initialSelected?: string | null;
  initialSort?: SortState;
  initialHunt?: boolean;
  /** From the route: select this row, open its detail and scroll it into view (shown even when locked). */
  actionId?: string;
  /** Search query (owned by the skill page so it survives XP/Gold switches). */
  query?: string;
  onQuery?: (q: string) => void;
}) {
  const { rc, mode } = props;
  const query = (props.query ?? '').trim();
  const itemName = (id: string) => rc.ix.items.get(id)?.name ?? id.replace(/^.*:/, '');
  const vk = `skill:${props.rates.skill}`;
  const [bankOnly, setBankOnly] = useViewState(`${vk}:bankOnly`, false, props.initialBankOnly);
  const [selected, setSelected] = useViewState<string | null>(`${vk}:selected`, null, props.initialSelected ?? props.actionId);
  const [sortState, setSort] = useViewState<SortState>(`${vk}:${mode}:sort`, { key: 'main', dir: -1 }, props.initialSort);
  const canHunt = props.rates.skill === BEASTCRAFTING;
  const [huntOn, setHunt] = useViewState(`${vk}:hunt`, false, props.initialHunt);
  const [crafts, setCrafts] = useViewState(`${vk}:huntCrafts`, DEFAULT_CRAFTS);
  const hunt = canHunt && huntOn && !bankOnly;
  // Rows with a choice (which trap) are computed for what this tab ranks by; with the bank filter only for what is owned.
  const rates = useMemo<{ skill: string; rows: RowExtra[] }>(() => ({
    skill: props.rates.skill,
    rows: props.rates.rows.map((r) => {
      const row = pickMethod(r, mode, bankOnly);
      return hunt ? { ...row, hunt: huntPlan(rc, row, crafts) } : row;
    }),
  }), [props.rates, mode, bankOnly, hunt, crafts, rc]);
  const hasMethods = rates.rows.some((r) => r.methods);

  useEffect(() => {
    if (!props.actionId) return;
    setSelected(props.actionId);
    if (typeof document === 'undefined') return;
    const t = setTimeout(() => document.getElementById(`skillrow-${props.actionId}`)?.scrollIntoView({ block: 'center' }), 0);
    return () => clearTimeout(t);
  }, [props.actionId, props.rates]);

  const { unlocked, locked } = useMemo(() => {
    const hits = query ? rates.rows.filter((r) => rowMatches(r, query, itemName)) : rates.rows;
    const un = hits.filter((r) => r.unlocked);
    let lk = hits.filter((r) => !r.unlocked).sort((a, b) => a.levelRequired - b.levelRequired);
    if (!query) {
      const target = props.actionId;
      const first = lk.slice(0, LOCKED_SHOWN);
      const extra = target && !first.some((r) => r.actionId === target) ? lk.find((r) => r.actionId === target) : undefined;
      lk = extra ? [...first, extra].sort((a, b) => a.levelRequired - b.levelRequired) : first;
    }
    return { unlocked: un, locked: lk };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rates, query, props.actionId, rc]);

  const mainLabel = mode === 'xp' ? 'XP/h' : 'Net gold/h';
  const totalLabel = mode === 'xp' ? 'Total XP' : 'Total gold (all sold)';
  type Col = { key: SortKey; label: string; num: boolean; title?: string };
  const name: Col = { key: 'name', label: 'Action', num: false };
  const main: Col = { key: 'main', label: mainLabel, num: true, title: 'Expected, with your current modifiers' };
  const runs: Col = { key: 'runs', label: 'Runs for', num: true, title: 'How long the bank sustains this action (thieving: until the expected first death)' };
  const how: Col[] = hasMethods
    ? [
        { key: 'method', label: 'Method', num: false, title: `The ${bankOnly ? 'owned' : 'usable'} trap with the most ${mode === 'xp' ? 'XP' : 'gold'} per hour, or trapless` },
        { key: 'journal', label: 'Journal', num: true, title: 'Journal level of the animal (max 25)' },
      ]
    : [];
  const cols: Col[] = hunt
    ? [
        name,
        { ...main, title: `Crafting and hunting together, for ${crafts} crafts` },
        { key: 'hunt', label: 'Hunting', num: true, title: 'Time to hunt what the bank lacks' },
        { key: 'time', label: 'Total time', num: true, title: 'Hunting, tanning and crafting' },
      ]
    : bankOnly
      ? [name, ...how, runs, main, { key: 'total', label: totalLabel, num: true, title: 'Until the bank runs out' }]
      : [name, ...how, main, { key: 'actions', label: hasMethods ? 'Catches/h' : 'Crafts/h', num: true }, runs];
  // A remembered sort may belong to a column that is not shown right now.
  const sort: SortState = cols.some((c) => c.key === sortState.key) ? sortState : { key: 'main', dir: -1 };

  const shown = useMemo(() => {
    const base = bankOnly ? unlocked.filter((r) => r.bank.canMake) : unlocked;
    return sortRows(base, sort, mode);
  }, [unlocked, bankOnly, sort.key, sort.dir, mode]);
  const lockedShown = bankOnly ? [] : locked;

  const click = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === 'name' ? 1 : -1 }));

  const cell = (r: RowExtra, key: SortKey, locked: boolean) => {
    switch (key) {
      case 'main': return fmtRate(mainOf(r, mode));
      case 'journal': return r.journal ? String(r.journal.level) : '';
      case 'hunt': return r.hunt && r.hunt.huntMs > 0 ? fmtDur(r.hunt.huntMs) : '—';
      case 'time': return r.hunt ? fmtDur(r.hunt.totalMs) : '';
      case 'actions': return fmtNum(r.actionsPerHour, { compact: true });
      case 'runs': return !locked && r.bank.canMake ? fmtDur(r.bank.runsForMs) : '—';
      case 'total': return !locked && r.bank.canMake ? (mode === 'xp' ? fmtNum(r.bank.totalXp, { compact: true }) : fmtGp(r.bank.totalOutputGp)) : '—';
      default: return '';
    }
  };

  const renderRow = (r: RowExtra, isLocked: boolean) => {
    const open = selected === r.actionId;
    return [
      <tr
        key={r.actionId}
        id={`skillrow-${r.actionId}`}
        class={`clickable${isLocked ? ' locked' : ''}${open ? ' selected' : ''}`}
        aria-expanded={open}
        onClick={() => setSelected(open ? null : r.actionId)}
      >
        {cols.map((c) =>
          c.key === 'name' ? (
            <td key="name">
              <span class="skillpage-action">
                <Icon res={r.icon} label={r.name} size={22} />
                <span>
                  {r.name}
                  {isLocked && (
                    <span class="skillpage-sub-line">{r.lockedReason ?? `Requires level ${r.levelRequired}`}</span>
                  )}
                  {!isLocked && r.hunt?.blocked && <span class="skillpage-sub-line">{r.hunt.blocked}</span>}
                </span>
              </span>
            </td>
          ) : c.key === 'method' ? (
            <td key="method">{r.method?.label}</td>
          ) : (
            <td key={c.key} class="num">{cell(r, c.key, isLocked)}</td>
          ),
        )}
      </tr>,
      open && (
        <tr key={`${r.actionId}#detail`} class="skillpage-detail">
          <td colSpan={cols.length}><RowDetail rc={rc} skillId={props.skillId} row={r}>
            {r.methods && <HuntingDetail rc={rc} row={r} />}
            {canHunt && <HuntMaterials rc={rc} plan={r.hunt ?? huntPlan(rc, r, crafts)} />}
          </RowDetail></td>
        </tr>
      ),
    ];
  };

  return (
    <div>
      <div class="skillpage-bar">
        <Toggle checked={bankOnly} onChange={(v) => { setBankOnly(v); if (v) setHunt(false); }}>Only what my bank can make</Toggle>
        {canHunt && (
          <span class="skillpage-hunt">
            <Toggle checked={hunt} onChange={(v) => { setHunt(v); if (v) setBankOnly(false); }} title="Uses the bank first and hunts the rest. Missing bars, gems and the like are not timed.">
              Include hunting time
            </Toggle>
            {hunt && (
              <label>
                for{' '}
                <input
                  type="number" min={1} max={100000} value={crafts} aria-label="Number of crafts"
                  onChange={(e) => {
                    const v = Math.floor(Number((e.target as HTMLInputElement).value));
                    if (v >= 1) setCrafts(Math.min(v, 100000));
                  }}
                />{' '}
                crafts
              </label>
            )}
          </span>
        )}
        <input
          class="skillpage-search"
          type="search"
          placeholder="Filter by name, input or output"
          aria-label="Filter actions"
          value={props.query ?? ''}
          onInput={(e) => props.onQuery?.((e.target as HTMLInputElement).value)}
        />
        <span class="muted">{hunt ? 'Uses the bank first, hunts what is missing' : mode === 'xp' ? 'Expected XP with your current bonuses' : 'Gathering: output value. Crafting: output minus input value.'}</span>
      </div>
      {shown.length === 0 && lockedShown.length === 0 ? (
        <Empty>{query ? `No actions match "${query}".` : bankOnly ? 'Nothing here can be made from your bank right now.' : 'No actions for this skill.'}</Empty>
      ) : (
        <table class="data skillpage-table">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} class={`sortable${c.num ? ' num' : ''}`} title={c.title} onClick={() => click(c.key)}>
                  {c.label}
                  {sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => renderRow(r, false))}
            {bankOnly && shown.length === 0 && (
              <tr><td colSpan={cols.length} class="muted">No unlocked action can be made from the bank.</td></tr>
            )}
            {lockedShown.map((r) => renderRow(r, true))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Display name of a currency id: the item name when the data has one, else a humanised id ("Gold"). */

