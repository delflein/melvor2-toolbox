import { useState } from 'preact/hooks';
import type { MasteryTaskView, MasteryView as View, TaskEstimate } from '../../../../engine/mastery.ts';
import { Bar, Empty, Expander, ItemLabel, Segmented, Stat, Toggle } from '../../../components/kit.tsx';
import { fmtHours, fmtNum, fmtPct } from '../../../format.ts';
import { chainRows, SORT_OPTIONS, type ChainRow, type MasterySort } from './logic.ts';
import './mastery.css';

const hrs = (h: number) => (Number.isFinite(h) ? fmtHours(h) : '—');
const pph = (n: number) => (Number.isFinite(n) ? `${fmtNum(n, { digits: n >= 10 ? 1 : 2 })} pts/h` : '—');

function Approx(props: { text?: string }) {
  return props.text ? <span class="mastery-approx" title={props.text}> ≈</span> : null;
}

function progressText(t: MasteryTaskView): string {
  return t.target != null ? `${fmtNum(t.progress ?? 0)} / ${fmtNum(t.target)}` : '—';
}

function Header(props: { view: View }) {
  const h = props.view.header;
  const nr = h.nextRank;
  const path = h.path;
  return (
    <div class="card mastery-head">
      <div class="mastery-stats">
        <Stat label="Points" value={`${fmtNum(h.points)} / ${fmtNum(h.totalPoints)}`} hint={h.uncertain ? `Some tasks cannot be evaluated from the save; up to ${fmtNum(h.maxPoints)}.` : undefined} />
        <Stat label="Rank" value={h.currentRank?.name ?? 'None yet'} />
        <Stat label="Next rank" value={nr ? nr.name : 'Top rank reached'} />
        {nr && <Stat label="Points needed" value={fmtNum(nr.missing)} hint={`${fmtNum(nr.pointsRequired)} points for the rank`} />}
      </div>
      {nr && nr.bonuses.some((b) => b.lines.length > 0) && (
        <div>
          <span class="muted">Rank bonus</span>
          <ul class="mastery-bonus">
            {nr.bonuses.flatMap((b) => b.lines).map((l, i) => <li key={i}>{l}</li>)}
          </ul>
        </div>
      )}
      {nr && path && (
        <div>
          <h3 style={{ marginTop: '10px' }}>Cheapest path to {nr.name}</h3>
          {path.steps.length === 0 ? (
            <p class="muted">{path.missing > 0 ? 'No task with a time estimate adds points right now.' : 'Nothing missing.'}</p>
          ) : (
            <table class="mastery-path">
              <tbody>
                {path.steps.map((s) => (
                  <tr key={s.taskId}>
                    <td>{s.name}</td>
                    <td class="muted">{s.rowName}</td>
                    <td class="num">{fmtNum(s.points)} pts</td>
                    <td class="num">{s.hours > 0 ? hrs(s.hours) : 'same counter'}</td>
                  </tr>
                ))}
                <tr>
                  <th>Total</th><td />
                  <th class="num">{fmtNum(path.points)} pts</th>
                  <th class="num">≈ {hrs(path.totalHours)}</th>
                </tr>
              </tbody>
            </table>
          )}
          {!path.reachable && path.steps.length > 0 && (
            <p class="mastery-note">These tasks reach {fmtNum(path.points)} of the {fmtNum(path.missing)} points missing; the rest have no time estimate.</p>
          )}
          {path.excludedTasks > 0 && (
            <p class="mastery-note">{path.excludedTasks} task(s) worth {fmtNum(path.excludedPoints)} pts left out (no estimate, blocked{props.view.bankOnly ? ' or not feasible from the bank' : ''}).</p>
          )}
          <p class="mastery-note">{path.method}</p>
        </div>
      )}
    </div>
  );
}

function lockedText(reason?: string): string {
  const m = reason?.match(/level\s*(\d+)/i);
  return m ? `needs level ${m[1]}` : 'locked';
}

function EstimateCells(props: { r: ChainRow; itemName?: (id: string) => string }) {
  const { est, task, infeasible } = props.r;
  const nm = props.itemName ?? ((id: string) => id.replace(/^.*:/, ''));
  const bank = task.bank;
  return (
    <>
      <span class="mastery-prog">
        <Bar value={infeasible && bank ? bank.reachableFraction : task.fraction} tone={infeasible ? 'muted' : 'accent'} />
        <span>
          {progressText(task)}
          {infeasible && bank && <span class="muted"> · bank reaches {fmtPct(bank.reachableFraction, 0)}{bank.limitingItem ? `, short of ${nm(bank.limitingItem)}` : ''}</span>}
        </span>
      </span>
      {est.locked ? (
        <span class="num muted" title={est.lockedReason}>{lockedText(est.lockedReason)}</span>
      ) : (
      <span class="num">
        {infeasible ? <span class="muted" title="Time if the resources were available">{hrs(est.hoursToFinish)}<span class="mastery-cell-sub">if available</span></span> : hrs(est.hoursToFinish)}
        <Approx text={est.approx} />
      </span>
      )}
      <span class="num">{fmtNum(task.points)}</span>
      <span class="num">{est.locked ? '' : pph(est.pointsPerHour)}</span>
    </>
  );
}

function ActionLabel(props: { est: TaskEstimate }) {
  const e = props.est;
  return (
    <span>
      <ItemLabel name={e.rowName} icon={e.rowIcon} />
      <span class="mastery-cell-sub">{e.locked ? (e.lockedReason ?? 'locked') : `${fmtNum(e.perAction)} ${e.unit} per action`}</span>
    </span>
  );
}

function Row(props: { r: ChainRow; open?: boolean; itemName?: (id: string) => string }) {
  const [open, setOpen] = useState(props.open ?? false);
  const { chain, task } = props.r;
  const later = chain.tiers.slice((chain.currentIndex ?? 0) + 1);
  return (
    <div class="mastery-row">
      <button class="mastery-row-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span class="muted" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span>{task.name}<span class="mastery-cell-sub">{task.tierName}{later.length > 0 ? ` · ${later.length} more tier${later.length > 1 ? 's' : ''}` : ''}</span></span>
        <ActionLabel est={props.r.est} />
        <EstimateCells r={props.r} itemName={props.itemName} />
      </button>
      {open && (
        <div class="mastery-tiers">
          {chain.tiers.map((t) => (
            <div class="mastery-tier" key={t.id}>
              <span class="muted">{t.tierName}</span>
              <span>{t.name}</span>
              <span class="num">{t.status === 'done' ? 'done' : t.id === task.id ? 'next' : progressText(t)}</span>
              <span class="num">{fmtNum(t.points)} pts</span>
              <span class="num muted">{t.status !== 'done' && t.estimate ? <>{hrs(t.estimate.hoursToFinish)}<Approx text={t.estimate.approx} /></> : ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface MasteryViewProps {
  view: View;
  sort: MasterySort;
  bankOnly: boolean;
  onSort?: (s: MasterySort) => void;
  onBankOnly?: (b: boolean) => void;
  /** Chain ids rendered expanded (tests / deep links). */
  openChains?: string[];
  /** Item id to display name (defaults to the humanised id). */
  itemName?: (id: string) => string;
}

/** Pure presentation of a MasteryView; state lives in the caller. */
export function MasteryContent(props: MasteryViewProps) {
  const { view } = props;
  const { rows, done } = chainRows(view, props.sort);
  return (
    <div>
      <Header view={view} />
      <div class="mastery-controls">
        <Segmented options={SORT_OPTIONS} value={props.sort} onChange={(s) => props.onSort?.(s)} />
        <Toggle checked={props.bankOnly} onChange={(b) => props.onBankOnly?.(b)} title="Only count actions the bank can supply">Bank-only</Toggle>
      </div>
      {view.bankOnly && rows.length > 0 && rows.every((r) => r.infeasible) && (
        <p class="muted">The bank cannot finish any task. Tasks below show how far it gets and the time if the resources were available.</p>
      )}
      <div class="mastery-list">
        {rows.length === 0 && <Empty>No chain has a next task with a time estimate.</Empty>}
        {rows.map((r) => <Row key={r.chain.id} r={r} open={props.openChains?.includes(r.chain.id)} itemName={props.itemName} />)}
      </div>
      {done.length > 0 && (
        <div class="mastery-section">
          <Expander summary={<span class="muted">{done.length} chain{done.length > 1 ? 's' : ''} complete</span>}>
            {done.map((c) => <div key={c.id} class="mastery-other"><span class="grow">{c.tiers[0]?.name}</span><span class="muted">{fmtNum(c.pointsTotal)} pts</span></div>)}
          </Expander>
        </div>
      )}
      {view.other.length > 0 && (
        <div class="mastery-section">
          <h3>Other tasks (no time estimate)</h3>
          {view.other.map((o) => (
            <div class="mastery-other" key={o.id} title={o.reason}>
              <span class="muted" style={{ width: '90px' }}>{o.tierName}</span>
              <span class="grow">{o.requirement}</span>
              <span class={o.met === 'yes' ? 'pos' : 'muted'}>{o.met === 'yes' ? 'met' : o.met === 'unknown' ? 'unknown' : 'not met'}</span>
              <span class="muted">{fmtNum(o.points)} pts</span>
            </div>
          ))}
        </div>
      )}
      {view.notes.map((n, i) => <p key={i} class="mastery-note">{n}</p>)}
    </div>
  );
}
