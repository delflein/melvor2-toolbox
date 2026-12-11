import type { CheapestPath, CraftCombo, MasteryTaskView, MasteryView as View, TaskEstimate, TimeSpread } from '../../../../engine/mastery.ts';
import { Bar, Empty, Expander, ItemLabel, Segmented, Stat, Toggle } from '../../../components/kit.tsx';
import { fmtHours, fmtNum, fmtPct } from '../../../format.ts';
import { chainRows, SORT_OPTIONS, type ChainRow, type MasterySort } from './logic.ts';
import './mastery.css';
import { useViewState } from '../../../state/viewState.ts';

const hrs = (h: number) => (Number.isFinite(h) ? fmtHours(h) : '—');
const pph = (n: number) => (Number.isFinite(n) ? `${fmtNum(n, { digits: n >= 10 ? 1 : 2 })} pts/h` : '—');

function Approx(props: { text?: string }) {
  return props.text ? <span class="mastery-approx" title={props.text}> ≈</span> : null;
}

function progressText(t: MasteryTaskView): string {
  return t.target != null ? `${fmtNum(t.progress ?? 0)} / ${fmtNum(t.target)}` : '—';
}

/** "15 min – 1 h 29 min": the middle 8 in 10 simulated runs. */
const range = (s: TimeSpread) => `${hrs(s.p10)} – ${hrs(s.p90)}`;

function PathTable(props: { path: CheapestPath }) {
  const p = props.path;
  return (
    <table class="mastery-path">
      <tbody>
        {p.legs.map((l) => [
          <tr key={l.rowId} class="mastery-leg">
            <th><ItemLabel name={l.rowName} icon={l.rowIcon} /></th>
            <th class="num">{fmtNum(l.points)} pts</th>
            <th class="num" title={l.spread ? `At average drop rates. 8 in 10 simulated runs take ${range(l.spread)} (median ${hrs(l.spread.p50)}).` : undefined}>
              {hrs(l.hours)}
              {l.spread && <div class="mastery-range">{range(l.spread)}</div>}
            </th>
          </tr>,
          ...(l.bankShort ? [
            <tr key={`${l.rowId}:bank`} class="mastery-leg-task">
              <td colSpan={3} class="neg">
                Bank runs short of {l.bankShort.name}: needs {fmtNum(Math.ceil(l.bankShort.need))}, {fmtNum(Math.floor(l.bankShort.have))} left after the actions above
              </td>
            </tr>,
          ] : []),
          ...l.steps.map((s) => (
            <tr key={`${l.rowId}:${s.taskId}`} class="mastery-leg-task">
              <td>{s.name}</td>
              <td class="num muted">{fmtNum(s.points)} pts</td>
              <td class="num muted" title={s.random ? 'Random drop: at the average drop rate' : undefined}>
                {s.hours < l.hours - 1e-9 ? `done at ${s.random ? '~' : ''}${hrs(s.hours)}` : s.random ? 'slowest, random' : 'slowest'}
              </td>
            </tr>
          )),
        ])}
        <tr class="mastery-path-total">
          <th>Total</th>
          <th class="num">{fmtNum(p.points)} pts</th>
          <th class="num">
            ≈ {hrs(p.totalHours)}
            {p.spread && <div class="mastery-range">{range(p.spread)}</div>}
          </th>
        </tr>
      </tbody>
    </table>
  );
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
            <PathTable path={path} />
          )}
          {path.spread && (
            <p class="mastery-note">
              Times are at average drop rates. Drops are random: in 2,000 simulated runs of this plan, 8 in 10 take {range(path.spread)}
              (median {hrs(path.spread.p50)}), 1 in 10 longer than {hrs(path.spread.p90)}. "done at" is the average.
            </p>
          )}
          {path.steps.length > 0 && path.oneByOneHours > path.totalHours * 1.02 && (
            <p class="mastery-note">One task at a time instead (at average rates): {hrs(path.oneByOneHours)}.</p>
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

function ActionLabel(props: { est: TaskEstimate; alsoAdvances?: number }) {
  const e = props.est;
  const also = props.alsoAdvances ?? 0;
  return (
    <span>
      <ItemLabel name={e.rowName} icon={e.rowIcon} />
      <span class="mastery-cell-sub">
        {e.locked ? (e.lockedReason ?? 'locked') : `${fmtNum(e.perAction)} ${e.unit} per action`}
        {!e.locked && also > 0 && <span class="mastery-also-hint"> · also advances {also} other task chain{also > 1 ? 's' : ''}</span>}
      </span>
    </span>
  );
}

/** One craft that finishes several tasks together, with the tasks it finishes by its best stopping point. */
function ComboRow(props: { c: CraftCombo; skill: string }) {
  const { c } = props;
  const finished = c.tasks.slice(0, c.best.count);
  return (
    <Expander
      stateKey={`skill:${props.skill}:mastery:combo:${c.rowId}`}
      summary={
        <span class="mastery-combo">
          <ItemLabel name={c.rowName} icon={c.rowIcon} />
          <span class="muted">{c.best.count} tasks in {hrs(c.best.hours)}</span>
          <span class="num">{fmtNum(c.best.points)} pts</span>
          <span class="num">{pph(c.best.pointsPerHour)}</span>
          <span class="num pos" title={`One by one, each with its own best craft: ${hrs(c.separateHours)}`}>{fmtPct(c.saved, 0)} less time</span>
        </span>
      }
    >
      <div class="mastery-tiers">
        {c.tasks.map((t, i) => (
          <div class={`mastery-tier${i < c.best.count ? '' : ' muted'}`} key={t.taskId}>
            <span class="muted">{t.tierName}</span>
            <span>{t.name}</span>
            <span class="num">{hrs(t.hours)}</span>
            <span class="num">{fmtNum(t.points)} pts</span>
            <span class="num muted">{i < c.best.count ? '' : 'later'}</span>
          </div>
        ))}
      </div>
      <p class="mastery-note">
        Every matching task progresses at once, so sticking to {c.rowName} finishes {finished.map((t) => t.name).join(', ')} together
        in {hrs(c.best.hours)}. One by one, each with its own best craft, they take {hrs(c.separateHours)}.
      </p>
    </Expander>
  );
}

function Combos(props: { view: View }) {
  const { combos } = props.view;
  if (combos.length === 0) return null;
  const top = combos.slice(0, 3);
  const rest = combos.slice(3);
  return (
    <div class="mastery-section mastery-combos">
      <h3>One craft, several tasks</h3>
      <p class="mastery-note" style={{ margin: '0 0 6px' }}>
        Crafts that push several open tasks at the same time, at their best stopping point, compared with doing the same tasks one by one.
      </p>
      {top.map((c) => <ComboRow key={c.rowId} c={c} skill={props.view.skill} />)}
      {rest.length > 0 && (
        <Expander stateKey={`skill:${props.view.skill}:mastery:combos-more`} summary={<span class="muted">{rest.length} more craft{rest.length > 1 ? 's' : ''}</span>}>
          {rest.map((c) => <ComboRow key={c.rowId} c={c} skill={props.view.skill} />)}
        </Expander>
      )}
    </div>
  );
}

type AlsoTask = View['rowTasks'][string][number] & { hours: number };

/** One entry per other chain: its quickest open tier (the others share its counter or follow it), quickest first. */
function alsoByChain(tasks: AlsoTask[], chainOf?: Map<string, string>): (AlsoTask & { laterTiers: number })[] {
  const by = new Map<string, AlsoTask[]>();
  for (const t of tasks) {
    const k = chainOf?.get(t.taskId) ?? t.taskId;
    by.set(k, [...(by.get(k) ?? []), t]);
  }
  return [...by.values()]
    .map((g) => {
      const sorted = [...g].sort((a, b) => a.hours - b.hours);
      return { ...sorted[0]!, laterTiers: sorted.length - 1 };
    })
    .sort((a, b) => a.hours - b.hours);
}

function Row(props: { r: ChainRow; open?: boolean; itemName?: (id: string) => string; rowTasks?: View['rowTasks']; tierNames?: Map<string, string>; chainOf?: Map<string, string>; stateKey?: string }) {
  const [open, setOpen] = useViewState(props.stateKey ?? null, false, props.open);
  const { chain, task, est } = props.r;
  const later = chain.tiers.slice((chain.currentIndex ?? 0) + 1);
  // Other chains' open tasks the same craft advances; time = that task's remaining progress at this craft's rate.
  const actionsPerHour = est.perAction > 0 ? est.progressPerHour / est.perAction : 0;
  const also = est.locked ? [] : alsoByChain(
    (props.rowTasks?.[est.rowId] ?? [])
      .filter((a) => !chain.tiers.some((t) => t.id === a.taskId))
      .map((a) => ({ ...a, hours: actionsPerHour > 0 ? a.actionsToFinish / actionsPerHour : Infinity })),
    props.chainOf,
  );
  return (
    <div class="mastery-row">
      <button class="mastery-row-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span class="muted" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span>{task.name}<span class="mastery-cell-sub">{task.tierName}{later.length > 0 ? ` · ${later.length} more tier${later.length > 1 ? 's' : ''}` : ''}</span></span>
        <ActionLabel est={est} alsoAdvances={also.length} />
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
          {also.length > 0 && (
            <div class="mastery-also">
              <p class="mastery-also-head">{est.rowName} also advances</p>
              {also.map((a) => (
                <div class={`mastery-also-row${a.hours > 24 ? ' slow' : ''}`} key={a.taskId}>
                  <span class="mastery-chip">{props.tierNames?.get(a.taskId) ?? ''}</span>
                  <span class="mastery-also-name">
                    {a.name}<Approx text={a.approx} />
                    {a.laterTiers > 0 && <span class="muted"> · +{a.laterTiers} later tier{a.laterTiers > 1 ? 's' : ''}</span>}
                  </span>
                  <span class="num">{fmtNum(a.points)} pts</span>
                  <span class="num">{hrs(a.hours)}</span>
                </div>
              ))}
            </div>
          )}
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
  const tierNames = new Map(view.chains.flatMap((c) => c.tiers.map((t) => [t.id, t.tierName] as const)));
  const chainOf = new Map(view.chains.flatMap((c) => c.tiers.map((t) => [t.id, c.id] as const)));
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
      <Combos view={view} />
      <div class="mastery-list">
        {rows.length === 0 && <Empty>No chain has a next task with a time estimate.</Empty>}
        {rows.map((r) => <Row key={r.chain.id} r={r} open={props.openChains?.includes(r.chain.id)} itemName={props.itemName} rowTasks={view.rowTasks} tierNames={tierNames} chainOf={chainOf} stateKey={`skill:${view.skill}:mastery:chain:${r.chain.id}`} />)}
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
