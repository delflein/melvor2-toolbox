import { ItemLabel } from '../../../components/kit.tsx';
import type { GearSlotCheck } from '../../../../engine/upgrades.ts';
import { costText, fmtGain, gainClass, obtainText } from './format.ts';

export function GearCheck(props: { slots: readonly GearSlotCheck[] }) {
  if (props.slots.length === 0) return null;
  return (
    <section class="improve-section">
      <h3>Gear check</h3>
      <table class="improve-table">
        <thead>
          <tr>
            <th>Slot</th>
            <th class="num">XP/h</th>
            <th class="num">Gold/h</th>
            <th>Cost</th>
            <th>How to obtain</th>
          </tr>
        </thead>
        <tbody>
          {props.slots.map((s) => (
            <>
              <tr key={s.slot} class={`improve-slot-row${s.locked ? ' improve-locked' : ''}`}>
                <td class="improve-name">
                  <span class="improve-slotname">{s.slotName}</span>
                  {s.locked ? (
                    <span class="improve-sub">Locked: {s.locked}</span>
                  ) : s.equipped ? (
                    <ItemLabel name={s.equipped.name} icon={s.equipped.icon} size={18} />
                  ) : (
                    <span class="improve-sub">Empty</span>
                  )}
                </td>
                {!s.locked && s.equipped && s.equippedContributionPct !== null && s.equippedContributionPct !== 0 ? (
                  <td class={`num ${gainClass(-s.equippedContributionPct)}`} title="Change in best XP/h if this item were removed, reversed">
                    {fmtGain(-s.equippedContributionPct)}
                  </td>
                ) : (
                  <td />
                )}
                <td />
                <td />
                <td class="improve-how">{s.bestOwnedEquipped ? 'best owned equipped' : ''}</td>
              </tr>
              {!s.locked &&
                s.swaps.map((w) => (
                  <tr key={`${s.slot}:${w.item}`} class="improve-swap-row">
                    <td class="improve-name improve-indent">
                      <ItemLabel name={w.name} icon={w.icon} size={18} />
                    </td>
                    <td class={`num ${gainClass(w.xpGainPct)}`}>{fmtGain(w.xpGainPct)}</td>
                    <td class={`num ${gainClass(w.goldGainPct)}`}>{fmtGain(w.goldGainPct)}</td>
                    <td class="improve-cost">{costText(w.cost)}</td>
                    <td class="improve-how">{obtainText(w.methods)}</td>
                  </tr>
                ))}
            </>
          ))}
        </tbody>
      </table>
    </section>
  );
}
