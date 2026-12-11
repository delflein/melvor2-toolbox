import { useEffect, useMemo, useState } from 'preact/hooks';
import { decodeSummary, summarize, type PlayerSummary } from '../../engine/summary.ts';
import { Empty } from '../components/kit.tsx';
import { rateContextFor } from '../state/engine.ts';
import { useApp } from '../state/app.tsx';
import { CompareTable, type IconOf } from './friends/CompareTable.tsx';
import { SummaryView } from './friends/SummaryView.tsx';
import './friends/friends.css';

/** Decoded snapshot, optionally next to the viewer's own summary. Pure: tests render this directly. */
export function SnapshotView(props: { summary: PlayerSummary; mine?: PlayerSummary | null; iconOf?: IconOf; compare?: boolean }) {
  const [cmp, setCmp] = useState(props.compare ?? false);
  return (
    <div class="friends">
      <h1>Snapshot</h1>
      <p class="muted">Read-only summary from a shared link. It is a copy of what the sender had when they made the link.</p>
      {props.mine && (
        <p>
          <button class="btn small" onClick={() => setCmp(!cmp)}>
            {cmp ? 'Show snapshot only' : 'Compare with my current profile'}
          </button>
        </p>
      )}
      {props.mine && cmp ? <CompareTable mine={props.mine} theirs={props.summary} iconOf={props.iconOf} /> : <SummaryView summary={props.summary} iconOf={props.iconOf} />}
    </div>
  );
}

export function SnapshotPage(props: { payload: string }) {
  const app = useApp();
  const [state, setState] = useState<{ summary?: PlayerSummary; error?: string }>({});
  useEffect(() => {
    let live = true;
    decodeSummary(props.payload).then(
      (summary) => live && setState({ summary }),
      (e: unknown) => live && setState({ error: e instanceof Error ? e.message : 'Invalid snapshot link' }),
    );
    return () => { live = false; };
  }, [props.payload]);
  const mine = useMemo(() => (app.data && app.player ? summarize(app.data, app.player, rateContextFor(app.data, app.player)) : null), [app.data, app.player]);
  const iconOf = useMemo<IconOf>(() => {
    const m = new Map((app.data?.skills ?? []).map((s) => [s.id.replace(/^MelvorBase:/, ''), s.icon]));
    return (id) => m.get(id);
  }, [app.data]);
  if (state.error) return <section class="friends"><h1>Snapshot</h1><p class="notice">{state.error}</p></section>;
  if (!state.summary) return <section class="friends"><h1>Snapshot</h1><Empty>Reading snapshot link.</Empty></section>;
  return <SnapshotView summary={state.summary} mine={mine} iconOf={iconOf} />;
}
