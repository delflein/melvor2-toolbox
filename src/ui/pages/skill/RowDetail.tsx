/**
 * Expanded detail of one action row: key numbers on top, then three columns —
 * why these numbers (compact breakdown), items per craft / per hour, bank coverage + mastery tasks.
 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { ActionRate, BreakdownLine, ItemAmount } from '../../../engine/types.ts';
import type { RateContext } from '../../../engine/rates/index.ts';
import { computeMastery, type RowTaskAdvance } from '../../../engine/mastery.ts';
import { fmtDur, fmtGp, fmtNum } from '../../format.ts';
import { ItemLabel, Stat } from '../../components/kit.tsx';
import { hrefFor } from '../../state/router.ts';
import { fmtStat } from './improve/format.ts';
import { GOLD, sellValue } from '../../../engine/rates/common.ts';

/** Display name of a currency id (item table first, else humanised id). */
export function currencyName(rc: RateContext, id: string): string {
  const it = rc.ix.items.get(id);
  if (it?.name) return it.name;
  return id.replace(/^.*:/, '').replace(/Pieces$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

// ------------------------------------------------------------------ breakdown simplification

/** Strip implementation detail from engine labels: "(floor, 60 Hz ticks)" etc. */
export function cleanLabel(label: string): string {
  return label.replace(/\s*\([^)]*(tick|Hz|floor)[^)]*\)/gi, '').trim();
}

/**
 * Engine values are formulas ("floor(2000 x (1 - 0.05) - 100) = 1800 ms -> 1.80 s (108 ticks)").
 * Show the final result; skip a final segment that is only a tick count.
 */
export function cleanValue(value: string): string {
  const parts = value.split(/\s*(?:->|=)\s*/).map((p) => p.replace(/\s*\(\d+(\.\d+)?\s*ticks?\)/gi, '').trim()).filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? value;
  let i = parts.length - 1;
  while (i > 0 && /ticks?\b/i.test(parts[i]!)) i--;
  return parts[i]!;
}

const ZERO_VALUE = /^[+-]?0(\.0+)?\s*(%|ms|s)?$/;

/** Lines that say nothing: a modified stat with no sources and a zero total, or a zero value. */
export function isNoise(l: BreakdownLine): boolean {
  if (/^Consumed:/.test(l.label)) return true; // shown in the items table and bank section
  if (l.stat && l.stat.total === 0 && l.stat.sources.length === 0) return true;
  return ZERO_VALUE.test(cleanValue(l.value));
}

function BreakdownRow(props: { line: BreakdownLine }) {
  const l = props.line;
  const [open, setOpen] = useState(false);
  const sources = l.stat?.sources ?? [];
  const label = cleanLabel(l.label);
  return (
    <>
      <tr class={sources.length ? 'skillpage-bd-src-toggle' : ''} onClick={sources.length ? () => setOpen(!open) : undefined}>
        <td>
          {sources.length > 0 && <span class="skillpage-chev">{open ? '▾' : '▸'}</span>}
          {label}
        </td>
        <td class="num" title={l.value}>{cleanValue(l.value)}</td>
      </tr>
      {open &&
        sources.map((s, j) => (
          <tr key={j} class="skillpage-bd-src">
            <td>{s.label}</td>
            <td class="num">{fmtStat(l.label, s.value, l.stat?.stat)}</td>
          </tr>
        ))}
    </>
  );
}

// ------------------------------------------------------------------ items

/** Gold per hour of one line (negative = spent). */
function GpCell(props: { gp: number }) {
  if (props.gp === 0) return <td class="num muted">—</td>;
  return <td class="num">{props.gp < 0 ? '−' : ''}{fmtNum(Math.abs(props.gp), { compact: true })}</td>;
}

function ItemRows(props: { rc: RateContext; title: string; items: ItemAmount[]; perHour: number; stock?: (item: string) => number; sign?: 1 | -1 }) {
  if (props.items.length === 0) return null;
  const { rc } = props;
  const bank = rc.player.bank.totals;
  const stock = props.stock ?? ((id: string) => bank[id] ?? 0);
  const sign = props.sign ?? 1;
  const gpOf = (a: ItemAmount) => sign * sellValue(rc.ix, a.item) * a.quantity * props.perHour;
  const items = [...props.items].sort((x, y) => Math.abs(gpOf(y)) - Math.abs(gpOf(x)));
  return (
    <>
      <tr class="skillpage-items-head">
        <td colSpan={5}>{props.title}</td>
      </tr>
      {items.map((a) => {
        const it = props.rc.ix.items.get(a.item);
        const name = it?.name ?? a.item.replace(/^.*:/, '');
        return (
          <tr key={a.item}>
            <td>
              <a href={hrefFor.item(a.item)}>
                <ItemLabel name={name} icon={it?.icon} size={18} />
              </a>
            </td>
            <td class="num">{fmtNum(a.quantity)}</td>
            <td class="num">{fmtNum(a.quantity * props.perHour, { compact: true })}</td>
            <GpCell gp={gpOf(a)} />
            <td class="num muted">{fmtNum(stock(a.item), { compact: true })}</td>
          </tr>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------ mastery

interface ChainGroup { first: RowTaskAdvance; later: number }

/** Tiers of one chain differ only in their numbers: keep the next open tier per chain. */
export function nextTierPerChain(tasks: readonly RowTaskAdvance[]): ChainGroup[] {
  const groups = new Map<string, RowTaskAdvance[]>();
  for (const t of tasks) {
    const key = t.name.replace(/[\d,.]+/g, '#');
    const g = groups.get(key) ?? [];
    g.push(t);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => {
      const sorted = [...g].sort((a, b) => a.actionsToFinish - b.actionsToFinish);
      return { first: sorted[0]!, later: sorted.length - 1 };
    })
    .sort((a, b) => a.first.actionsToFinish - b.first.actionsToFinish);
}

const MAX_CHAINS = 6;

function MasteryTasks(props: { tasks: RowTaskAdvance[] }) {
  const [all, setAll] = useState(false);
  const groups = nextTierPerChain(props.tasks);
  if (groups.length === 0) return <p class="muted">None open.</p>;
  const shown = all ? groups : groups.slice(0, MAX_CHAINS);
  return (
    <>
      <table class="skillpage-kv">
        <tbody>
          {shown.map(({ first: t, later }) => (
            <tr key={t.taskId}>
              <td title={t.approx}>
                {t.name}
                {later > 0 && <span class="muted"> · +{later} later {later === 1 ? 'tier' : 'tiers'}</span>}
              </td>
              <td class="num muted">{t.points} pt{t.points === 1 ? '' : 's'}</td>
              <td class="num">{t.approx ? '≈' : ''}{fmtNum(Math.ceil(t.actionsToFinish), { compact: true })} actions</td>
            </tr>
          ))}
        </tbody>
      </table>
      {groups.length > MAX_CHAINS && (
        <button class="skillpage-more" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${groups.length - MAX_CHAINS} more chains`}
        </button>
      )}
    </>
  );
}

// ------------------------------------------------------------------ detail

export function RowDetail(props: { rc: RateContext; skillId: string; row: ActionRate; /** Skill-specific block above the columns. */ children?: ComponentChildren }) {
  const { rc, row } = props;
  const mastery = useMemo(() => computeMastery(rc, props.skillId, { path: false }), [rc, props.skillId]);
  const tasks: RowTaskAdvance[] = mastery?.rowTasks[row.actionId] ?? [];
  const itemName = (id: string) => rc.ix.items.get(id)?.name ?? id.replace(/^.*:/, '');
  const costs = Object.entries(row.currencyCostPerAction ?? {});
  const gains = row.currencyPerAction ?? [];
  const lines = row.breakdown.filter((l) => !isNoise(l));
  const b = row.bank;
  const ah = row.actionsPerHour;
  const slots = rc.player.toolbelt[props.skillId] ?? {};
  const equipped = (id: string) => Object.values(slots).reduce((n, e) => n + (e.item === id ? e.quantity : 0), 0);
  // Thieving food is eaten from the bank, every other consumable is used up from the toolbelt.
  const isFood = (id: string) => props.skillId === 'MelvorBase:Thieving' && id === rc.player.thievingFood;
  const stockOf = (id: string) => (isFood(id) ? rc.player.bank.totals[id] ?? 0 : equipped(id));
  const hasInputs = row.inputsPerAction.length > 0 || Object.keys(row.currencyCostPerAction ?? {}).length > 0;
  const consumables = (row.consumablesPerAction ?? []).filter((c) => c.quantity > 0);

  return (
    <div class="skillpage-detail-wrap">
      <div class="skillpage-keys">
        <Stat label="Time per action" value={`${fmtNum(row.timePerActionMs / 1000, { digits: 2 })} s`} hint="Expected, incl. skips and failures" />
        <Stat label="XP per action" value={`≈${fmtNum(row.xpPerAction)}`} hint="Expected value" />
        <Stat label="Actions / h" value={fmtNum(ah, { compact: true })} />
        <Stat label="XP / h" value={fmtNum(row.xpPerHour, { compact: true })} />
        <Stat label="Net gold / h" value={fmtGp(row.netGpPerHour)} />
        {(row.otherXpPerHour ?? []).map((o) => (
          <Stat key={o.skill} label={`${o.skill.replace(/^.*:/, '')} XP / h`} value={fmtNum(o.xpPerHour, { compact: true })} />
        ))}
      </div>

      {props.children}

      <div class="skillpage-detail-grid">
        <section>
          <h4>Why these numbers</h4>
          <table class="skillpage-kv skillpage-bd">
            <tbody>
              {lines.map((l, i) => (
                <BreakdownRow key={i} line={l} />
              ))}
            </tbody>
          </table>
          {row.notes && row.notes.length > 0 && (
            <ul class="skillpage-notes muted">{row.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          )}
        </section>

        <section>
          <h4>Items</h4>
          <table class="skillpage-kv skillpage-items">
            <thead>
              <tr>
                <th />
                <th class="num">per action</th>
                <th class="num">per hour</th>
                <th class="num">gp/h</th>
                <th class="num">in bank</th>
              </tr>
            </thead>
            <tbody>
              <ItemRows rc={rc} title="Inputs" items={row.inputsPerAction} perHour={ah} sign={-1} />
              <ItemRows rc={rc} title="Used up" items={row.consumablesPerAction ?? []} perHour={ah} stock={stockOf} sign={-1} />
              <ItemRows rc={rc} title="Outputs" items={row.outputsPerAction} perHour={ah} />
              {(costs.length > 0 || gains.length > 0) && (
                <tr class="skillpage-items-head"><td colSpan={5}>Currency</td></tr>
              )}
              {costs.map(([id, q]) => (
                <tr key={`c${id}`}>
                  <td>{currencyName(rc, id)} cost</td>
                  <td class="num">−{fmtNum(q)}</td>
                  <td class="num">−{fmtNum(q * ah, { compact: true })}</td>
                  <GpCell gp={id === GOLD ? -q * ah : 0} />
                  <td />
                </tr>
              ))}
              {gains.map((c) => (
                <tr key={`g${c.currency}`}>
                  <td>{currencyName(rc, c.currency)}</td>
                  <td class="num">≈{fmtNum(c.amount)}</td>
                  <td class="num">{fmtNum(c.amount * ah, { compact: true })}</td>
                  <GpCell gp={c.currency === GOLD ? c.amount * ah : 0} />
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          <table class="skillpage-kv skillpage-value">
            <tbody>
              <tr><td>Output value</td><td class="num">{fmtGp(row.outputGpPerHour)}/h</td></tr>
              {row.inputGpPerHour > 0 && (
                <>
                  <tr><td>Input value</td><td class="num">−{fmtGp(row.inputGpPerHour)}/h</td></tr>
                  <tr class="skillpage-net"><td>Net</td><td class="num">{fmtGp(row.netGpPerHour)}/h</td></tr>
                </>
              )}
            </tbody>
          </table>
        </section>

        <section>
          <h4>With your bank</h4>
          {!hasInputs && !b.limitReason && b.stopsAfterMs === undefined ? (
            <p class="muted">Needs no inputs.</p>
          ) : b.canMake ? (
            <table class="skillpage-kv">
              <tbody>
                <tr><td>Crafts possible</td><td class="num">{Number.isFinite(b.actionsPossible) ? fmtNum(b.actionsPossible) : '∞'}</td></tr>
                <tr><td>Runs for</td><td class="num">{fmtDur(b.runsForMs)}</td></tr>
                <tr><td>Total XP</td><td class="num">{fmtNum(b.totalXp, { compact: true })}</td></tr>
                <tr><td>Total gold if all sold</td><td class="num">{fmtGp(b.totalOutputGp)}</td></tr>
                {b.limitReason === 'death' ? (
                  <tr><td>Runs out first</td><td class="num">Expected death</td></tr>
                ) : b.limitReason === 'lockpicks' ? (
                  <tr><td>Runs out first</td><td class="num">Lockpicks run out</td></tr>
                ) : b.limitingItem ? (
                  <tr><td>Runs out first</td><td class="num"><a href={hrefFor.item(b.limitingItem)}>{itemName(b.limitingItem)}</a></td></tr>
                ) : null}
                {b.stopsAfterMs !== undefined && b.limitReason !== 'death' && (
                  <tr><td>Expected death after</td><td class="num">{fmtDur(b.stopsAfterMs)}</td></tr>
                )}
              </tbody>
            </table>
          ) : (
            <p class="muted">
              Your bank can't make this
              {b.limitingItem ? <> — no <a href={hrefFor.item(b.limitingItem)}>{itemName(b.limitingItem)}</a></> : ''}.
            </p>
          )}
          {consumables.map((c) => {
            const food = isFood(c.item);
            const have = stockOf(c.item);
            const ms = have > 0 && c.quantity > 0 && ah > 0 ? (have / (c.quantity * ah)) * 3_600_000 : 0;
            const text = food
              ? (have > 0 ? `(in bank ${fmtNum(have)}) food runs out after ≈${fmtDur(ms)}` : 'none in the bank')
              : (have > 0 ? `(equipped ${fmtNum(have)}) lasts ≈${fmtDur(ms)}; its bonus ends then` : 'none equipped');
            return (
              <p key={c.item} class="skillpage-consumable">
                <a href={hrefFor.item(c.item)}>{itemName(c.item)}</a>{' '}
                <span class="muted">{text}</span>
              </p>
            );
          })}
          <h4 class="skillpage-h4-gap">Mastery tasks this advances</h4>
          <MasteryTasks tasks={tasks} />
        </section>
      </div>
    </div>
  );
}
