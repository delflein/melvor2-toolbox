import type { Goal } from '../../../engine/goals.ts';
import { Icon } from '../../components/Icon.tsx';
import { hrefFor } from '../../state/router.ts';

export function Goals(props: { goals: Goal[]; pending?: boolean; hasDismissed: boolean; onDismiss: (id: string) => void; onReset: () => void }) {
  return (
    <section class="card" aria-label="Suggested goals">
      <h2>Suggested goals</h2>
      {props.pending ? (
        <p class="muted" aria-busy="true">…</p>
      ) : props.goals.length === 0 ? (
        <p class="muted">No goals to suggest right now.</p>
      ) : (
        props.goals.map((g) => (
          <div key={g.id} class="dash-goal">
            <Icon res={g.icon} label={g.title} size={24} />
            <div class="dash-goal-body">
              <div class="dash-goal-title">{g.title}</div>
              <div>{g.gives}</div>
              <div class="muted">{g.how}</div>
              <a href={hrefFor.skill(g.skill)}>{g.skillName}</a>
            </div>
            <button class="dash-x" aria-label={`Dismiss ${g.title}`} title="Dismiss" onClick={() => props.onDismiss(g.id)}>
              ×
            </button>
          </div>
        ))
      )}
      {props.hasDismissed && (
        <button class="dash-link-btn" onClick={props.onReset}>
          reset dismissed
        </button>
      )}
    </section>
  );
}
