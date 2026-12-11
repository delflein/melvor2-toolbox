import type { PlayerSummary } from '../../../engine/summary.ts';
import { Icon } from '../../components/Icon.tsx';
import { Expander, Stat } from '../../components/kit.tsx';
import { fmtGp, fmtNum, fmtRate } from '../../format.ts';
import type { IconOf } from './CompareTable.tsx';
import './friends.css';

/** Read-only view of one summary (a friend's snapshot). */
export function SummaryView(props: { summary: PlayerSummary; iconOf?: IconOf }) {
  const s = props.summary;
  const belts = s.skills.filter((k) => k.belt?.length);
  return (
    <div class="friends-summary">
      <div class="friends-head">
        <span class="who">{s.name}</span>
        <span class="muted">{s.mode} · saved {new Date(s.ts).toLocaleString()}</span>
      </div>
      <div class="friends-totals card">
        <Stat label="Total level" value={fmtNum(s.totalLevel)} />
        <Stat label="Combat level" value={fmtNum(s.combatLevel)} />
        <Stat label="Gold" value={fmtGp(s.gold)} />
        {s.bankValue != null && <Stat label="Bank value" value={fmtGp(s.bankValue)} hint="Gold plus item sell values" />}
        <Stat label="Pets" value={fmtNum(s.pets)} />
      </div>
      <table class="data friends-table">
        <thead>
          <tr>
            <th>Skill</th>
            <th class="num">Level</th>
            <th class="num">XP</th>
            <th class="num">Mastery points</th>
            <th>Rank</th>
            <th>Best action</th>
          </tr>
        </thead>
        <tbody>
          {s.skills.map((k) => (
            <tr key={k.id}>
              <td>
                <span class="friends-skill">
                  <Icon res={props.iconOf?.(k.id)} label={k.name} size={18} />
                  {k.name}
                </span>
              </td>
              <td class="num">{fmtNum(k.level)}</td>
              <td class="num">{fmtNum(k.xp)}</td>
              <td class="num">{k.masteryTotal ? `${fmtNum(k.masteryPoints ?? 0)} / ${fmtNum(k.masteryTotal)}` : '–'}</td>
              <td class="muted">{k.rank ?? '–'}</td>
              <td class="muted">{k.best ? `${k.best.name} (${fmtRate(k.best.xpPerHour)} xp/h)` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {belts.length > 0 && (
        <Expander summary={<span>Toolbelt</span>}>
          <ul class="friends-belt">
            {belts.map((k) => (
              <li key={k.id}>
                {k.name}: {k.belt!.join(', ')}
              </li>
            ))}
          </ul>
        </Expander>
      )}
    </div>
  );
}
