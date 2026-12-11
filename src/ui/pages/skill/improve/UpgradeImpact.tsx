import { Empty, ItemLabel } from '../../../components/kit.tsx';
import type { UpgradeImpact } from '../../../../engine/upgrades.ts';
import { costText, fmtGain, gainClass, obtainText } from './format.ts';

export function UpgradeImpactList(props: { upgrades: readonly UpgradeImpact[] }) {
  return (
    <section class="improve-section">
      <h3>Upgrade impact</h3>
      {props.upgrades.length === 0 ? (
        <Empty>No upgrade obtainable right now changes this skill's best rates.</Empty>
      ) : (
        <table class="improve-table">
          <thead>
            <tr>
              <th>Upgrade</th>
              <th class="num">XP/h</th>
              <th class="num">Net gold/h</th>
              <th>Cost</th>
              <th>How to obtain</th>
            </tr>
          </thead>
          <tbody>
            {props.upgrades.map((u) => (
              <tr key={u.id}>
                <td class="improve-name">
                  <ItemLabel name={u.name} icon={u.icon} size={18} />
                  {u.replaces && <span class="improve-sub">replaces {u.replaces.name}</span>}
                </td>
                <td class={`num ${gainClass(u.xpGainPct)}`}>{fmtGain(u.xpGainPct)}</td>
                <td class={`num ${gainClass(u.goldGainPct)}`}>{fmtGain(u.goldGainPct)}</td>
                <td class="improve-cost">{costText(u.cost)}</td>
                <td class="improve-how">{obtainText(u.methods)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
