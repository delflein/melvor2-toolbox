/** Skill page: header (level, mastery) and tabs XP / Gold / Mastery / Improve (+ Loot for thieving). Always opens on XP. */
import { useEffect, useMemo } from 'preact/hooks';
import { useViewState } from '../state/viewState.ts';
import { computeSkillRates } from '../../engine/rates/index.ts';
import { skillGrid } from '../../engine/skill-grid.ts';
import { fmtNum, fmtPct } from '../format.ts';
import { Bar, Empty, Tabs } from '../components/kit.tsx';
import { Icon } from '../components/Icon.tsx';
import { useApp } from '../state/app.tsx';
import { useRateContext } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { shortName } from '../state/skills.ts';
import { RatesTab, type SortState } from './skill/RatesTab.tsx';
import { MasteryTab } from './skill/MasteryTab.tsx';
import { ImproveTab } from './skill/ImproveTab.tsx';
import { LootTab } from './skill/loot/LootTab.tsx';
import './skill/skill.css';

export type SkillTab = 'xp' | 'gold' | 'mastery' | 'improve' | 'loot';
const TABS = [
  { id: 'xp', label: 'XP' },
  { id: 'gold', label: 'Gold' },
  { id: 'mastery', label: 'Mastery' },
  { id: 'improve', label: 'Improve' },
] as const;
const LOOT_TAB = { id: 'loot', label: 'Loot' } as const;
const THIEVING = 'MelvorBase:Thieving';

export function SkillPage(props: {
  skillId: string;
  /** From the route (#/skill/<id>/<actionId>): select this row in the XP tab and open its detail. */
  actionId?: string;
  /** Test hooks: initial UI state. */
  initialTab?: SkillTab;
  initialBankOnly?: boolean;
  initialSelected?: string | null;
  initialSort?: SortState;
  initialQuery?: string;
  initialHunt?: boolean;
}) {
  const { data, player } = useApp();
  const rc = useRateContext();
  // Remembered per skill: coming back (back button, sidebar) reopens the tab and search the user left.
  const [tab, setTab] = useViewState<SkillTab>(`skill:${props.skillId}:tab`, 'xp', props.initialTab);
  const [query, setQuery] = useViewState(`skill:${props.skillId}:query`, '', props.initialQuery);
  // A route action (from search) opens the XP tab and clears any filter so the row is visible.
  useEffect(() => {
    if (!props.actionId) return;
    setTab('xp');
    setQuery('');
  }, [props.actionId]);

  const tile = useMemo(() => (data && player ? skillGrid(data, player).find((t) => t.id === props.skillId) : undefined), [data, player, props.skillId]);
  const rates = useMemo(() => (rc ? computeSkillRates(rc, props.skillId) : null), [rc, props.skillId]);

  const name = tile?.name ?? shortName(props.skillId);
  if (!data || !player || !rc) {
    return (
      <section>
        <h1>{name}</h1>
        <Empty>No save loaded. <a href={hrefFor.import()}>Import a save</a> to see this skill.</Empty>
      </section>
    );
  }
  const m = tile?.mastery;
  const supported = !!rates && !rates.unsupported;

  return (
    <section>
      <div class="skillpage-head">
        <Icon res={tile?.icon} label={name} size={40} />
        <div>
          <h1>{name}</h1>
          <div class="skillpage-sub">Level {tile?.level ?? player.skills[props.skillId]?.level ?? 1}</div>
        </div>
        {tile && (
          <div class="skillpage-prog">
            <Bar value={tile.fraction} />
            <div class="skillpage-sub">
              {tile.nextLevelXp == null
                ? `${fmtNum(tile.xp)} XP, max level`
                : `${fmtNum(tile.xpIntoLevel)} / ${fmtNum(tile.xpForNextLevel)} XP to level ${tile.level + 1}`}
            </div>
          </div>
        )}
        {m && (
          <div class="skillpage-mastery">
            <div>
              Mastery {m.uncertain ? '≥ ' : ''}{fmtNum(m.points)} / {fmtNum(m.totalPoints)} pts ({fmtPct(m.fraction, 0)})
            </div>
            <div class="skillpage-sub">{m.rankName ? `Rank: ${m.rankName}` : 'No rank yet'}</div>
          </div>
        )}
      </div>
      {!supported ? (
        <p class="muted">{rates?.unsupported ?? 'No rates available for this skill.'}</p>
      ) : (
        <>
          <Tabs tabs={props.skillId === THIEVING ? [...TABS, LOOT_TAB] : TABS} value={tab} onChange={setTab} />
          {tab === 'xp' || tab === 'gold' ? (
            <RatesTab
              key={`${props.skillId}:${tab}`}
              rc={rc}
              skillId={props.skillId}
              rates={rates!}
              mode={tab}
              initialBankOnly={props.initialBankOnly}
              initialSelected={props.initialSelected}
              initialSort={props.initialSort}
              initialHunt={props.initialHunt}
              actionId={props.actionId}
              query={query}
              onQuery={setQuery}
            />
          ) : tab === 'mastery' ? (
            <MasteryTab skillId={props.skillId} />
          ) : tab === 'loot' && props.skillId === THIEVING ? (
            <LootTab />
          ) : (
            <ImproveTab skillId={props.skillId} />
          )}
        </>
      )}
    </section>
  );
}
