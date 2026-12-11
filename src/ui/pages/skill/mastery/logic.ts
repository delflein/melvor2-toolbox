import type { MasteryChain, MasteryTaskView, MasteryView, TaskEstimate } from '../../../../engine/mastery.ts';

export type MasterySort = 'time' | 'pph' | 'done';

export const SORT_OPTIONS: readonly { id: MasterySort; label: string }[] = [
  { id: 'time', label: 'Fastest to finish' },
  { id: 'pph', label: 'Points per hour' },
  { id: 'done', label: 'Closest to done' },
];

export interface ChainRow {
  chain: MasteryChain;
  /** The chain's next uncompleted tier. */
  task: MasteryTaskView;
  /** Estimate shown (bank-only: the bank's own when feasible, else the unrestricted one). */
  est: TaskEstimate;
  /** Bank-only and the bank cannot finish the task: `est` is the "if resources were available" estimate. */
  infeasible: boolean;
}

/** Chains whose next tier has a time estimate, sorted. Chains whose next tier is a requirement task are not here. */
export function chainRows(view: MasteryView, sort: MasterySort): { rows: ChainRow[]; done: MasteryChain[] } {
  const rows: ChainRow[] = [];
  const done: MasteryChain[] = [];
  for (const chain of view.chains) {
    if (chain.done || chain.currentIndex == null) { done.push(chain); continue; }
    const task = chain.tiers[chain.currentIndex]!;
    const infeasible = view.bankOnly && task.bank?.feasible !== true;
    const est = infeasible ? (task.ideal ?? task.estimate) : task.estimate;
    if (!est) continue;
    rows.push({ chain, task, est, infeasible });
  }
  const key = (r: ChainRow): number => (sort === 'time' ? r.est.hoursToFinish : sort === 'pph' ? -r.est.pointsPerHour : -r.task.fraction);
  const num = (n: number) => (Number.isNaN(n) ? Infinity : n);
  rows.sort((a, b) => Number(!!a.est.locked) - Number(!!b.est.locked) || Number(a.infeasible) - Number(b.infeasible) || num(key(a)) - num(key(b)));
  return { rows, done };
}
