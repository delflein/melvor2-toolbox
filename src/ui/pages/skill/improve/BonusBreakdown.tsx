import { ItemLabel } from '../../../components/kit.tsx';
import type { BonusStatRow } from '../../../../engine/upgrades.ts';
import type { MissingEntry, MissingSlotGroup, SkillPotential, StatPotential } from '../../../../engine/potential.ts';
import { GROUP_LABEL, fmtStat, type StatRefLike } from './format.ts';
import { useViewState } from '../../../state/viewState.ts';

/** Test hook: which parts start expanded. `stats`: stat labels (or 'all'); `slots`: also expand the slot groups. */
export interface BreakdownInitial { stats?: readonly string[] | 'all'; slots?: boolean }

const Chev = (props: { open: boolean }) => <span class="improve-chev" aria-hidden="true">{props.open ? '▾' : '▸'}</span>;

function MissingLine(props: { stat: string; e: MissingEntry; refx?: StatRefLike; indent?: boolean }) {
  const { e } = props;
  return (
    <tr class={`improve-miss${props.indent ? ' improve-miss-sub' : ''}`}>
      <td>
        <ItemLabel name={e.label} icon={e.icon} size={16} />
      </td>
      <td class="num">{fmtStat(props.stat, e.value, props.refx)}</td>
      <td class="improve-req">{e.requirement}</td>
    </tr>
  );
}

function SlotLine(props: { stat: string; g: MissingSlotGroup; refx?: StatRefLike; open?: boolean; stateKey?: string }) {
  const [open, setOpen] = useViewState(props.stateKey ?? null, false, props.open);
  const { g } = props;
  const multi = g.all.length > 1;
  return (
    <>
      <tr class={`improve-miss improve-miss-slot${multi ? ' improve-toggle' : ''}`} onClick={multi ? () => setOpen(!open) : undefined}>
        <td>
          {multi ? <Chev open={open} /> : <span class="improve-chev" />}
          <span class="improve-slotname">{g.slot.name}:</span> <ItemLabel name={g.best.label} icon={g.best.icon} size={16} />
          {multi && <span class="improve-more"> +{g.all.length - 1} more</span>}
        </td>
        <td class="num">{fmtStat(props.stat, g.best.value, props.refx)}</td>
        <td class="improve-req">{g.best.requirement}</td>
      </tr>
      {open && g.all.map((e) => <MissingLine key={`${g.slot.id}:${e.id}`} stat={props.stat} e={e} refx={props.refx} indent />)}
    </>
  );
}

function StatBlock(props: { row: BonusStatRow; pot?: StatPotential; open?: boolean; slotsOpen?: boolean; stateKey?: string }) {
  const { row: r, pot } = props;
  const [open, setOpen] = useViewState(props.stateKey ? `${props.stateKey}:stat:${r.stat}` : null, false, props.open || undefined);
  const ref: StatRefLike | undefined = r.statRef;
  const hasMax = !!pot && Math.abs(pot.maxPossible - r.total) > 1e-9;
  const missing = pot ? pot.missing : [];
  const slots = pot ? pot.slots : [];
  const hasBody = r.groups.length > 0 || missing.length > 0 || slots.length > 0;
  return (
    <div class={`improve-stat${open ? ' open' : ''}`}>
      <button class="improve-stat-head" onClick={() => setOpen(!open)} aria-expanded={open} disabled={!hasBody}>
        {hasBody ? <Chev open={open} /> : <span class="improve-chev" />}
        <span class="improve-stat-name">{r.stat}</span>
        <span class="improve-stat-total num">{fmtStat(r.stat, r.total, ref)}</span>
        {hasMax && <span class="improve-stat-max" title="Total if every missing bonus listed below were added (best item per slot)">max {fmtStat(r.stat, pot!.maxPossible, ref)}</span>}
      </button>
      {open && (
        <table class="improve-kv">
          <tbody>
            {r.groups.length > 0 && (
              <tr class="improve-subhead"><td colSpan={3}>Active</td></tr>
            )}
            {r.groups.flatMap((g) =>
              g.sources.map((s, i) => (
                <tr key={`${g.group}:${s.label}`} class="improve-own">
                  <td>
                    <span class="improve-grp">{i === 0 ? GROUP_LABEL[g.group] : ''}</span>
                    {s.label}
                  </td>
                  <td class="num">{fmtStat(r.stat, s.value, ref)}</td>
                  <td />
                </tr>
              )),
            )}
            {(missing.length > 0 || slots.length > 0) && (
              <tr class="improve-subhead"><td colSpan={3}>Missing</td></tr>
            )}
            {missing.map((e) => <MissingLine key={e.id} stat={r.stat} e={e} refx={ref} />)}
            {slots.map((g) => <SlotLine key={g.slot.id} stat={r.stat} g={g} refx={ref} open={props.slotsOpen} stateKey={props.stateKey ? `${props.stateKey}:slot:${r.stat}:${g.slot.id}` : undefined} />)}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function BonusBreakdown(props: { rows: readonly BonusStatRow[]; potential?: SkillPotential; initial?: BreakdownInitial; /** Prefix for remembering which stats are expanded. */ stateKey?: string }) {
  const rows = props.rows.filter((r) => r.groups.length > 0 || Math.abs(r.total) > 1e-9 || (props.potential?.stats[r.stat]?.maxPossible ?? 0) !== r.total);
  const init = props.initial;
  return (
    <section class="improve-section">
      <h3>Bonus breakdown</h3>
      {rows.length === 0 ? (
        <p class="muted">No active bonuses for this skill.</p>
      ) : (
        rows.map((r) => (
          <StatBlock
            key={r.stat}
            row={r}
            pot={props.potential?.stats[r.stat]}
            open={init?.stats === 'all' || !!init?.stats?.includes(r.stat)}
            slotsOpen={init?.slots}
            stateKey={props.stateKey}
          />
        ))
      )}
    </section>
  );
}
