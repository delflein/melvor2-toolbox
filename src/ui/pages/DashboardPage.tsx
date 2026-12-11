import { useEffect, useMemo, useState } from 'preact/hooks';
import { forecastActions } from '../../engine/forecast.ts';
import { suggestedGoals, type Goal } from '../../engine/goals.ts';
import { progressSince } from '../../engine/progress.ts';
import { skillGrid } from '../../engine/skill-grid.ts';
import { useApp } from '../state/app.tsx';
import { useDismissed } from '../state/dismissed.ts';
import { useRateContext } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { useNow } from '../state/time.ts';
import { ForecastCard } from './dashboard/ForecastCard.tsx';
import { Goals } from './dashboard/Goals.tsx';
import { Progress } from './dashboard/Progress.tsx';
import { SkillGrid } from './dashboard/SkillGrid.tsx';
import './dashboard/dashboard.css';

/** `syncGoals` computes the suggested goals during render (tests / static rendering); otherwise after first paint. */
export function DashboardPage(props: { initialDismissed?: readonly string[]; syncGoals?: boolean } = {}) {
  const { data, player, previous, currentProfileId } = useApp();
  const rc = useRateContext();
  const now = useNow();
  const { dismissed, loaded, dismiss, reset } = useDismissed(currentProfileId, props.initialDismissed);

  const forecast = useMemo(() => (rc ? forecastActions(rc, { now }) : null), [rc, now]);
  const tiles = useMemo(() => (data && player ? skillGrid(data, player) : null), [data, player]);
  const syncGoals = useMemo(
    () => (props.syncGoals && rc && loaded ? suggestedGoals(rc, { max: 3, dismissed }) : null),
    [props.syncGoals, rc, loaded, dismissed],
  );
  const [lazy, setLazy] = useState<{ rc: unknown; dismissed: unknown; goals: Goal[] } | null>(null);
  useEffect(() => {
    if (props.syncGoals || !rc || !loaded) return;
    const h = setTimeout(() => setLazy({ rc, dismissed, goals: suggestedGoals(rc, { max: 3, dismissed }) }), 0);
    return () => clearTimeout(h);
  }, [props.syncGoals, rc, loaded, dismissed]);
  const goals: Goal[] | null = syncGoals ?? (lazy && lazy.rc === rc && lazy.dismissed === dismissed ? lazy.goals : null);
  const progress = useMemo(() => (data && player && previous ? progressSince(data, previous, player) : null), [data, player, previous]);

  if (!player || !data || !rc || !forecast || !tiles) {
    return (
      <section>
        <h1>Dashboard</h1>
        <p class="muted">
          No save loaded. <a href={hrefFor.import()}>Import a save</a>.
        </p>
      </section>
    );
  }
  return (
    <section class="dash">
      <ForecastCard forecast={forecast} />
      <SkillGrid tiles={tiles} />
      <div class="dash-row">
        <Goals goals={goals ?? []} pending={goals === null} hasDismissed={dismissed.size > 0} onDismiss={dismiss} onReset={reset} />
        <Progress progress={progress} />
      </div>
    </section>
  );
}
