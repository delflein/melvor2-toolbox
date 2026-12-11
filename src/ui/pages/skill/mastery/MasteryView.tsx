import type { CheapestPath, MasteryTaskView, MasteryView as View, TaskEstimate, TimeSpread } from '../../../../engine/mastery.ts';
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

/** Average time; for random drops the usual range is in the tooltip. */
function PathTime(props: { spread?: TimeSpread | undefined; hours: number }) {
  const sp = props.spread;
  if (!sp) return <>{hrs(props.hours)}</>;
  return (
    <span class="mastery-tip" title={`Average. 8 of 10 simulated runs take ${hrs(sp.p10)} – ${hrs(sp.p90)}.`}>
      ~{hrs(sp.mean)}
    </span>
  );
}

type PathLeg = CheapestPath['legs'][number];
type PathStep = PathLeg['steps'][number];

/** The leg's tasks with the tiers of one chain folded together: next tier first, then the later ones. */
export function legTasks(steps: readonly PathStep[], chainOf: ReadonlyMap<string, string>): { next: PathStep; later: PathStep[] }[] {
  const byChain = new Map<string, { next: PathStep; later: PathStep[] }>();
  for (const s of [...steps].sort((x, y) => x.hours - y.hours)) {
    const k = chainOf.get(s.taskId) ?? s.taskId;
    const g = byChain.get(k);
    if (g) g.later.push(s);
    else byChain.set(k, { next: s, later: [] });
  }
  return [...byChain.values()];
}

const stepTime = (s: PathStep) => (s.spread ? `~${hrs(s.spread.mean)}` : hrs(s.hours));

function LegRows(props: { leg: PathLeg; open: boolean; view: View; chainOf: Map<string, string>; targetOf: Map<string, number | undefined> }) {
  const { leg: l, targetOf } = props;
  const [open, setOpen] = useViewState(`skill:${props.view.skill}:mastery:leg:${l.rowId}`, props.open);
  return (
    <>
      <tr class="mastery-leg">
        <th>
          <button class="mastery-leg-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
            <span class="chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
            <ItemLabel name={l.rowName} icon={l.rowIcon} />
          </button>
        </th>
        <th class="num">{fmtNum(l.points)} pts</th>
        <th class="num"><PathTime spread={l.spread} hours={l.hours} /></th>
      </tr>
      {l.bankShort && (
        <tr class="mastery-leg-task">
          <td colSpan={3} class="neg">
            Bank runs short of {l.bankShort.name}: needs {fmtNum(Math.ceil(l.bankShort.need))}, {fmtNum(Math.floor(l.bankShort.have))} left after the actions above
          </td>
        </tr>
      )}
      {open && legTasks(l.steps, props.chainOf).map(({ next, later }) => (
        <tr key={next.taskId} class="mastery-leg-task">
          <td>
            {next.name}
            {later.length > 0 && (
              <span class="muted mastery-later" title={later.map((s) => `${s.name}: ${fmtNum(s.points)} pts, ${stepTime(s)}`).join('\n')}>
                then {later.map((s) => { const t = targetOf.get(s.taskId); return t != null ? fmtNum(t) : s.name; }).join(', ')}
              </span>
            )}
          </td>
          <td class="num muted">{fmtNum(next.points)} pts</td>
          <td class="num muted"><PathTime spread={next.spread} hours={next.hours} /></td>
        </tr>
      ))}
    </>
  );
}

function PathTable(props: { path: CheapestPath; view: View }) {
  const p = props.path;
  const tiers = props.view.chains.flatMap((c) => c.tiers.map((t) => ({ chain: c.id, t })));
  const chainOf = new Map(tiers.map(({ chain, t }) => [t.id, chain] as const));
  const targetOf = new Map(tiers.map(({ t }) => [t.id, t.target] as const));
  return (
    <table class="mastery-path">
      <tbody>
        {p.legs.map((l, i) => <LegRows key={l.rowId} leg={l} open={i === 0} view={props.view} chainOf={chainOf} targetOf={targetOf} />)}
        {p.legs.length > 1 && (
          <tr class="mastery-path-total">
            <th>Total</th>
            <th class="num">{fmtNum(p.points)} pts</th>
            <th class="num"><PathTime spread={p.spread} hours={p.totalHours} /></th>
          </tr>
        )}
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
            <PathTable path={path} view={props.view} />
          )}
          {!path.reachable && path.steps.length > 0 && (
            <p class="mastery-note">Reaches {fmtNum(path.points)} of {fmtNum(path.missing)} points; the other tasks have no time estimate.</p>
          )}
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
        <p class="muted">Your bank can't finish any task. Times below assume the resources were there.</p>
      )}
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
