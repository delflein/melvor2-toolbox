/**
 * Condition + scaling evaluation (ModifierEntry: Value = BaseValue * Multiplier * ScalingFactor, or 0 while the
 * Condition is not met).
 *
 * Conditions present in the game data are all combat-state conditions (FightingSlayerTask, CombatInArea, UsingSpell,
 * PrayerActive, CharacterUsingStance/CombatStyle, EquipmentSlotEquipped). While skilling none of the combat-state ones can
 * be met, so they evaluate to inactive. EquipmentSlotEquipped is evaluated against the equipped combat gear.
 * Scaling: only "MelvorBase:Level" exists (factor = current level of an experience component).
 */
import type { ModifierValue } from '../../data/types.ts';
import type { PlayerState } from '../../model/player.ts';

type Typed = { type?: string; [key: string]: unknown };

const COMBAT_STATE_CONDITIONS = new Set([
  'MelvorBase:FightingSlayerTask', 'MelvorBase:CombatInArea', 'MelvorBase:UsingSpell', 'MelvorBase:PrayerActive',
  'MelvorBase:CharacterUsingStance', 'MelvorBase:CharacterUsingCombatStyle',
]);

export interface EvalNotes { add(note: string): void }

const entityOf = (component: unknown): string | undefined =>
  typeof component === 'string' ? component.split('/')[0] : undefined;

/** true = condition met, false = not met (value contributes 0). */
export function conditionMet(cond: unknown, player: PlayerState | undefined, notes?: EvalNotes): boolean {
  const c = cond as Typed;
  const type = c.type ?? '';
  if (COMBAT_STATE_CONDITIONS.has(type)) return false;
  if (type === 'MelvorBase:EquipmentSlotEquipped') {
    const slot = (c.slot as string | undefined) ?? '';
    return !!player?.equipment[slot];
  }
  notes?.add(`Unhandled condition type ${type}: treated as not met`);
  return false;
}

/** Scaling factor, or null when the scaling type is unknown. */
export function scalingFactor(scaling: unknown, player: PlayerState | undefined, notes?: EvalNotes): number | null {
  const s = scaling as Typed;
  const type = s.type ?? '';
  if (type === 'MelvorBase:Level') {
    const entity = entityOf(s.experience);
    return (entity && player?.skills[entity]?.level) || 1;
  }
  notes?.add(`Unhandled scaling type ${type}: value ignored`);
  return null;
}

/**
 * Resolves Condition and Scaling of each value: values whose condition is not met are dropped, scaling is folded
 * into `value`. The result carries no condition/scaling any more.
 */
export function resolveValues(values: readonly ModifierValue[], player: PlayerState | undefined, notes?: EvalNotes): ModifierValue[] {
  const out: ModifierValue[] = [];
  for (const v of values) {
    if (v.condition != null && !conditionMet(v.condition, player, notes)) continue;
    let value = v.value;
    if (v.scaling != null) {
      const f = scalingFactor(v.scaling, player, notes);
      if (f == null) continue;
      value *= f;
    }
    if (v.condition == null && v.scaling == null) { out.push(v); continue; }
    const { condition: _c, scaling: _s, ...rest } = v;
    out.push({ ...rest, value });
  }
  return out;
}
