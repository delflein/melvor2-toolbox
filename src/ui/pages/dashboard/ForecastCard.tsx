import type { ActionForecast, Forecast, ItemTotal } from '../../../engine/forecast.ts';
import { Icon } from '../../components/Icon.tsx';
import { fmtClock, fmtDur, fmtHours, fmtNum, fmtRate } from '../../format.ts';
import { hrefFor } from '../../state/router.ts';

function statusLine(a: ActionForecast): string {
  if (a.status === 'running') return `runs out in ${fmtDur(a.remainingMs)} (at ${fmtClock(a.runsOutAt, a.now)})`;
  if (a.status === 'likely-stopped') return `${a.statusText} (ran out at ${fmtClock(a.stoppedAt ?? a.runsOutAt, a.now)})`;
  return a.statusText;
}

function Items(props: { list: ItemTotal[]; empty: string }) {
  if (!props.list.length) return <span class="muted">{props.empty}</span>;
  return (
    <ul>
      {props.list.map((i) => (
        <li key={i.item}>
          <Icon res={i.icon} label={i.name} size={16} />
          <span>{i.name}</span>
          <span class="num">≈ {fmtNum(i.quantity)}</span>
        </li>
      ))}
    </ul>
  );
}

function One(props: { a: ActionForecast }) {
  const a = props.a;
  const r = a.byRunout;
  const hasWindow = Number.isFinite(a.runsForMs);
  return (
    <div>
      <div class="dash-fc-head">
        <Icon res={a.icon} label={a.actionName} size={32} />
        <div>
          <div class="dash-fc-name">{a.actionName}</div>
          <div class="muted">
            <a href={hrefFor.skill(a.skill)}>{a.skillName}</a> · ≈ {fmtRate(a.xpPerHour)} XP
            {a.otherXpPerHour.map((o) => ` · ${o.skillName} ≈ ${fmtRate(o.xpPerHour)}`).join('')}
          </div>
        </div>
        <div class={`dash-fc-status${a.status === 'likely-stopped' ? ' muted' : ''}`}>{statusLine(a)}</div>
      </div>
      {a.rate && (
        <div class="dash-fc-cols">
          <div>
            <h3>Inputs in bank</h3>
            {a.inputs.length ? (
              <ul>
                {a.inputs.map((i) => (
                  <li key={i.item} class={i.limiting ? 'dash-limiting' : ''}>
                    <Icon res={i.icon} label={i.name} size={16} />
                    <span>{i.name}</span>
                    <span class="num">
                      {fmtNum(i.stock)} · {Number.isFinite(i.lastsHours) ? fmtHours(i.lastsHours) : 'no limit'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <span class="muted">No inputs needed</span>
            )}
            {a.inputs.some((i) => i.limiting) && <div class="muted">Highlighted input runs out first.</div>}
          </div>
          <div>
            <h3>Expected {hasWindow ? 'until it runs out' : `in ${fmtDur(r.durationMs)}`}</h3>
            <ul>
              {r.xp.map((x) => (
                <li key={x.skill}>
                  <span>{x.skillName} XP</span>
                  <span class="num">
                    ≈ {fmtNum(x.xp, { compact: true })}
                    {x.levelAfter > x.levelBefore ? ` (lvl ${x.levelBefore} → ${x.levelAfter})` : ''}
                  </span>
                </li>
              ))}
            </ul>
            {r.levelUps.length > 0 && (
              <div class="muted">
                Level-ups: {r.levelUps.slice(0, 4).map((l) => `${l.skillName} ${l.level}`).join(', ')}
                {r.levelUps.length > 4 ? ` +${r.levelUps.length - 4} more` : ''}
              </div>
            )}
          </div>
          <div>
            <h3>Produced</h3>
            <Items list={r.produced} empty="Nothing" />
          </div>
          <div>
            <h3>Consumed</h3>
            <Items list={r.consumed} empty="Nothing" />
          </div>
        </div>
      )}
      {a.notes.length > 0 && !a.rate && <p class="muted">{a.notes[0]}</p>}
    </div>
  );
}

export function ForecastCard(props: { forecast: Forecast }) {
  const { forecast } = props;
  return (
    <section class="card" aria-label="Current action">
      <h2>Current action</h2>
      {forecast.actions.length ? (
        forecast.actions.map((a, i) => <One key={`${a.skill}${i}`} a={a} />)
      ) : (
        <p class="muted">
          {forecast.emptyReason ?? 'No running action.'} <a href={hrefFor.import()}>Import</a>
        </p>
      )}
    </section>
  );
}
