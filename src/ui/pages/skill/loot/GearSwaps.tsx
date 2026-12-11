import { useMemo } from 'preact/hooks';
import type { RateContext } from '../../../../engine/rates/index.ts';
import { REL_EPS, gearSwaps, rel, type Change, type GearSwap } from '../../../../engine/gear-swaps.ts';
import { dropName } from '../../../../engine/thieving-loot.ts';
import { fmtDeltaPct, fmtGp, fmtHours, fmtNum, fmtPct, fmtRate } from '../../../format.ts';
import { ItemLabel } from '../../../components/kit.tsx';
import { fmtChance } from './format.ts';

const MAX_LINES = 4;

/** Change, coloured by whether it helps: percent of "now", percentage points for chances (`points`), "new" from 0. */
function Delta(props: { c: Change; higherIsBetter?: boolean; points?: boolean }) {
  const { before, after } = props.c;
  const r = rel(props.c, props.higherIsBetter !== false);
  const cls = (good: boolean) => `num ${good ? 'pos' : 'neg'}`;
  if (props.points) {
    const pp = (after - before) * 100;
    if (Math.abs(pp) < 0.01) return <td class="num muted">±0</td>;
    return <td class={cls(r > 0)}>{`${pp > 0 ? '+' : ''}${pp.toFixed(2)} pp`}</td>;
  }
  if (Math.abs(r) <= REL_EPS) return <td class="num muted">±0</td>;
  if (before === 0) return <td class={cls(r > 0)}>new</td>;
  return <td class={cls(r > 0)}>{fmtDeltaPct(((after - before) / Math.abs(before)) * 100)}</td>;
}

function Row(props: { label: preact.ComponentChildren; c: Change; fmt: (n: number) => string; higherIsBetter?: boolean; points?: boolean }) {
  return (
    <tr>
      <td>{props.label}</td>
      <td class="num">{props.fmt(props.c.before)}</td>
      <td class="num">{props.fmt(props.c.after)}</td>
      <Delta c={props.c} higherIsBetter={props.higherIsBetter} points={props.points} />
    </tr>
  );
}

function More(props: { n: number; what: string }) {
  return props.n > 0 ? <tr><td colSpan={4} class="loot-sub">+{props.n} more {props.what}</td></tr> : null;
}

function SwapCard(props: { rc: RateContext; g: GearSwap }) {
  const { rc, g } = props;
  const perHour = (n: number) => fmtNum(n, { digits: n < 10 ? 2 : 1 });
  return (
    <div class="loot-swap">
      <div class="loot-swap-head">
        {g.out ? <ItemLabel name={g.out.name} icon={g.out.icon} size={18} /> : <span class="muted">(empty)</span>}
        <span class="muted"> → </span>
        <ItemLabel name={g.in.name} icon={g.in.icon} size={18} />
        <span class="loot-sub"> · {g.slotName}</span>
      </div>
      <div class="loot-sub">
        Better: {g.better.join(', ')}
        {g.worse.length > 0 && <> · worse: {g.worse.join(', ')}</>}
      </div>
      <table class="skillpage-kv loot-swap-table">
        <thead>
          <tr><th /><th class="num">Now</th><th class="num">With swap</th><th class="num">Change</th></tr>
        </thead>
        <tbody>
          {g.success.before !== g.success.after && <Row label="Success" c={g.success} fmt={(n) => fmtPct(n)} points />}
          {g.deathPerHour.before !== g.deathPerHour.after && (g.deathPerHour.before > 0 || g.deathPerHour.after > 0) && (
            <Row label="Death chance per hour" c={g.deathPerHour} fmt={fmtChance} higherIsBetter={false} points />
          )}
          <Row label="XP/h" c={g.xpPerHour} fmt={fmtRate} />
          <Row label="Gold/h" c={g.gpPerHour} fmt={(n) => `${fmtGp(n)}/h`} />
          {g.drops.slice(0, MAX_LINES).map((d) => {
            const it = rc.ix.items.get(d.item);
            return <Row key={`${d.kind}:${d.item}`} label={<ItemLabel name={`${dropName(rc, d.item)} /h`} icon={it?.icon} size={16} />} c={d} fmt={perHour} />;
          })}
          <More n={g.drops.length - MAX_LINES} what="drops" />
          {g.tasks.slice(0, MAX_LINES).map((t) => (
            <Row key={t.taskId} label={<>{t.name} <span class="loot-sub">· {fmtNum(t.points)} pts</span></>} c={t} fmt={fmtHours} higherIsBetter={false} />
          ))}
          <More n={g.tasks.length - MAX_LINES} what="mastery tasks" />
        </tbody>
      </table>
    </div>
  );
}

/** Owned toolbelt items that would change something on this target (see engine/gear-swaps.ts). Hidden when there are none. */
export function GearSwapsSection(props: { rc: RateContext; recipe: string }) {
  const swaps = useMemo(() => gearSwaps(props.rc, props.recipe), [props.rc, props.recipe]);
  if (swaps.length === 0) return null;
  return (
    <section class="loot-section">
      <h4>Gear swaps (items you own)</h4>
      <p class="loot-line">Each swap on its own, against what you have equipped now. Mastery tasks: time to finish on this target.</p>
      <div class="loot-swaps">
        {swaps.map((g) => <SwapCard key={`${g.slot}:${g.in.item}`} rc={props.rc} g={g} />)}
      </div>
    </section>
  );
}
