/**
 * Dashboard "Suggested goals" (SPEC Dashboard #3): max N options, dismissible, never orders.
 *
 * Kinds
 *  - guild-rank: the next Mastery Guild rank of a skill is close: missing points <= NEAR_RANK_FRACTION of the rank's threshold
 *    or <= NEAR_RANK_POINTS. Skipped when the skill's guild status is uncertain and the rank might already be reached.
 *  - upgrade   : an obtainable-now upgrade (shop purchase / toolbelt item / potion) with a positive effect on a skill
 *    (src/engine/upgrades.ts: improveSkill). "Obtainable now" is defined there.
 *
 * Score (higher = suggested first), documented and deliberately simple:
 *
 *     score = impactPct / (costHours + 0.25)
 *
 *   impactPct : relative gain of the skill's best xp/h row in percent points (what-if through the modifier engine; for a guild rank
 *               the rank's own bonuses are added as a what-if; ranks whose bonus does not touch rates get GUILD_BASE_IMPACT).
 *               Upgrades that only raise gold/h count with their gold gain at half weight.
 *   costHours : time-equivalent of the price. Gold / sell value of consumed items divided by the best net gold/h of any skill
 *               (at least MIN_GP_PER_HOUR). Loot costs LOOT_HOURS, crafting from the bank costs its inputs' value, owned costs
 *               OWNED_HOURS. Guild ranks: missing points * HOURS_PER_GUILD_POINT.
 *
 * At most one goal per (kind, skill) so the list is not three variants of the same thing. Dismissed ids are skipped, the next
 * best moves up. Goal ids are stable: "upgrade:<upgrade id>" and "guild:<rank id>".
 */
import type { MasteryRank } from '../data/types.ts';
import { pointsForRank, taskState } from './modifiers.ts';
import { RATE_ENGINES } from './rates/index.ts';
import { skillName, type RateContext } from './rates/common.ts';
import { baseRates, describeBonuses, improveSkill, whatIfRates, deltaOf, type UpgradeImpact } from './upgrades.ts';
import type { ModifierSource } from './modifiers.ts';

export const NEAR_RANK_FRACTION = 0.2;
export const NEAR_RANK_POINTS = 3;
const GUILD_BASE_IMPACT = 0.5;
const HOURS_PER_GUILD_POINT = 0.25;
const LOOT_HOURS = 1;
const OWNED_HOURS = 0.05;
const MIN_GP_PER_HOUR = 20_000;
const SCORE_FLOOR_HOURS = 0.25;

export interface Goal {
  /** Stable id for dismissing. */
  id: string;
  kind: 'guild-rank' | 'upgrade';
  skill: string;
  skillName: string;
  title: string;
  /** One line: what it gives. */
  gives: string;
  /** One line: how to get it ("Buy for 10,000 gold", "Craft from bank: ...", "Loot from ..."; guild: points and tasks). */
  how: string;
  /** Relative best-xp/h gain in percent points (0 when it only affects other things). */
  impactPct: number;
  costHours: number;
  score: number;
  /** Item / purchase icon when known. */
  icon?: string;
}

export interface GoalOptions {
  /** Maximum number of goals (default 3). */
  max?: number;
  /** Stable goal ids the user dismissed. */
  dismissed?: ReadonlySet<string>;
}

function referenceGpPerHour(rc: RateContext, skills: string[]): number {
  let best = MIN_GP_PER_HOUR;
  for (const s of skills) best = Math.max(best, baseRates(rc, s).metrics.bestGold?.netGpPerHour ?? 0);
  return best;
}

function upgradeCostHours(u: UpgradeImpact, gpPerHour: number): number {
  switch (u.cost.kind) {
    case 'owned': return OWNED_HOURS;
    case 'loot': return LOOT_HOURS;
    default: return u.cost.gp / gpPerHour;
  }
}

const guildImpactCache = new WeakMap<RateContext, Map<string, number>>();

const pct1 = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

/** Suggested goals for the dashboard, best first. */
export function suggestedGoals(rc: RateContext, opts: GoalOptions = {}): Goal[] {
  const max = opts.max ?? 3;
  const dismissed = opts.dismissed ?? new Set<string>();
  const skills = rc.data.skills.filter((s) => !s.isCombat && RATE_ENGINES[s.id]).map((s) => s.id);
  const gpPerHour = referenceGpPerHour(rc, skills);
  const goals: Goal[] = [];

  // ---- upgrades obtainable now, best per skill
  for (const skill of skills) {
    const imp = improveSkill(rc, skill, { contributions: false });
    let best: Goal | null = null;
    for (const u of imp.upgrades) {
      const impact = Math.max(u.xpGainPct * 100, u.xpGainPct > 0 ? 0 : u.goldGainPct * 50);
      const hours = upgradeCostHours(u, gpPerHour);
      const score = impact / (hours + SCORE_FLOOR_HOURS);
      const id = `upgrade:${u.id}`;
      if (dismissed.has(id) || !(impact > 0)) continue;
      if (best && best.score >= score) continue;
      best = {
        id, kind: 'upgrade', skill, skillName: skillName(rc.ix, skill),
        title: `${u.name} — ${u.xpGainPct > 0 ? `${pct1(u.xpGainPct)} ${skillName(rc.ix, skill)} XP/h` : `${pct1(u.goldGainPct)} ${skillName(rc.ix, skill)} gold/h`}`,
        gives: `${u.gives} -> ${u.xpGainPct > 0 ? `${pct1(u.xpGainPct)} best XP/h` : `${pct1(u.goldGainPct)} best gold/h`} in ${skillName(rc.ix, skill)}`,
        how: u.cost.kind === 'owned' ? `Owned: equip in ${u.slot ? rc.ix.toolbeltSlots.get(u.slot)?.name ?? u.slot : 'toolbelt'}` : u.methods[0]!.how,
        impactPct: impact, costHours: hours, score, icon: u.icon,
      };
    }
    if (best) goals.push(best);
  }

  // ---- near Mastery Guild ranks
  for (const skill of rc.data.skills) {
    const g = rc.guild[skill.id];
    if (!g || !g.totalPoints) continue;
    const ranks = (skill.order.masteryGuildRanks ?? [])
      .map((id) => rc.ix.masteryRanks.get(id))
      .filter((r): r is MasteryRank => !!r)
      .sort((a, b) => a.pointPercentRequired - b.pointPercentRequired);
    const next = ranks[g.rankIndex + 1];
    if (!next) continue;
    const need = pointsForRank(g.totalPoints, next.pointPercentRequired);
    const missing = need - g.points;
    if (missing <= 0 || g.maxPoints >= need) continue; // reached already, or maybe reached (uncertain tasks)
    if (missing > need * NEAR_RANK_FRACTION && missing > NEAR_RANK_POINTS) continue;
    const id = `guild:${next.id}`;
    if (dismissed.has(id)) continue;

    // What the rank gives: its bonuses, evaluated through the engine for skills with a rate engine.
    const bonuses = rc.data.mastery.bonuses.filter((b) => b.skill === skill.id && (b.requirements ?? []).some((r) => r.type === 'MelvorBase:MasteryGuildRank' && r.rank === next.id));
    const values = bonuses.flatMap((b) => b.rewards?.bonuses ?? []);
    const rewards = bonuses.flatMap((b) => [...(b.rewards?.items ?? []).map((i) => `${i.quantity}x ${rc.ix.items.get(i.item)?.name ?? i.item}`), ...(b.rewards?.currencies ?? []).map((c) => `${c.quantity} ${c.currency.replace(/^.*:/, '')}`)]);
    let impact = GUILD_BASE_IMPACT;
    const adds: ModifierSource[] = bonuses.filter((b) => b.rewards?.bonuses?.length).map((b) => ({
      id: `mastery:${b.id}`, kind: 'mastery-rank', label: `Mastery Guild: ${next.name} (${skill.name})`, values: b.rewards!.bonuses!, multiplier: 1,
    }));
    if (RATE_ENGINES[skill.id] && adds.length) {
      // The what-if only depends on the rank, not on the dismissed list: cache per context.
      let cache = guildImpactCache.get(rc);
      if (!cache) guildImpactCache.set(rc, (cache = new Map()));
      let xpGain = cache.get(next.id);
      if (xpGain === undefined) {
        xpGain = deltaOf(baseRates(rc, skill.id).metrics, whatIfRates(rc, skill.id, { add: adds }).metrics).xpGainPct;
        cache.set(next.id, xpGain);
      }
      if (xpGain > 0) impact = xpGain * 100;
    }
    const hours = missing * HOURS_PER_GUILD_POINT;
    const open = rc.data.mastery.tasks
      .filter((t) => t.skill === skill.id && !t.inactive && skill.masteryTaskIds.includes(t.id) && taskState(t, rc.player, rc.data) === 'no')
      .map((t) => ({ t, pts: rc.data.mastery.categories.find((c) => c.id === t.category)?.basePoints ?? 0 }))
      .sort((a, b) => b.pts - a.pts);
    const picks: string[] = [];
    let covered = 0;
    for (const { t, pts } of open) {
      if (covered >= missing || picks.length >= 3) break;
      picks.push(`${t.customDescription ?? t.id.replace(/^.*:/, '')} (${pts} pts)`);
      covered += pts;
    }
    const gives = [values.length ? describeBonuses(values) : '', ...rewards].filter(Boolean).join(', ') || 'a new guild rank';
    goals.push({
      id, kind: 'guild-rank', skill: skill.id, skillName: skill.name,
      title: `${next.name} rank — ${missing} point${missing === 1 ? '' : 's'} away`,
      gives: `${gives} (${skill.name} Mastery Guild)`,
      how: `${missing} more guild points (${g.points}/${need})${picks.length ? `, e.g. ${picks.join('; ')}` : ''} - see the ${skill.name} Mastery tab`,
      impactPct: impact, costHours: hours, score: impact / (hours + SCORE_FLOOR_HOURS),
    });
  }

  goals.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return goals.slice(0, max);
}
