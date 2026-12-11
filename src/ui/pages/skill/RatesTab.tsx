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

export type RatesMode = 'xp' | 'gold';
export type SortKey = 'name' | 'main' | 'actions' | 'runs' | 'total';
export interface SortState { key: SortKey; dir: 1 | -1 }

type RowExtra = ActionRate;

const LOCKED_SHOWN = 3;

const mainOf = (r: ActionRate, mode: RatesMode) => (mode === 'xp' ? r.xpPerHour : r.netGpPerHour);
const totalOf = (r: ActionRate, mode: RatesMode) => (mode === 'xp' ? r.bank.totalXp : r.bank.totalOutputGp);

function sortValue(r: ActionRate, key: SortKey, mode: RatesMode): number | string {
  switch (key) {
    case 'name': return r.name;
    case 'main': return mainOf(r, mode);
    case 'actions': return r.actionsPerHour;
    case 'runs': return r.bank.canMake ? r.bank.runsForMs : -1;
    case 'total': return r.bank.canMake ? totalOf(r, mode) : -1;
  }
}

export function sortRows(rows: ActionRate[], s: SortState, mode: RatesMode): ActionRate[] {
  return [...rows].sort((a, b) => {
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
  /** From the route: select this row, open its detail and scroll it into view (shown even when locked). */
  actionId?: string;
  /** Search query (owned by the skill page so it survives XP/Gold switches). */
  query?: string;
  onQuery?: (q: string) => void;
}) {
  const { rc, rates, mode } = props;
  const query = (props.query ?? '').trim();
  const itemName = (id: string) => rc.ix.items.get(id)?.name ?? id.replace(/^.*:/, '');
  const vk = `skill:${rates.skill}`;
  const [bankOnly, setBankOnly] = useViewState(`${vk}:bankOnly`, false, props.initialBankOnly);
  const [selected, setSelected] = useViewState<string | null>(`${vk}:selected`, null, props.initialSelected ?? props.actionId);
  const [sort, setSort] = useViewState<SortState>(`${vk}:${mode}:sort`, { key: 'main', dir: -1 }, props.initialSort);

  useEffect(() => {
    if (!props.actionId) return;
    setSelected(props.actionId);
    if (typeof document === 'undefined') return;
    const t = setTimeout(() => document.getElementById(`skillrow-${props.actionId}`)?.scrollIntoView({ block: 'center' }), 0);
    return () => clearTimeout(t);
  }, [props.actionId, rates]);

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

  const shown = useMemo(() => {
    const base = bankOnly ? unlocked.filter((r) => r.bank.canMake) : unlocked;
    return sortRows(base, sort, mode);
  }, [unlocked, bankOnly, sort, mode]);
  const lockedShown = bankOnly ? [] : locked;

  const mainLabel = mode === 'xp' ? 'XP/h' : 'Net gold/h';
  const totalLabel = mode === 'xp' ? 'Total XP' : 'Total gold (all sold)';
  const cols: { key: SortKey; label: string; num: boolean; title?: string }[] = bankOnly
    ? [
        { key: 'name', label: 'Action', num: false },
        { key: 'runs', label: 'Runs for', num: true, title: 'How long the bank sustains this action (thieving: until the expected first death)' },
        { key: 'main', label: mainLabel, num: true, title: 'Expected, with your current modifiers' },
        { key: 'total', label: totalLabel, num: true, title: 'Until the bank runs out' },
      ]
    : [
        { key: 'name', label: 'Action', num: false },
        { key: 'main', label: mainLabel, num: true, title: 'Expected, with your current modifiers' },
        { key: 'actions', label: 'Crafts/h', num: true },
        { key: 'runs', label: 'Runs for', num: true, title: 'How long the bank sustains this action (thieving: until the expected first death)' },
      ];

  const click = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === 'name' ? 1 : -1 }));

  const cell = (r: ActionRate, key: SortKey, locked: boolean) => {
    switch (key) {
      case 'main': return mode === 'xp' ? fmtRate(r.xpPerHour) : fmtRate(r.netGpPerHour);
      case 'actions': return fmtNum(r.actionsPerHour, { compact: true });
      case 'runs': return !locked && r.bank.canMake ? fmtDur(r.bank.runsForMs) : '—';
      case 'total': return !locked && r.bank.canMake ? (mode === 'xp' ? fmtNum(r.bank.totalXp, { compact: true }) : fmtGp(r.bank.totalOutputGp)) : '—';
      default: return '';
    }
  };

  const renderRow = (r: ActionRate, isLocked: boolean) => {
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
                </span>
              </span>
            </td>
          ) : (
            <td key={c.key} class="num">{cell(r, c.key, isLocked)}</td>
          ),
        )}
      </tr>,
      open && (
        <tr key={`${r.actionId}#detail`} class="skillpage-detail">
          <td colSpan={cols.length}><RowDetail rc={rc} skillId={props.skillId} row={r as RowExtra} /></td>
        </tr>
      ),
    ];
  };

  return (
    <div>
      <div class="skillpage-bar">
        <Toggle checked={bankOnly} onChange={setBankOnly}>Only what my bank can make</Toggle>
        <input
          class="skillpage-search"
          type="search"
          placeholder="Filter by name, input or output"
          aria-label="Filter actions"
          value={props.query ?? ''}
          onInput={(e) => props.onQuery?.((e.target as HTMLInputElement).value)}
        />
        <span class="muted">{mode === 'xp' ? 'Expected XP with your current bonuses' : 'Gathering: output value. Crafting: output minus input value.'}</span>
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

