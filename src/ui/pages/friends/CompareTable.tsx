import type { PlayerSummary, SkillSummary } from '../../../engine/summary.ts';
import { Icon } from '../../components/Icon.tsx';
import { fmtGp, fmtNum, fmtRate } from '../../format.ts';
import './friends.css';

export type IconOf = (skillId: string) => string | undefined;

/** Class for "my" value relative to theirs: higher is .pos, lower is .neg, equal or unknown is plain. */
export function diffClass(mine: number | undefined, theirs: number | undefined): string {
  if (mine == null || theirs == null || mine === theirs) return '';
  return mine > theirs ? 'pos' : 'neg';
}

const dash = '–';
const num = (n: number | undefined, f: (n: number) => string = fmtNum) => (n == null ? dash : f(n));

function Total(props: { label: string; mine?: number; theirs?: number; fmt?: (n: number) => string }) {
  const f = props.fmt ?? fmtNum;
  return (
    <div class="friends-total">
      <span class="label">{props.label}</span>
      <span class="vals">
        <span class={diffClass(props.mine, props.theirs)}>{num(props.mine, f)}</span>
        <span class="them">{num(props.theirs, f)}</span>
      </span>
    </div>
  );
}

/** Side-by-side comparison; differences are coloured from the left (your) side's perspective. */
export function CompareTable(props: { mine: PlayerSummary; theirs: PlayerSummary; iconOf?: IconOf }) {
  const { mine, theirs } = props;
  const mineBy = new Map(mine.skills.map((s) => [s.id, s]));
  const theirsBy = new Map(theirs.skills.map((s) => [s.id, s]));
  const ids = [...mine.skills.map((s) => s.id), ...theirs.skills.map((s) => s.id).filter((id) => !mineBy.has(id))];
  const rows = ids.map((id) => ({ id, a: mineBy.get(id), b: theirsBy.get(id) }));
  const mastery = (s?: SkillSummary) => (s?.masteryTotal ? `${fmtNum(s.masteryPoints ?? 0)} / ${fmtNum(s.masteryTotal)}` : dash);
  const best = (s?: SkillSummary) => (s?.best ? fmtRate(s.best.xpPerHour) : dash);
  return (
    <div class="friends-compare">
      <p class="muted">
        <strong>{mine.name}</strong> (you) against <strong>{theirs.name}</strong>. Green: you are ahead, red: behind.
      </p>
      <div class="friends-totals card">
        <Total label="Total level" mine={mine.totalLevel} theirs={theirs.totalLevel} />
        <Total label="Combat level" mine={mine.combatLevel} theirs={theirs.combatLevel} />
        <Total label="Gold" mine={mine.gold} theirs={theirs.gold} fmt={fmtGp} />
        <Total label="Bank value" mine={mine.bankValue} theirs={theirs.bankValue} fmt={fmtGp} />
        <Total label="Pets" mine={mine.pets} theirs={theirs.pets} />
      </div>
      <table class="data friends-table">
        <thead>
          <tr>
            <th rowSpan={2}>Skill</th>
            <th class="num sep" colSpan={2}>Level</th>
            <th class="num sep" colSpan={2}>XP</th>
            <th class="num sep" colSpan={2}>Mastery points</th>
            <th class="num sep" colSpan={2}>Best xp/h</th>
          </tr>
          <tr>
            {[0, 1, 2, 3].flatMap((i) => [
              <th key={`a${i}`} class="num sep">You</th>,
              <th key={`b${i}`} class="num">Them</th>,
            ])}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, a, b }) => (
            <tr key={id}>
              <td>
                <span class="friends-skill">
                  <Icon res={props.iconOf?.(id)} label={(a ?? b)!.name} size={18} />
                  {(a ?? b)!.name}
                </span>
              </td>
              <td class={`num sep ${diffClass(a?.level, b?.level)}`}>{num(a?.level)}</td>
              <td class="num them">{num(b?.level)}</td>
              <td class={`num sep ${diffClass(a?.xp, b?.xp)}`}>{num(a?.xp)}</td>
              <td class="num them">{num(b?.xp)}</td>
              <td class={`num sep ${diffClass(a?.masteryPoints, b?.masteryPoints)}`}>{mastery(a)}</td>
              <td class="num them">{mastery(b)}</td>
              <td class={`num sep ${diffClass(a?.best?.xpPerHour, b?.best?.xpPerHour)}`}>{best(a)}</td>
              <td class="num them">{best(b)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
