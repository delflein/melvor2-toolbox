import { useMemo } from 'preact/hooks';
import { improveSkill } from '../../../engine/upgrades.ts';
import { missingBonuses } from '../../../engine/potential.ts';
import { fmtGp, fmtRate } from '../../format.ts';
import { Empty } from '../../components/kit.tsx';
import { useRateContext } from '../../state/engine.ts';
import { BonusBreakdown, type BreakdownInitial } from './improve/BonusBreakdown.tsx';
import { GearCheck } from './improve/GearCheck.tsx';
import { UpgradeImpactList } from './improve/UpgradeImpact.tsx';
import './improve/improve.css';

export function ImproveTab(props: { skillId: string; initial?: BreakdownInitial }) {
  const rc = useRateContext();
  const imp = useMemo(() => (rc ? improveSkill(rc, props.skillId) : null), [rc, props.skillId]);
  const pot = useMemo(() => (rc && imp && !imp.unsupported ? missingBonuses(rc, props.skillId) : undefined), [rc, imp, props.skillId]);
  if (!imp) return <Empty>No save loaded. Import one to see what would improve this skill.</Empty>;
  if (imp.unsupported) return <Empty>Improvement analysis is not available for this skill yet.</Empty>;
  const { bestXp, bestGold } = imp.base;
  return (
    <div class="improve">
      {bestXp ? (
        <div class="improve-keys">
          <div class="improve-key">
            <div class="improve-key-l">Best XP/h</div>
            <div class="improve-key-v">{fmtRate(bestXp.xpPerHour)}</div>
            <div class="improve-key-s">{bestXp.name}</div>
          </div>
          {bestGold && (
            <div class="improve-key">
              <div class="improve-key-l">Best net gold/h</div>
              <div class="improve-key-v">{fmtGp(bestGold.netGpPerHour)}/h</div>
              <div class="improve-key-s">{bestGold.name}</div>
            </div>
          )}
          <div class="improve-key">
            <div class="improve-key-l">Obtainable upgrades</div>
            <div class="improve-key-v">{imp.upgrades.length}</div>
            <div class="improve-key-s">percentages below are measured against the best rows</div>
          </div>
        </div>
      ) : (
        <p class="muted">No unlocked action to measure against yet.</p>
      )}
      <BonusBreakdown rows={imp.bonusBreakdown} potential={pot} initial={props.initial} stateKey={`skill:${props.skillId}:improve`} />
      <UpgradeImpactList upgrades={imp.upgrades} />
      <GearCheck slots={imp.gearCheck} />
    </div>
  );
}
