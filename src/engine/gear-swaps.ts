/**
 * Gear swaps for one thieving target (Loot tab -> target detail).
 *
 * For every unlocked thieving toolbelt slot and every item the player owns (bank) that fits it and is not equipped,
 * the target is recomputed with that item in the slot (replacing what is there). A swap is listed when it improves at
 * least one of: success chance, death chance per hour, rare / completion drops per hour, gold per hour, XP per hour,
 * or the time to finish an open mastery task this target advances. The rest of each swap is shown as it is, losses
 * included: the player decides.
 */
import type { Item } from '../data/types.ts';
import { computeMastery } from './mastery.ts';
import { computeSkillRates } from './rates/index.ts';
import { strictRequirements, toolbeltSwapContext } from './upgrades.ts';
import { itemName, type RateContext } from './rates/common.ts';
import { thievingLoot, type TargetLoot } from './thieving-loot.ts';

const THIEVING = 'MelvorBase:Thieving';
/** Relative changes below this are noise. */
export const REL_EPS = 0.005;

export interface Change { before: number; after: number }

export interface SwapDrop { item: string; kind: 'rare' | 'completion'; before: number; after: number }

export interface SwapTask { taskId: string; name: string; points: number; before: number; after: number }

export interface GearSwap {
  slot: string;
  slotName: string;
  /** Item taken out (null: the slot is empty now). */
  out: { item: string; name: string; icon?: string } | null;
  in: { item: string; name: string; icon?: string };
  success: Change;
  deathPerHour: Change;
  xpPerHour: Change;
  gpPerHour: Change;
  /** Rare and completion drops whose rate changes (per hour). */
  drops: SwapDrop[];
  /** Open mastery tasks this target advances: hours to finish here. */
  tasks: SwapTask[];
  /** Names of what gets better, e.g. ["rare drops", "gold"]. */
  better: string[];
  /** Names of what gets worse. */
  worse: string[];
}

/** Relative change, signed so that positive helps. From 0, any increase counts as +100 %. */
export const rel = (c: Change, higherIsBetter = true): number => {
  if (c.before === c.after) return 0;
  const d = c.before === 0 ? Math.sign(c.after) : (c.after - c.before) / Math.abs(c.before);
  return higherIsBetter ? d : -d;
};

/** Hours to finish each open task on this target, by task id. */
function taskHours(rc: RateContext, recipe: string): Map<string, { name: string; points: number; hours: number }> {
  const out = new Map<string, { name: string; points: number; hours: number }>();
  const v = computeMastery(rc, THIEVING, { path: false });
  const row = computeSkillRates(rc, THIEVING).rows.find((r) => r.actionId === recipe);
  if (!v || !row || !(row.actionsPerHour > 0)) return out;
  for (const a of v.rowTasks[recipe] ?? []) out.set(a.taskId, { name: a.name, points: a.points, hours: a.actionsToFinish / row.actionsPerHour });
  return out;
}

const rareDrops = (t: TargetLoot) => {
  const m = new Map<string, { kind: 'rare' | 'completion'; perHour: number }>();
  for (const d of t.drops) {
    if (d.kind !== 'rare' && d.kind !== 'completion') continue;
    const k = `${d.kind}:${d.item}`;
    m.set(k, { kind: d.kind, perHour: (m.get(k)?.perHour ?? 0) + d.perHour });
  }
  return m;
};

const cache = new WeakMap<RateContext, Map<string, GearSwap[]>>();

/** Owned toolbelt items that would change something on `recipe`, best rare-drop gain first. */
export function gearSwaps(rc: RateContext, recipe: string): GearSwap[] {
  let m = cache.get(rc);
  if (!m) cache.set(rc, (m = new Map()));
  const hit = m.get(recipe);
  if (hit) return hit;

  const base = thievingLoot(rc, recipe)[0];
  const found: { g: GearSwap; dropGain: number }[] = [];
  if (!base || !base.unlocked) { m.set(recipe, []); return []; }
  const baseDrops = rareDrops(base);
  const baseTasks = taskHours(rc, recipe);

  const sk = rc.ix.skills.get(THIEVING);
  const equipped = rc.player.toolbelt[THIEVING] ?? {};
  const equippedIds = new Set(Object.values(equipped).filter((e) => e.quantity > 0).map((e) => e.item));
  const owned: Item[] = [];
  for (const [id, n] of Object.entries(rc.player.bank.totals)) {
    if (!(n > 0) || equippedIds.has(id)) continue;
    const it = rc.ix.items.get(id);
    if (it?.capabilities?.toolbelt?.bonuses?.length) owned.push(it);
  }

  for (const sid of sk?.toolbeltSlots ?? []) {
    const slot = rc.ix.toolbeltSlots.get(sid);
    if (!slot || !strictRequirements(rc, slot.unlockRequirements).met) continue;
    const cur = equipped[sid];
    for (const item of owned) {
      const tb = item.capabilities!.toolbelt!;
      if (tb.fitsInSlot !== slot.fitsType || !strictRequirements(rc, tb.requirements).met) continue;
      const rc2 = toolbeltSwapContext(rc, THIEVING, sid, item, rc.player.bank.totals[item.id] ?? 1);
      const after = thievingLoot(rc2, recipe)[0];
      // Taking out the lockpick / key can lock a chest: not a swap for this target.
      if (!after || !after.unlocked) continue;
      const afterDrops = rareDrops(after);
      const drops: SwapDrop[] = [];
      for (const k of new Set([...baseDrops.keys(), ...afterDrops.keys()])) {
        const b = baseDrops.get(k), a = afterDrops.get(k);
        const c = { before: b?.perHour ?? 0, after: a?.perHour ?? 0 };
        if (Math.abs(rel(c)) > REL_EPS) drops.push({ item: k.slice(k.indexOf(':') + 1), kind: (b ?? a)!.kind, ...c });
      }
      const afterTasks = baseTasks.size ? taskHours(rc2, recipe) : new Map<string, { name: string; points: number; hours: number }>();
      const tasks: SwapTask[] = [];
      for (const [id, b] of baseTasks) {
        const a = afterTasks.get(id);
        if (!a || !Number.isFinite(b.hours) || !Number.isFinite(a.hours)) continue;
        if (Math.abs(rel({ before: b.hours, after: a.hours }, false)) > REL_EPS) tasks.push({ taskId: id, name: b.name, points: b.points, before: b.hours, after: a.hours });
      }
      const success = { before: base.successPerAttempt, after: after.successPerAttempt };
      const deathPerHour = { before: base.survival.deathChancePerHour, after: after.survival.deathChancePerHour };
      const xpPerHour = { before: base.xpPerHour, after: after.xpPerHour };
      const gpPerHour = { before: base.gpPerHour, after: after.gpPerHour };

      const better: string[] = [], worse: string[] = [];
      const judge = (name: string, d: number) => { if (d > REL_EPS) better.push(name); else if (d < -REL_EPS) worse.push(name); };
      judge('success', rel(success));
      // Death chance: compare absolute (from 0 any increase matters).
      if (deathPerHour.after < deathPerHour.before - 1e-4) better.push('survival');
      else if (deathPerHour.after > deathPerHour.before + 1e-4) worse.push('survival');
      const dropGain = drops.reduce((s, d) => s + rel(d), 0);
      if (drops.some((d) => rel(d) > REL_EPS)) better.push('rare drops');
      if (drops.some((d) => rel(d) < -REL_EPS)) worse.push('rare drops');
      judge('gold', rel(gpPerHour));
      judge('XP', rel(xpPerHour));
      if (tasks.some((t) => t.after < t.before)) better.push('mastery tasks');
      if (tasks.some((t) => t.after > t.before)) worse.push('mastery tasks');
      if (!better.length) continue;

      const curItem = cur ? rc.ix.items.get(cur.item) : undefined;
      found.push({ dropGain, g: {
        slot: sid,
        slotName: slot.name ?? sid.replace(/^.*:/, ''),
        out: cur ? { item: cur.item, name: curItem?.name ?? itemName(rc.ix, cur.item), ...(curItem?.icon ? { icon: curItem.icon } : {}) } : null,
        in: { item: item.id, name: item.name, ...(item.icon ? { icon: item.icon } : {}) },
        success, deathPerHour, xpPerHour, gpPerHour,
        drops: drops.sort((a, b) => rel(b) - rel(a)),
        tasks: tasks.sort((a, b) => (b.before - b.after) - (a.before - a.after)),
        better, worse,
      } });
    }
  }
  const taskSaved = (g: GearSwap) => g.tasks.reduce((s, t) => s + (t.before - t.after), 0);
  found.sort((a, b) => b.dropGain - a.dropGain || taskSaved(b.g) - taskSaved(a.g) || rel(b.g.gpPerHour) - rel(a.g.gpPerHour) || rel(b.g.xpPerHour) - rel(a.g.xpPerHour));
  const out = found.map((x) => x.g);
  m.set(recipe, out);
  return out;
}
