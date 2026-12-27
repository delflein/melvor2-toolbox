import type { ComponentChildren } from 'preact';
import { Icon } from '../../components/Icon.tsx';
import { ItemLabel } from '../../components/kit.tsx';
import { fmtDur, fmtGp, fmtNum, fmtPct, fmtRate } from '../../format.ts';
import { hrefFor } from '../../state/router.ts';
import type { GameIndex } from '../../../data/load.ts';
import type { ItemDetail, ItemSource, ItemUse, ProcessingChain } from '../../../engine/bank.ts';
import { itemName, skillName } from '../../../engine/rates/common.ts';

interface Ctx { ix: GameIndex }

const Item = ({ ix, id, qty }: Ctx & { id: string; qty?: number }) => (
  <a class="item-link" href={hrefFor.item(id)}>
    <ItemLabel name={itemName(ix, id)} icon={ix.items.get(id)?.icon} qty={qty !== undefined ? fmtNum(qty) : undefined} size={18} />
  </a>
);
const SkillLink = (p: { id: string; name: string }) => <a href={hrefFor.skill(p.id)}>{p.name}</a>;

function Section(props: { title: string; children: ComponentChildren }) {
  return (
    <>
      <h3>{props.title}</h3>
      {props.children}
    </>
  );
}

function UseRow({ u, ix }: Ctx & { u: ItemUse }) {
  return (
    <li>
      <ItemLabel name={u.name} icon={u.icon} size={18} />
      <SkillLink id={u.skill} name={u.skillName} />
      <span class="muted">
        {fmtNum(u.quantityPerAction)} per action
        {u.unlocked ? `, ${fmtNum(u.quantityPerHour)}/h, stack covers ${fmtNum(u.actionsFromStock)} actions` : `, needs level ${u.levelRequired} (${u.levelsAway} away)`}
      </span>
      {u.outputs.length > 0 && (
        <span class="muted">
          makes {u.outputs.map((o) => `${fmtNum(o.quantity)} ${itemName(ix, o.item)}`).join(', ')}
        </span>
      )}
    </li>
  );
}

function sourceText(s: ItemSource, ix: GameIndex): string {
  const parts: string[] = [];
  if (s.ratePerHour !== undefined) parts.push(`≈ ${fmtRate(s.ratePerHour)}`);
  if (s.chance !== undefined) parts.push(`${fmtPct(s.chance, s.chance < 0.01 ? 2 : 1)} chance`);
  if (s.quantityPer !== undefined && s.ratePerHour === undefined) parts.push(`≈ ${fmtNum(s.quantityPer)} each`);
  if (s.combatLevel !== undefined) parts.push(`combat level ${s.combatLevel}`);
  if (s.kind === 'action' || s.kind === 'thieving') parts.push(s.unlocked ? 'unlocked' : `needs level ${s.levelRequired ?? '?'}`);
  if (s.costs?.length) parts.push(`cost ${s.costs.map((c) => `${fmtNum(c.quantity)} ${c.item ? itemName(ix, c.item) : (c.currency ?? '').replace(/^.*:/, '')}`).join(', ')}`);
  if (s.method && !s.inputsPerAction?.length) parts.push(s.method);
  if (s.inputsPerAction?.length) parts.push(`uses ${s.inputsPerAction.map((c) => `${fmtNum(c.quantity)} ${itemName(ix, c.item)}`).join(', ')}`);
  return parts.join(' · ');
}

function Chain({ c, ix }: Ctx & { c: ProcessingChain }) {
  const first = c.steps[0];
  const orig = first?.consumes.item ?? '';
  const others = new Map<string, number>();
  for (const s of c.steps) for (const o of s.otherInputs) others.set(o.item, (others.get(o.item) ?? 0) + o.quantity);
  const gold = c.steps.reduce((s, x) => s + x.goldCost, 0);
  return (
    <div class="bank-chain">
      <div class="bank-path">
        <Item ix={ix} id={orig} />
        {c.steps.map((s, i) => (
          <>
            <span class="arrow" title={`${s.skillName}: ${s.name}`}>→</span>
            <span class="muted" title={s.skillName}>{s.name}</span>
            <span class="arrow">→</span>
            {s.outputs.map((o) => (
              <span key={`${i}-${o.item}`} title={itemName(ix, o.item)}>
                <Icon res={ix.items.get(o.item)?.icon} label={itemName(ix, o.item)} size={18} /> <span class="muted">{fmtNum(o.quantity)}</span>
              </span>
            ))}
          </>
        ))}
      </div>
      <div class="facts">
        Products ≈ {fmtGp(c.productsGp)} · net {fmtGp(c.netGainPerUnit, { signed: true })} per unit · extra {fmtGp(c.extraGpPerHour, { signed: true })}/h · {fmtDur(c.processingMs)} per unit
      </div>
      {(others.size > 0 || gold > 0) && (
        <div class="facts">
          Also needs per unit:{' '}
          {[...[...others].map(([id, q]) => `${fmtNum(q)} ${itemName(ix, id)}`), ...(gold > 0 ? [`${fmtNum(gold)} gp`] : [])].join(', ')}
        </div>
      )}
    </div>
  );
}

/** "Where it's used" and "How to get more" sections; shared by the Bank side panel and the item page. */
export function ItemFacts(props: { detail: ItemDetail; ix: GameIndex }) {
  const { detail: d, ix } = props;
  const u = d.usedIn;
  const noUses = !u.unlocked.length && !u.soon.length && !u.upgrades.length && !u.masteryTasks.length;
  return (
    <>
      <Section title="Where it's used">
        {noUses && <p class="muted">No recipe, upgrade or mastery task uses this item.</p>}
        {u.unlocked.length > 0 && (
          <ul>{u.unlocked.map((x) => <UseRow key={x.skill + x.actionId} u={x} ix={ix} />)}</ul>
        )}
        {u.soon.length > 0 && (
          <>
            <p class="muted">A few levels away</p>
            <ul>{u.soon.map((x) => <UseRow key={x.skill + x.actionId} u={x} ix={ix} />)}</ul>
          </>
        )}
        {u.upgrades.length > 0 && (
          <>
            <p class="muted">Upgrades</p>
            <ul>
              {u.upgrades.map((x, i) => (
                <li key={i}>
                  <span>{x.name}</span>
                  <span class="muted">
                    {x.kind === 'shop' ? 'shop' : x.kind === 'craft' ? 'crafted' : 'item upgrade'} · needs {fmtNum(x.quantity)}
                    {x.purchased ? ` · bought ${x.purchased}` : ''}
                    {x.kind === 'craft' && x.unlocked === false ? ` · level ${x.levelRequired}` : ''}
                  </span>
                  {x.skill && <SkillLink id={x.skill} name={skillName(ix, x.skill)} />}
                </li>
              ))}
            </ul>
          </>
        )}
        {u.masteryTasks.length > 0 && (
          <>
            <p class="muted">Mastery tasks</p>
            <ul>
              {u.masteryTasks.map((m) => (
                <li key={m.taskId}>
                  <SkillLink id={m.skill} name={m.skillName} />
                  <span class="muted">{m.description}{m.complete ? ' (done)' : ''}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Section>

      <Section title="How to get more">
        {d.sources.length === 0 ? (
          <p class="muted">No known source in the game data.</p>
        ) : (
          <ul>
            {d.sources.map((s, i) => (
              <li key={i}>
                {s.skill ? <SkillLink id={s.skill} name={s.name} /> : <span>{s.name}</span>}
                <span class="muted">{s.kind === 'action' || s.kind === 'thieving' ? '' : `${s.kind} · `}{sourceText(s, ix)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

    </>
  );
}

export function BankDetail(props: { detail: ItemDetail; ix: GameIndex }) {
  const { detail: d, ix } = props;
  return (
    <aside class="card bank-detail">
      <h2>
        <ItemLabel name={d.name} icon={d.icon} size={28} />
      </h2>
      <div>
        Sell value {fmtGp(d.sellValue)} each · owned {fmtNum(d.owned)} · stack {fmtGp(d.stackValue)}
      </div>
      <div><a href={hrefFor.item(d.item)}>Full item page →</a></div>

      <ItemFacts detail={d} ix={ix} />

      <Section title="Processing options">
        {d.processing.length === 0 ? (
          <p class="muted">No unlocked recipe processes this item.</p>
        ) : (
          d.processing.map((c, i) => <Chain key={i} c={c} ix={ix} />)
        )}
      </Section>
    </aside>
  );
}
