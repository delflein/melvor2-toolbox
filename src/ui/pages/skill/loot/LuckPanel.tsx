import { useMemo, useState } from 'preact/hooks';
import type { RateContext } from '../../../../engine/rates/index.ts';
import { dropName, luck, type DropStat, type TargetLoot } from '../../../../engine/thieving-loot.ts';
import type { ThievingHistory } from '../../../../model/player.ts';
import { fmtDur, fmtNum, fmtPct } from '../../../format.ts';
import { ItemLabel } from '../../../components/kit.tsx';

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

/** Bell curve of the number of drop events with the player's count marked. Colours follow the theme. */
export function BellCurve(props: { curve: { x: number; p: number }[]; mean: number; actual: number }) {
  const W = 360;
  const H = 96;
  const pad = 6;
  const { curve } = props;
  if (curve.length < 2) return null;
  const x0 = curve[0]!.x;
  const x1 = curve[curve.length - 1]!.x;
  const span = Math.max(1e-9, x1 - x0);
  const maxP = Math.max(...curve.map((c) => c.p), 1e-12);
  const sx = (x: number) => pad + ((x - x0) / span) * (W - 2 * pad);
  const sy = (p: number) => H - 14 - (p / maxP) * (H - 24);
  const line = curve.map((c, i) => `${i ? 'L' : 'M'}${sx(c.x).toFixed(1)},${sy(c.p).toFixed(1)}`).join(' ');
  const area = `${line} L${sx(x1).toFixed(1)},${H - 14} L${sx(x0).toFixed(1)},${H - 14} Z`;
  const ax = sx(Math.min(x1, Math.max(x0, props.actual)));
  const mx = sx(Math.min(x1, Math.max(x0, props.mean)));
  return (
    <svg class="loot-bell" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Distribution of the number of drops">
      <path d={area} fill="currentColor" opacity="0.12" />
      <path d={line} fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.7" />
      <line x1={sx(x0)} x2={sx(x1)} y1={H - 14} y2={H - 14} stroke="currentColor" opacity="0.3" />
      <line x1={mx} x2={mx} y1={6} y2={H - 14} stroke="currentColor" stroke-dasharray="3 3" opacity="0.5" />
      <line x1={ax} x2={ax} y1={2} y2={H - 14} stroke="var(--accent)" stroke-width="2" />
      <text x={sx(x0)} y={H - 2} font-size="10" fill="currentColor" opacity="0.6">{fmtNum(x0)}</text>
      <text x={sx(x1)} y={H - 2} font-size="10" fill="currentColor" opacity="0.6" text-anchor="end">{fmtNum(x1)}</text>
      <text x={mx} y={H - 2} font-size="10" fill="currentColor" opacity="0.6" text-anchor="middle">{fmtNum(props.mean)}</text>
    </svg>
  );
}

/** Drop counts of the save's loot history for one target against what the drop chances predict. */
export function LuckPanel(props: { rc: RateContext; target: TargetLoot; history?: ThievingHistory; initialDrop?: string }) {
  const { rc, target: t, history: h } = props;
  const [pick, setPick] = useState<string | null>(props.initialDrop ?? null);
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
            <tr><th>Drop</th><th class="num">Got</th><th class="num">Expected</th><th class="num">Percentile</th></tr>
          </thead>
          <tbody>
            {rows.map(({ g, qty, approx, expected, r }) => (
              <tr key={g.item} class={`clickable${pick === g.item ? ' selected' : ''}`} onClick={() => setPick(pick === g.item ? null : g.item)}>
                <td><ItemLabel name={dropName(rc, g.item)} icon={rc.ix.items.get(g.item)?.icon ?? rc.data.currencies.find((c) => c.id === g.item)?.icon} size={18} /></td>
                <td class="num">{fmtNum(qty)}</td>
                <td class="num">{approx ? '≈' : ''}{fmtNum(expected)}</td>
                <td class="num">{approx ? '≈' : ''}{fmtPct(r.percentile, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {sel && (
        <div class="loot-curve">
          <BellCurve curve={sel.r.curve} mean={sel.r.mean} actual={sel.events} />
          <div class="loot-line">
            {dropName(rc, sel.g.item)}: {fmtNum(sel.events)} drop{Math.round(sel.events) === 1 ? '' : 's'} {sel.approx ? '(≈, from quantity) ' : ''}
            against {fmtNum(sel.r.mean)} expected over {fmtNum(h.timesLooted)} successful steals. Luckier than {fmtPct(sel.r.percentile, 0)} of players
            {sel.r.atLeast < 0.5 ? `; ${fmtPct(sel.r.atLeast, 1)} would have this many or more` : ''}.
          </div>
        </div>
      )}
    </div>
  );
}
