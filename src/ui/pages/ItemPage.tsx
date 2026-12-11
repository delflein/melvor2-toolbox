import { useMemo } from 'preact/hooks';
import { Icon } from '../components/Icon.tsx';
import { Empty } from '../components/kit.tsx';
import { itemDetail } from '../../engine/bank.ts';
import { downstreamTree, upstreamTree } from '../../engine/paths.ts';
import { fmtGp, fmtNum } from '../format.ts';
import { useApp } from '../state/app.tsx';
import { useRateContext } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { ItemFacts } from './bank/BankDetail.tsx';
import { DownList, UpList } from './item/Trees.tsx';
import './bank/bank.css';
import './item/item.css';

export function ItemPage(props: { itemId: string }) {
  const { player, data } = useApp();
  const rc = useRateContext();
  const known = !!rc && rc.ix.items.has(props.itemId);
  const trees = useMemo(
    () => (rc && known ? { down: downstreamTree(rc, props.itemId), up: upstreamTree(rc, props.itemId), detail: itemDetail(rc, props.itemId) } : null),
    [rc, known, props.itemId],
  );

  if (!data) return <section><h1>Item</h1><Empty>Game data is not loaded.</Empty></section>;
  if (!player || !rc) {
    return <section><h1>Item</h1><Empty>No save loaded. <a href={hrefFor.import()}>Import a save</a> to see how this item connects to your recipes.</Empty></section>;
  }
  if (!trees) return <section><h1>Item</h1><p class="muted">Unknown item: {props.itemId}</p></section>;

  const { down, up, detail: d } = trees;
  return (
    <section>
      <div class="item-head">
        <h1><Icon res={d.icon} label={d.name} size={36} />{d.name}</h1>
        <div class="item-facts-line">
          Sell value {fmtGp(d.sellValue)} each · owned {fmtNum(d.owned)} · stack {fmtGp(d.stackValue)}
        </div>
        <a href={hrefFor.bank(d.item)}>In the Bank</a>
      </div>
      <div class="item-cols">
        <div class="card item-section">
          <h2>Becomes</h2>
          <DownList node={down} />
        </div>
        <div class="card item-section">
          <h2>Made from</h2>
          <UpList node={up} />
        </div>
        <div class="card bank-detail item-facts">
          <ItemFacts detail={d} ix={rc.ix} />
        </div>
      </div>
    </section>
  );
}
