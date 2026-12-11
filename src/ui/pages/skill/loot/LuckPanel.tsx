import { useMemo } from 'preact/hooks';
import type { RateContext } from '../../../../engine/rates/index.ts';
import { dropName, luck, type DropStat, type TargetLoot } from '../../../../engine/thieving-loot.ts';
import type { ThievingHistory } from '../../../../model/player.ts';
import { fmtDur, fmtNum, fmtPct } from '../../../format.ts';
import { ItemLabel } from '../../../components/kit.tsx';
import { useViewState } from '../../../state/viewState.ts';

interface Group { item: string; kind: DropStat['kind']; p: number; qpd: number; completionOnly: boolean }

/** One entry per item: the chance of a drop event per successful steal (completion rolls spread over the stages). */
function groups(t: TargetLoot): Group[] {
  const by = new Map<string, { p: number; events: number; qty: number; kind: DropStat['kind']; completion: number; success: number }>();
  for (const d of t.drops) {
    const g = by.get(d.item) ?? { p: 0, events: 0, qty: 0, kind: d.kind, completion: 0, success: 0 };
    const perSuccess = d.kind === 'completion' ? d.chancePerSuccess / Math.max(1, t.stages) : d.chancePerSuccess;
    g.p += perSuccess;
    g.events += d.eventsPerHour;
    g.qty += d.perHour;
    if (d.kind === 'completion') g.completion += d.chancePerSuccess; else g.success += d.chancePerSuccess;
    by.set(d.item, g);
  }
  return [...by].map(([item, g]) => ({
    item, kind: g.kind, p: g.p, qpd: g.events > 0 ? g.qty / g.events : 1, completionOnly: g.success === 0,
  }));
}

/** Where the player's count sits: three segments fewer / same / more (shares of players). */
function StandBar(props: { fewer: number; same: number; more: number }) {
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  return (
    <span class="loot-stand" title={`Players with fewer: ${fmtPct(props.fewer, 0)} · same: ${fmtPct(props.same, 0)} · more: ${fmtPct(props.more, 0)}`}>
      <span class="loot-stand-fewer" style={{ width: pct(props.fewer) }} />
      <span class="loot-stand-same" style={{ width: pct(props.same) }} />
      <span class="loot-stand-more" style={{ width: pct(props.more) }} />
    </span>
  );
}

/**
 * Distribution of the number of drops after the player's successful steals, with the player's count marked. Few possible
 * counts: one bar per count (the player's bar highlighted). Many: a curve.
 */
export function BellCurve(props: { curve: { x: number; p: number }[]; mean: number; actual: number }) {
  const W = 420;
  const H = 110;
  const pad = 8;
  const base = H - 18;
  const { curve } = props;
  if (curve.length < 2) return null;
  const x0 = curve[0]!.x;
  const x1 = curve[curve.length - 1]!.x;
  const maxP = Math.max(...curve.map((c) => c.p), 1e-12);
  const sy = (p: number) => base - (p / maxP) * (base - 10);
  const actual = Math.round(props.actual);
  const label = (x: number, at: number, anchor: 'start' | 'middle' | 'end' = 'middle', strong = false) => (
    <text x={at} y={H - 4} font-size="10" fill="currentColor" opacity={strong ? 1 : 0.6} text-anchor={anchor}>{fmtNum(x)}</text>
  );
  const discrete = x1 - x0 <= 30 && curve.every((c, i) => i === 0 || c.x - curve[i - 1]!.x === 1);
  if (discrete) {
    const n = curve.length;
    const slot = (W - 2 * pad) / n;
    const bw = Math.max(2, slot * 0.7);
    const cx = (i: number) => pad + slot * i + slot / 2;
    const every = n <= 12 ? 1 : Math.ceil(n / 8);
    return (
      <svg class="loot-bell" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Chance of each number of drops">
        <line x1={pad} x2={W - pad} y1={base} y2={base} stroke="currentColor" opacity="0.3" />
        {curve.map((c, i) => (
          <g key={c.x}>
            <rect x={cx(i) - bw / 2} y={sy(c.p)} width={bw} height={Math.max(0, base - sy(c.p))} rx="2"
              fill={c.x === actual ? 'var(--accent)' : 'currentColor'} opacity={c.x === actual ? 1 : 0.25} />
            {(i % every === 0 || c.x === actual) && label(c.x, cx(i), 'middle', c.x === actual)}
          </g>
        ))}
      </svg>
    );
  }
  const span = Math.max(1e-9, x1 - x0);
  const sx = (x: number) => pad + ((x - x0) / span) * (W - 2 * pad);
  const line = curve.map((c, i) => `${i ? 'L' : 'M'}${sx(c.x).toFixed(1)},${sy(c.p).toFixed(1)}`).join(' ');
  const area = `${line} L${sx(x1).toFixed(1)},${base} L${sx(x0).toFixed(1)},${base} Z`;
  const ax = sx(Math.min(x1, Math.max(x0, props.actual)));
  const mx = sx(Math.min(x1, Math.max(x0, props.mean)));
  return (
    <svg class="loot-bell" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Chance of each number of drops">
      <path d={area} fill="currentColor" opacity="0.12" />
      <path d={line} fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.7" />
      <line x1={sx(x0)} x2={sx(x1)} y1={base} y2={base} stroke="currentColor" opacity="0.3" />
      <line x1={mx} x2={mx} y1={6} y2={base} stroke="currentColor" stroke-dasharray="3 3" opacity="0.5" />
      <line x1={ax} x2={ax} y1={2} y2={base} stroke="var(--accent)" stroke-width="2" />
      {label(x0, sx(x0), 'start')}
      {label(x1, sx(x1), 'end')}
      {Math.abs(ax - mx) > 30 && label(Math.round(props.mean), mx)}
      {label(actual, ax, 'middle', true)}
    </svg>
  );
}

/** Drop counts of the save's loot history for one target against what the drop chances predict. */
export function LuckPanel(props: { rc: RateContext; target: TargetLoot; history?: ThievingHistory; initialDrop?: string }) {
  const { rc, target: t, history: h } = props;
  const [pick, setPick] = useViewState<string | null>(`loot:${props.target.recipe}:luck:drop`, null, props.initialDrop);
  const rows = useMemo(() => {
    if (!h) return [];
    const order = { currency: 0, common: 1, rare: 2, completion: 3 } as const;
    return groups(t)
      .filter((g) => g.p > 0)
      .map((g) => {
        const qty = h.items[g.item] ?? h.currencies[g.item] ?? 0;
        const approx = g.qpd > 1.0001;
        const events = qty / (g.qpd || 1);
        const r = luck(g.p, h.timesLooted, events);
        return { g, qty, approx, events, r, expected: r.mean * g.qpd };
      })
      .sort((a, b) => order[a.g.kind] - order[b.g.kind] || b.g.p - a.g.p);
  }, [t, h]);
  if (!h) return <p class="muted">No loot history in this save for this target.</p>;
  const sel = rows.find((r) => r.g.item === pick);
  return (
    <div class="loot-luck">
      <p class="loot-line">
        {fmtNum(h.timesLooted)} successful steals · {fmtDur(h.timeSpentMs)} spent on this target since its history was last reset.
      </p>
      <p class="muted">
        Expected counts use today's drop chances and your current bonuses. Steals made with other bonuses or in an
        older game version can shift the result.
      </p>
      {rows.length === 0 ? (
        <p class="muted">Nothing to compare for this target.</p>
      ) : (
        <table class="data loot-table">
          <thead>
            <tr><th>Drop</th><th class="num">Got</th><th class="num">Expected</th><th>Players with fewer · same · more</th></tr>
          </thead>
          <tbody>
            {rows.map(({ g, qty, approx, expected, r }) => (
              <tr key={g.item} class={`clickable${pick === g.item ? ' selected' : ''}`} onClick={() => setPick(pick === g.item ? null : g.item)}>
                <td><ItemLabel name={dropName(rc, g.item)} icon={rc.ix.items.get(g.item)?.icon ?? rc.data.currencies.find((c) => c.id === g.item)?.icon} size={18} /></td>
                <td class="num">{fmtNum(qty)}</td>
                <td class="num">{approx ? '≈' : ''}{fmtNum(expected)}</td>
                <td class="loot-stand-cell">
                  <StandBar fewer={r.fewer} same={r.same} more={r.more} />
                  <span class="loot-stand-text">{approx ? '≈ ' : ''}{fmtPct(r.fewer, 0)} · {fmtPct(r.same, 0)} · {fmtPct(r.more, 0)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {sel && (
        <div class="loot-curve">
          <BellCurve curve={sel.r.curve} mean={sel.r.mean} actual={sel.events} />
          <div class="loot-line">
            {dropName(rc, sel.g.item)}: you got {fmtNum(Math.round(sel.events))} drop{Math.round(sel.events) === 1 ? '' : 's'}
            {sel.approx ? ' (≈, counted from the quantity)' : ''}, {fmtNum(sel.r.mean)} expected after {fmtNum(h.timesLooted)} successful steals.
            After as many steals, {fmtPct(sel.r.fewer, 0)} of players would have fewer, {fmtPct(sel.r.same, 0)} exactly as many
            and {fmtPct(sel.r.more, 0)} more.
          </div>
        </div>
      )}
    </div>
  );
}
