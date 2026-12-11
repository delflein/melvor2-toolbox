import { useMemo } from 'preact/hooks';
import { computeMastery } from '../../../engine/mastery.ts';
import { Empty } from '../../components/kit.tsx';
import { useRateContext } from '../../state/engine.ts';
import { MasteryContent } from './mastery/MasteryView.tsx';
import type { MasterySort } from './mastery/logic.ts';
import { useViewState } from '../../state/viewState.ts';

/** Mastery Guild tab of the skill page. */
export function MasteryTab(props: { skillId: string; initialSort?: MasterySort; initialBankOnly?: boolean; openChains?: string[] }) {
  const rc = useRateContext();
  const [sort, setSort] = useViewState<MasterySort>(`skill:${props.skillId}:mastery:sort`, 'time', props.initialSort);
  const [bankOnly, setBankOnly] = useViewState(`skill:${props.skillId}:mastery:bankOnly`, false, props.initialBankOnly);
  const view = useMemo(() => (rc ? computeMastery(rc, props.skillId, { bankOnly }) : null), [rc, props.skillId, bankOnly]);
  if (!rc) return <Empty>No save loaded. <a href="#/import">Import a save</a> to see the Mastery Guild.</Empty>;
  if (!view) return <p class="muted">This skill has no Mastery Guild.</p>;
  return <MasteryContent view={view} sort={sort} bankOnly={bankOnly} onSort={setSort} onBankOnly={setBankOnly} openChains={props.openChains} itemName={(id) => rc.ix.items.get(id)?.name ?? id.replace(/^.*:/, '')} />;
}
