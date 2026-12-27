import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Icon } from '../../components/Icon.tsx';
import { fmtDur, fmtGp, fmtNum, fmtPct, fmtRate } from '../../format.ts';
import { hrefFor } from '../../state/router.ts';
import type { DownstreamEdge, DownstreamNode, PathRowInfo, UpstreamEdge, UpstreamNode } from '../../../engine/paths.ts';
import type { ItemSource } from '../../../engine/bank.ts';

export const ItemLink = (p: { id: string; name: string; icon?: string; qty?: number; size?: number }) => (
  <a class="item-link item-label" href={hrefFor.item(p.id)}>
    <Icon res={p.icon} label={p.name} size={p.size ?? 18} />
    <span>{p.name}</span>
    {p.qty !== undefined && <span class="muted">×{fmtNum(p.qty)}</span>}
  </a>
);

function RowHead(p: { row: PathRowInfo }) {
  const r = p.row;
  return (
    <span class="item-skill" title={r.unlocked ? undefined : (r.lockedReason ?? `Needs level ${r.levelRequired}`)}>
      <Icon res={r.skillIcon} label={r.skillName} size={16} />
      <a href={hrefFor.skill(r.skill)}>{r.skillName}</a>
      <span class={r.unlocked ? 'muted' : 'item-lvl'}>lvl {r.levelRequired}</span>
      <span class="muted">{r.name}</span>
    </span>
  );
}

/** A collapsible branch: a header line plus (when `body` is given) an expandable body. */
function Branch(p: { head: ComponentChildren; body?: ComponentChildren; locked?: boolean; open?: boolean }) {
  const [open, setOpen] = useState(p.open ?? false);
  const expandable = p.body !== undefined && p.body !== null && p.body !== false;
  return (
    <li class={`item-branch${p.locked ? ' item-locked' : ''}`}>
      <div class="item-line">
        {expandable ? (
          <button class="item-chev" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button>
        ) : (
          <span class="item-chev" />
        )}
        {p.head}
      </div>
      {expandable && open && <div class="item-body">{p.body}</div>}
    </li>
  );
}

// ------------------------------------------------------------------ downstream

function DownEdge(p: { e: DownstreamEdge; open?: boolean }) {
  const e = p.e;
  const main = e.products.find((x) => x.item === e.mainProduct) ?? e.products[0]!;
  const extra = e.products.filter((x) => x !== main);
  const head = (
    <>
      <RowHead row={e} />
      {e.otherInputs.length > 0 && (
        <span class="item-others" title="Other inputs per 1 of the original item">
          <span class="muted">with</span>
          {e.otherInputs.map((o) => <ItemLink key={o.item} id={o.item} name={o.name} icon={o.icon} qty={o.quantity} size={16} />)}
        </span>
      )}
      <span class="muted">→</span>
      <ItemLink id={main.item} name={main.name} icon={main.icon} qty={main.quantity} />
      {extra.map((x) => <ItemLink key={x.item} id={x.item} name={x.name} icon={x.icon} qty={x.quantity} size={16} />)}
      <span class="item-num muted" title="Sell value of the products per 1 of the original item">{fmtGp(e.productValuePerUnit)}</span>
      <span class={`item-num ${e.extraGpPerHour > 0 ? 'pos' : e.extraGpPerHour < 0 ? 'neg' : ''}`} title={`Extra gold per hour of processing the whole chain so far (${fmtDur(e.chainTimeMs)} per unit)`}>
        {fmtGp(e.extraGpPerHour, { signed: true })}/h
      </span>
    </>
  );
  const hasKids = !!e.child && (e.child.children.length > 0 || e.child.truncated);
  return <Branch head={head} locked={!e.unlocked} open={p.open} body={hasKids ? <DownList node={e.child!} /> : undefined} />;
}

export function DownList(p: { node: DownstreamNode }) {
  if (p.node.children.length === 0) return <p class="muted item-empty">No recipe goes further from {p.node.name}.</p>;
  return <ul class="item-tree">{p.node.children.map((e) => <DownEdge key={e.skill + e.actionId} e={e} />)}</ul>;
}

// ------------------------------------------------------------------ upstream

function sourceLine(s: ItemSource): string {
  const parts: string[] = [];
  if (s.ratePerHour !== undefined) parts.push(`≈ ${fmtRate(s.ratePerHour)}`);
  if (s.chance !== undefined) parts.push(`${fmtPct(s.chance, s.chance < 0.01 ? 2 : 1)} chance`);
  if (s.method) parts.push(s.method);
  if ((s.kind === 'action' || s.kind === 'thieving') && !s.unlocked) parts.push(`lvl ${s.levelRequired ?? '?'}`);
  return parts.join(' · ');
}

function Sources(p: { sources: ItemSource[] }) {
  if (p.sources.length === 0) return <p class="muted item-empty">No known source in the game data.</p>;
  const shown = p.sources.slice(0, 4);
  return (
    <ul class="item-sources">
      {shown.map((s, i) => (
        <li key={i} class={s.unlocked === false ? 'item-locked' : ''}>
          {s.skill ? <a href={hrefFor.skill(s.skill, s.actionId)}>{s.name}</a> : <span>{s.name}</span>}
          <span class="muted">{s.kind === 'action' || s.kind === 'thieving' ? '' : `${s.kind} · `}{sourceLine(s)}</span>
        </li>
      ))}
      {p.sources.length > shown.length && <li class="muted">+{p.sources.length - shown.length} more in the facts below</li>}
    </ul>
  );
}

function UpInput(p: { i: UpstreamEdge['inputs'][number] }) {
  const i = p.i;
  const short = i.owned < i.qtyNeededPerOneTarget;
  const head = (
    <>
      <ItemLink id={i.item} name={i.name} icon={i.icon} qty={i.qtyNeededPerOneTarget} />
      <span class="muted">per 1</span>
      <span class={`item-num muted${short ? ' item-short' : ''}`} title="Owned in the bank">owned {fmtNum(i.owned)}</span>
      {i.cycle && <span class="muted">(already on this path)</span>}
    </>
  );
  const n = i.child;
  const body = n && !i.cycle ? (n.raw ? <Sources sources={n.gatherSources} /> : <UpBody node={n} />) : undefined;
  return <Branch head={head} body={body} open={n?.raw === true} />;
}

function UpRecipe(p: { e: UpstreamEdge; open?: boolean }) {
  const e = p.e;
  const head = (
    <>
      <RowHead row={e} />
      <span class="muted">makes {fmtNum(e.outputPerAction)}</span>
      {e.goldCost > 0 && <span class="muted">+ {fmtNum(e.goldCost)} gp per 1</span>}
    </>
  );
  return <Branch head={head} locked={!e.unlocked} open={p.open} body={<ul class="item-tree">{e.inputs.map((i) => <UpInput key={i.item} i={i} />)}</ul>} />;
}

/** Recipes of a non-raw node (plus its non-recipe sources, if any). */
function UpBody(p: { node: UpstreamNode }) {
  return (
    <>
      <ul class="item-tree">{p.node.recipes.map((e) => <UpRecipe key={e.skill + e.actionId} e={e} />)}</ul>
      {p.node.gatherSources.length > 0 && <Sources sources={p.node.gatherSources} />}
    </>
  );
}

export function UpList(p: { node: UpstreamNode; openFirst?: boolean }) {
  const n = p.node;
  if (n.recipes.length === 0) {
    return (
      <>
        <p class="muted item-empty">No recipe makes {n.name}{n.raw ? '; it is a raw material.' : '.'}</p>
        <Sources sources={n.gatherSources} />
      </>
    );
  }
  return (
    <>
      <ul class="item-tree">{n.recipes.map((e) => <UpRecipe key={e.skill + e.actionId} e={e} open={p.openFirst ?? true} />)}</ul>
      {n.gatherSources.length > 0 && <Sources sources={n.gatherSources} />}
    </>
  );
}
