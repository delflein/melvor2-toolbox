/** Thieving "Loot" tab: overview of every target, detail (drops, survival, stealth, access, bonuses, luck) of the selected one. */
import { useMemo } from 'preact/hooks';
import { thievingLoot, type TargetLoot } from '../../../../engine/thieving-loot.ts';
import { fmtGp, fmtNum, fmtPct, fmtRate } from '../../../format.ts';
import { Empty } from '../../../components/kit.tsx';
import { Icon } from '../../../components/Icon.tsx';
import { useRateContext } from '../../../state/engine.ts';
import { TargetDetail } from './TargetDetail.tsx';
import { fmtChance, typeLabel } from './format.ts';
import './loot.css';
import { useViewState } from '../../../state/viewState.ts';

type Key = 'game' | 'success' | 'now' | 'ever' | 'stages' | 'death' | 'xp' | 'gold';
const COLS: { key: Key; label: string; title?: string }[] = [
  { key: 'success', label: 'Success', title: 'Success chance with your current stealth' },
  { key: 'now', label: 'Best now', title: 'Success with every missing stealth source you can already use' },
  { key: 'ever', label: 'Best ever', title: 'Success with every stealth source in the game' },
  { key: 'stages', label: 'Stages' },
  { key: 'death', label: 'Death/h', title: 'Chance of dying within one hour (food used while it lasts)' },
  { key: 'xp', label: 'XP/h' },
  { key: 'gold', label: 'Gold/h' },
];

const value = (t: TargetLoot, k: Key): number => {
  switch (k) {
    case 'success': return t.successPerAttempt;
    case 'now': return t.stealth.bestNowSuccess;
    case 'ever': return t.stealth.bestEverSuccess;
    case 'stages': return t.stages;
    case 'death': return t.survival.deathChancePerHour;
    case 'xp': return t.xpPerHour;
    case 'gold': return t.gpPerHour;
    default: return 0;
  }
};

export function LootTab(props: { initialSelected?: string | null; initialSort?: { key: Key; dir: 1 | -1 }; initialLuck?: boolean; initialDrop?: string }) {
  const rc = useRateContext();
  const loot = useMemo(() => (rc ? thievingLoot(rc) : []), [rc]);
  const [selected, setSelected] = useViewState<string | null>('skill:MelvorBase:Thieving:loot:selected', null, props.initialSelected);
  const [sort, setSort] = useViewState<{ key: Key; dir: 1 | -1 }>('skill:MelvorBase:Thieving:loot:sort', { key: 'game', dir: 1 }, props.initialSort);
  if (!rc) return <Empty>No save loaded. Import one to see thieving loot.</Empty>;
  if (loot.length === 0) return <Empty>No thieving targets in the game data.</Empty>;

  const recipes = new Map(rc.data.recipes.thieving.map((r) => [r.id, r]));
  const names = new Map([...recipes].map(([id, r]) => [id, r.name]));
  const rows = sort.key === 'game' ? loot : [...loot].sort((a, b) => (value(a, sort.key) - value(b, sort.key)) * sort.dir || 0);
  const click = (k: Key) => setSort((s) => (s.key === k ? (s.dir === 1 ? { key: k, dir: -1 } : { key: 'game', dir: 1 }) : { key: k, dir: -1 }));
  const unlockedRows = sort.key === 'game' ? rows : [...rows.filter((r) => r.unlocked), ...rows.filter((r) => !r.unlocked)];
  const cell = (t: TargetLoot, k: Key): string => {
    switch (k) {
      case 'success': return fmtPct(t.successPerAttempt);
      case 'now': return fmtPct(t.stealth.bestNowSuccess);
      case 'ever': return fmtPct(t.stealth.bestEverSuccess);
      case 'stages': return fmtNum(t.stages);
      case 'death': return fmtChance(t.survival.deathChancePerHour);
      case 'xp': return fmtRate(t.xpPerHour);
      default: return fmtGp(t.gpPerHour) + '/h';
    }
  };
  return (
    <div class="loot">
      <p class="muted loot-note">Odds for your current stealth, stages, stun time and fortune. Click a target to open its drops, survival and stealth right below it.</p>
      <div class="loot-scroll">
      <table class="data loot-overview">
        <thead>
          <tr>
            <th>Target</th>
            {COLS.map((c) => (
              <th key={c.key} class="num sortable" title={c.title} onClick={() => click(c.key)}>
                {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {unlockedRows.flatMap((t) => {
            const r = recipes.get(t.recipe);
            const open = selected === t.recipe;
            const type = typeLabel(r?.recipeType ?? '');
            const row = (
              <tr
                key={t.recipe}
                class={`clickable${t.unlocked ? '' : ' locked'}${open ? ' selected' : ''}`}
                aria-expanded={open}
                onClick={(e) => {
                  const el = e.currentTarget as HTMLElement;
                  setSelected(open ? null : t.recipe);
                  // Closing a detail above this row shifts it up; keep the clicked row on screen.
                  requestAnimationFrame(() => el.scrollIntoView?.({ block: 'nearest' }));
                }}
              >
                <td>
                  <span class="skillpage-action">
                    <Icon res={r?.icon} label={r?.name ?? t.recipe} size={22} />
                    <span>
                      {r?.name ?? t.recipe} <span class="loot-type">{type}</span>
                      {!t.unlocked && <span class="skillpage-sub-line">{t.lockedByAccess ? t.lockedReason : `Requires level ${t.levelRequired}`}</span>}
                    </span>
                  </span>
                </td>
                {COLS.map((c) => (
                  <td key={c.key} class={`num${c.key === 'death' && t.survival.deathChancePerHour >= 0.05 ? ' loot-risk' : ''}`}>{cell(t, c.key)}</td>
                ))}
              </tr>
            );
            if (!open) return [row];
            return [
              row,
              <tr key={`${t.recipe}#detail`} class="loot-detail-row">
                <td colSpan={COLS.length + 1}>
                  <div class="loot-detail-wrap">
                    {t.unlocked ? null : <p class="muted">Locked: {t.lockedByAccess ? t.lockedReason : `requires level ${t.levelRequired}`}. Numbers show what you would get once it is unlocked.</p>}
                    <TargetDetail key={t.recipe} rc={rc} t={t} name={names.get(t.recipe) ?? t.recipe} names={names} initialLuck={props.initialLuck} initialDrop={props.initialDrop} />
                  </div>
                </td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
      </div>
    </div>
  );
}
