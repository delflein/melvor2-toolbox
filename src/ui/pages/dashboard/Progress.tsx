import type { ProgressSince, ItemChange } from '../../../engine/progress.ts';
import { Icon } from '../../components/Icon.tsx';
import { fmtDur, fmtGp, fmtNum } from '../../format.ts';

const TOP = 6;

function Items(props: { list: ItemChange[] }) {
  return (
    <ul>
      {props.list.slice(0, TOP).map((i) => (
        <li key={i.item}>
          <Icon res={i.icon} label={i.name} size={16} />
          <span>{i.name}</span>
          <span class={`num ${i.delta >= 0 ? 'pos' : 'neg'}`}>
            {i.delta > 0 ? '+' : ''}
            {fmtNum(i.delta, { compact: true })}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Progress(props: { progress: ProgressSince | null }) {
  const p = props.progress;
  return (
    <section class="card dash-prog" aria-label="Progress since previous import">
      <h2>Since previous import</h2>
      {!p ? (
        <p class="muted">Progress since the previous import appears here after your next import.</p>
      ) : (
        <>
          <div class="muted">
            {p.elapsedMs > 0 ? `${fmtDur(p.elapsedMs)} between the two saves` : 'The previous save is not older than this one'}
            {p.totalLevelsGained > 0 ? ` · ${p.totalLevelsGained} level${p.totalLevelsGained === 1 ? '' : 's'} gained` : ''}
          </div>
          {p.notes.map((n) => (
            <div key={n} class="muted">{n}</div>
          ))}
          <h3>XP</h3>
          {p.skills.length ? (
            <ul>
              {p.skills.slice(0, TOP).map((s) => (
                <li key={s.skill}>
                  <Icon res={s.icon} label={s.name} size={16} />
                  <span>{s.name}</span>
                  <span class="num pos">
                    +{fmtNum(s.xpGained, { compact: true })} XP
                    {s.levelsGained > 0 ? ` (lvl ${s.levelBefore} → ${s.levelAfter})` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p class="muted">No XP change.</p>
          )}
          <h3>Gold</h3>
          <ul>
            <li>
              <span>Gold</span>
              <span class={`num ${p.goldDelta >= 0 ? 'pos' : 'neg'}`}>{fmtGp(p.goldDelta, { signed: true })}</span>
            </li>
          </ul>
          {p.itemsByValue.length > 0 && (
            <>
              <h3>Items by value</h3>
              <Items list={p.itemsByValue} />
            </>
          )}
          {p.masteryTasksCompleted.length > 0 && (
            <>
              <h3>Mastery tasks</h3>
              <div>
                {p.masteryTasksCompleted.length} completed, +{fmtNum(p.masteryPointsGained)} guild points
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
