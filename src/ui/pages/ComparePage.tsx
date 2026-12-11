import { useEffect, useMemo, useState } from 'preact/hooks';
import { summarize, type PlayerSummary } from '../../engine/summary.ts';
import { Empty } from '../components/kit.tsx';
import { useApp } from '../state/app.tsx';
import { rateContextFor } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { loadHistory } from '../state/storage.ts';
import { CompareTable, type IconOf } from './friends/CompareTable.tsx';
import './friends/friends.css';

export function ComparePage(props: { profileId?: string }) {
  const app = useApp();
  const { data, player } = app;
  const [other, setOther] = useState<{ id: string; summary: PlayerSummary | null } | null>(null);

  useEffect(() => {
    if (!props.profileId || !data) return;
    let live = true;
    const id = props.profileId;
    loadHistory(id).then(
      (h) => {
        const latest = h[h.length - 1];
        if (live) setOther({ id, summary: latest ? summarize(data, latest, rateContextFor(data, latest)) : null });
      },
      () => live && setOther({ id, summary: null }),
    );
    return () => { live = false; };
  }, [props.profileId, data]);

  const mine = useMemo(() => (data && player ? summarize(data, player, rateContextFor(data, player)) : null), [data, player]);
  const iconOf = useMemo<IconOf>(() => {
    const m = new Map((data?.skills ?? []).map((s) => [s.id.replace(/^MelvorBase:/, ''), s.icon]));
    return (id) => m.get(id);
  }, [data]);

  const others = app.profiles.filter((p) => p.id !== app.currentProfileId);
  const target = app.profiles.find((p) => p.id === props.profileId);

  let body;
  if (!player) body = <Empty>No save loaded. <a href={hrefFor.import()}>Import a save</a> first to compare.</Empty>;
  else if (!props.profileId) {
    body = others.length === 0 ? (
      <Empty>No other profile to compare with. <a href={hrefFor.import()}>Import a friend's save</a> as a new profile, or open a snapshot link.</Empty>
    ) : (
      <ul class="friends-picklist">
        {others.map((p) => (
          <li key={p.id}><a href={hrefFor.compare(p.id)}>{p.name}</a> <span class="muted">updated {new Date(p.updatedAt).toLocaleString()}</span></li>
        ))}
      </ul>
    );
  } else if (props.profileId === app.currentProfileId) body = <Empty>That is your current profile. <a href={hrefFor.compare()}>Pick another profile.</a></Empty>;
  else if (!target) body = <Empty>Profile not found. <a href={hrefFor.compare()}>Pick a profile.</a></Empty>;
  else if (!other || other.id !== props.profileId) body = <Empty>Loading profile.</Empty>;
  else if (!other.summary || !mine) body = <Empty>That profile has no saved snapshot. <a href={hrefFor.import()}>Import a save</a> into it.</Empty>;
  else body = <CompareTable mine={mine} theirs={other.summary} iconOf={iconOf} />;

  return (
    <section class="friends">
      <h1>Compare{target ? ` with ${target.name}` : ''}</h1>
      {body}
    </section>
  );
}
