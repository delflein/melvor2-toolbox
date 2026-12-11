import type { SkillTile } from '../../../engine/skill-grid.ts';
import { Bar } from '../../components/kit.tsx';
import { Icon } from '../../components/Icon.tsx';
import { fmtNum, fmtPct } from '../../format.ts';
import { hrefFor } from '../../state/router.ts';

export function SkillGrid(props: { tiles: SkillTile[] }) {
  return (
    <section class="card" aria-label="Skills">
      <h2>Skills</h2>
      <div class="dash-grid">
        {props.tiles.map((t) => (
          <a key={t.id} class="dash-tile" href={hrefFor.skill(t.id)} title={`${fmtNum(t.xp)} XP${t.nextLevelXp != null ? `, ${fmtNum(t.nextLevelXp - t.xp)} to next level` : ''}`}>
            <div class="dash-tile-top">
              <Icon res={t.icon} label={t.name} size={20} />
              <span>{t.name}</span>
              <span class="lvl">{t.level}</span>
            </div>
            <Bar value={t.fraction} tone={t.nextLevelXp == null ? 'ok' : 'accent'} title={fmtPct(t.fraction)} />
            <div class="dash-tile-m">
              {t.mastery ? (
                <>
                  <span title={t.mastery.uncertain ? 'Some tasks could not be read from the save' : undefined}>
                    {t.mastery.uncertain ? '≥ ' : ''}{fmtNum(t.mastery.points)}/{fmtNum(t.mastery.totalPoints)} pts
                  </span>
                  <span>{t.mastery.rankName ?? 'no rank'}</span>
                </>
              ) : (
                <span>&nbsp;</span>
              )}
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
