/** Hunting row detail: every way to hunt this animal side by side, what bait does, and what the journal still gives. */
import { useMemo } from 'preact/hooks';
import type { ActionRate } from '../../../../engine/types.ts';
import type { RateContext } from '../../../../engine/rates/index.ts';
import { baitOf, huntingVariant, journalPlan } from '../../../../engine/rates/hunting.ts';
import { fmtDeltaPct, fmtGp, fmtHours, fmtNum, fmtRate } from '../../../format.ts';
import { ItemLabel } from '../../../components/kit.tsx';
import { hrefFor } from '../../../state/router.ts';
import './hunting.css';

const pct = (now: number, base: number): string => (base > 0 ? fmtDeltaPct((now / base - 1) * 100) : '—');

export function HuntingDetail(props: { rc: RateContext; row: ActionRate }) {
  const { rc, row } = props;
  const methods = row.methods ?? [];
  const id = row.method?.id ?? null;
  const more = useMemo(() => {
    const bait = baitOf(rc, row.actionId);
    return {
      bait,
      withBait: bait ? huntingVariant(rc, row.actionId, { method: id, bait: true }) : null,
      max: row.journal && row.journal.level < row.journal.maxLevel ? huntingVariant(rc, row.actionId, { method: id, level: row.journal.maxLevel }) : null,
      plan: journalPlan(rc, row.actionId, id),
    };
  }, [rc, row.actionId, id]);
  const bank = rc.player.bank.totals;
  const baitItem = more.bait ? rc.ix.items.get(more.bait) : undefined;
  const perCatch = more.withBait?.consumablesPerAction?.find((c) => c.item === more.bait)?.quantity ?? 0;
  const j = row.journal;

  return (
    <div class="hunting-detail">
      <section>
        <h4>Ways to hunt it</h4>
        <table class="skillpage-kv hunting-methods">
          <thead>
            <tr>
              <th>Method</th>
              <th class="num">XP/h</th>
              <th class="num">Net gold/h</th>
              <th class="num">Catches/h</th>
              <th class="num">Traps per catch</th>
              <th class="num">In bank</th>
              <th>Needs</th>
            </tr>
          </thead>
          <tbody>
            {methods.map((m) => {
              const it = m.item ? rc.ix.items.get(m.item) : undefined;
              const used = m.rate.inputsPerAction.find((i) => i.item === m.item)?.quantity;
              return (
                <tr key={m.id} class={`${m.available ? '' : 'hunting-locked'}${m.id === id ? ' hunting-used' : ''}`} title={m.id === id ? 'The numbers of this row' : undefined}>
                  <td>{m.item ? <a href={hrefFor.item(m.item)}><ItemLabel name={m.label} icon={it?.icon} size={18} /></a> : m.label}</td>
                  <td class="num">{fmtRate(m.rate.xpPerHour)}</td>
                  <td class="num">{fmtRate(m.rate.netGpPerHour)}</td>
                  <td class="num">{fmtNum(m.rate.actionsPerHour)}</td>
                  <td class="num">{used === undefined ? '—' : fmtNum(used)}</td>
                  <td class="num">{m.item ? fmtNum(bank[m.item] ?? 0, { compact: true }) : '—'}</td>
                  <td class="muted">{m.requirement}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        {j && (
          <>
            <h4>Journal level {j.level} of {j.maxLevel}</h4>
            {more.max ? (
              <p>
                At level {j.maxLevel}: {fmtNum(more.max.xpPerHour, { compact: true })} XP/h ({pct(more.max.xpPerHour, row.xpPerHour)}), {fmtGp(more.max.netGpPerHour)}/h.
                {more.plan && <span class="muted"> ≈{fmtHours(more.plan.hours)} or {fmtNum(more.plan.catches, { digits: 0 })} catches away with {row.method?.label}.</span>}
              </p>
            ) : (
              <p class="muted">Every journal bonus is active.</p>
            )}
          </>
        )}
        {more.bait && more.withBait && (
          <>
            <h4 class="skillpage-h4-gap">Bait</h4>
            <p>
              <a href={hrefFor.item(more.bait)}><ItemLabel name={baitItem?.name ?? more.bait} icon={baitItem?.icon} size={18} /></a>{' '}
              {pct(more.withBait.xpPerHour, row.xpPerHour)} XP/h, {fmtGp(more.withBait.netGpPerHour - row.netGpPerHour, { signed: true })}/h.
              <span class="muted"> Uses {fmtNum(perCatch)} per catch, {fmtNum(bank[more.bait] ?? 0)} in the bank. The table does not include bait.</span>
            </p>
          </>
        )}
      </section>
    </div>
  );
}
