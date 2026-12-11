import { useMemo } from 'preact/hooks';
import { Icon } from '../components/Icon.tsx';
import { Empty, Stat, Tabs } from '../components/kit.tsx';
import { bankOverview, itemDetail, type BankStack } from '../../engine/bank.ts';
import { fmtGp, fmtNum } from '../format.ts';
import { useApp } from '../state/app.tsx';
import { useRateContext } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { timeAgo } from '../state/time.ts';
import { BankDetail } from './bank/BankDetail.tsx';
import './bank/bank.css';
import { useViewState } from '../state/viewState.ts';

type SortKey = 'value' | 'quantity' | 'name';
const cmp: Record<SortKey, (a: BankStack, b: BankStack) => number> = {
  value: (a, b) => b.stackValue - a.stackValue,
  quantity: (a, b) => b.quantity - a.quantity,
  name: (a, b) => a.name.localeCompare(b.name),
};

export function BankPage(props: { itemId?: string; initialTab?: number; initialFilter?: string }) {
  const { player, previous, data } = useApp();
  const rc = useRateContext();
  const [tab, setTab] = useViewState<number | null>('bank:tab', null, props.initialTab);
  const [sort, setSort] = useViewState<SortKey>('bank:sort', 'value');
  const [filter, setFilter] = useViewState('bank:filter', '', props.initialFilter);
  const overview = useMemo(() => (rc ? bankOverview(rc, previous ?? undefined) : null), [rc, previous]);
  const detail = useMemo(() => (rc && props.itemId ? itemDetail(rc, props.itemId) : null), [rc, props.itemId]);

  if (!data) return <section><h1>Bank</h1><Empty>Game data is not loaded.</Empty></section>;
  if (!player || !rc || !overview) {
    return (
      <section>
        <h1>Bank</h1>
        <Empty>No save loaded. <a href={hrefFor.import()}>Import a save</a> to see your bank.</Empty>
      </section>
    );
  }

  const ix = rc.ix;
  const known = !!props.itemId && ix.items.has(props.itemId);
  const owningTab = props.itemId ? overview.tabs.find((t) => t.stacks.some((s) => s.item === props.itemId))?.index : undefined;
  const active = tab ?? owningTab ?? 0;
  const curTab = overview.tabs[active] ?? overview.tabs[0];
  const q = filter.trim().toLowerCase();
  const source = q ? overview.tabs.flatMap((t) => t.stacks).filter((s) => s.name.toLowerCase().includes(q)) : (curTab?.stacks ?? []);
  const stacks = [...source].sort(cmp[sort]);
  const ch = overview.change;
  const th = (k: SortKey, label: string, cls = '') => (
    <th class={`sortable ${cls}`} onClick={() => setSort(k)} aria-sort={sort === k ? 'descending' : undefined}>
      {label}{sort === k ? ' ▾' : ''}
    </th>
  );

  return (
    <section>
      <div class="bank-head">
        <div>
          <h1>Bank</h1>
          <div class="bank-total" title="Gold plus items at sell value">{fmtGp(overview.totalValue)}</div>
          <div class="muted">gold {fmtGp(overview.gold)} · items {fmtGp(overview.itemsValue)}</div>
        </div>
        <div class="bank-block">
          <h3>Since previous import</h3>
          {ch ? (
            <>
              <Stat
                label={timeAgo(ch.previousTimestamp, Date.now())}
                value={<span class={ch.totalValueDelta > 0 ? 'pos' : ch.totalValueDelta < 0 ? 'neg' : ''}>{fmtGp(ch.totalValueDelta, { signed: true })}</span>}
              />
              <div class="muted">gold {fmtGp(ch.goldDelta, { signed: true })} · items {fmtGp(ch.itemsValueDelta, { signed: true })}</div>
            </>
          ) : (
            <span class="muted">No previous import to compare with.</span>
          )}
        </div>
        <div class="bank-block">
          <h3>Value per tab</h3>
          <ul>
            {overview.tabs.map((t) => (
              <li key={t.index}><span>{t.label}</span><span>{fmtGp(t.value)}</span></li>
            ))}
          </ul>
        </div>
        <div class="bank-block">
          <h3>Top 5 by value</h3>
          <ul>
            {overview.topHoldings.map((s) => (
              <li key={s.item}>
                <a href={hrefFor.bank(s.item)}>{s.name}</a>
                <span>{fmtGp(s.stackValue)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div class={`bank-layout${props.itemId ? ' with-detail' : ''}`}>
        <div>
          <Tabs
            tabs={overview.tabs.map((t) => ({ id: String(t.index), label: `${t.label} · ${fmtGp(t.value)}` }))}
            value={String(active)}
            onChange={(id) => { setTab(Number(id)); setFilter(''); }}
          />
          <div class="bank-tools">
            <input type="search" placeholder="Filter all tabs by name" value={filter} onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)} />
            <span class="muted">{stacks.length} stacks{q ? ' across all tabs' : ''}</span>
          </div>
          {stacks.length === 0 ? (
            <Empty>{q ? 'No item matches the filter.' : 'This tab is empty.'}</Empty>
          ) : (
            <table class="data bank-table">
              <thead>
                <tr>
                  {th('name', 'Item')}
                  {th('quantity', 'Quantity', 'num')}
                  <th class="num">Each</th>
                  {th('value', 'Stack value', 'num')}
                </tr>
              </thead>
              <tbody>
                {stacks.map((s) => (
                  <tr
                    key={s.item}
                    class={`clickable${s.item === props.itemId ? ' selected' : ''}`}
                    onClick={() => { location.hash = hrefFor.bank(s.item); }}
                  >
                    <td><a href={hrefFor.bank(s.item)}><Icon res={s.icon} label={s.name} size={20} />{s.name}</a></td>
                    <td class="num">{fmtNum(s.quantity)}</td>
                    <td class="num muted">{fmtNum(s.unitValue)}</td>
                    <td class="num">{fmtGp(s.stackValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {props.itemId && (known && detail ? <BankDetail detail={detail} ix={ix} /> : <p class="muted">Unknown item: {props.itemId}</p>)}
      </div>
    </section>
  );
}
