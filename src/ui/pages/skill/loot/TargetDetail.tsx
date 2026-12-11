import type { RateContext } from '../../../../engine/rates/index.ts';
import { dropName, type BonusView, type DropStat, type TargetLoot } from '../../../../engine/thieving-loot.ts';
import type { MissingEntry } from '../../../../engine/potential.ts';
import { fmtGp, fmtHours, fmtNum, fmtPct, fmtRate } from '../../../format.ts';
import { ItemLabel, Stat } from '../../../components/kit.tsx';
import { hrefFor } from '../../../state/router.ts';
import { fmtStat } from '../improve/format.ts';
import { HistoryNote, LuckDetail, StandCell, useLuck } from './LuckPanel.tsx';
import { useViewState } from '../../../state/viewState.ts';
import { KIND_LABEL, KIND_ORDER, fmtChance, fmtDropChance } from './format.ts';
import { GearSwapsSection } from './GearSwaps.tsx';

function DropName(props: { rc: RateContext; d: DropStat; names: Map<string, string> }) {
  const { rc, d } = props;
  const it = rc.ix.items.get(d.item);
  const icon = it?.icon ?? rc.data.currencies.find((c) => c.id === d.item)?.icon;
  const label = <ItemLabel name={dropName(rc, d.item)} icon={icon} size={18} />;
  return (
    <>
      {d.kind === 'currency' || !it ? label : <a href={hrefFor.item(d.item)}>{label}</a>}
      {d.from && <span class="loot-sub"> via {props.names.get(d.from) ?? d.from}</span>}
    </>
  );
}

function DropTable(props: { rc: RateContext; t: TargetLoot; names: Map<string, string>; initialDrop?: string }) {
  const { rc, t } = props;
  const history = rc.player.thievingHistory?.[t.recipe];
  const luckRows = useLuck(t, history);
  const [pick, setPick] = useViewState<string | null>(`loot:${t.recipe}:luck:drop`, null, props.initialDrop);
  const drops = [...t.drops].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.chancePerSuccess - a.chancePerSuccess);
  if (drops.length === 0) return <p class="muted">This target has no drops.</p>;
  const hasLuck = luckRows.size > 0;
  // The history counts per item, so an item listed twice (several tables, same-area steals) shows its luck once.
  const shown = new Set<string>();
  const picked = pick ? luckRows.get(pick) : undefined;
  return (
    <>
      <HistoryNote h={history} />
      <div class="loot-scroll">
        <table class="data loot-table">
          <thead>
            <tr>
              <th>Drop</th>
              <th class="num" title="Completion drops: chance per full action (all stages), not per steal">Chance per success</th>
              <th class="num">Per hour</th>
              <th class="num" title="Expected wait for the first drop, and the time by which 90 % of players have it">First drop · 90 %</th>
              {hasLuck && <th class="num loot-luck-col" title="From your save's loot history">Got</th>}
              {hasLuck && <th class="num">Expected</th>}
              {hasLuck && <th title="Share of players with fewer, exactly as many and more after as many successful steals">Players with fewer · same · more</th>}
            </tr>
          </thead>
          <tbody>
            {drops.map((d) => {
              const lr = luckRows.get(d.item);
              const first = !!lr && !shown.has(d.item);
              if (lr) shown.add(d.item);
              const selected = first && pick === d.item;
              return (
                <tr
                  key={`${d.kind}:${d.item}:${d.from ?? ''}`}
                  class={`${first ? 'clickable' : ''}${selected ? ' selected' : ''}`}
                  onClick={first ? () => setPick(selected ? null : d.item) : undefined}
                >
                  <td>
                    <DropName rc={rc} d={d} names={props.names} />
                    <span class="loot-type">{KIND_LABEL[d.kind]}</span>
                  </td>
                  <td class="num">
                    {fmtDropChance(d.chancePerSuccess)}
                    {d.kind === 'completion' && <span class="loot-sub"> per full action</span>}
                  </td>
                  <td class="num">{d.perHour > 0 ? fmtNum(d.perHour, { compact: true, digits: d.perHour < 10 ? 2 : undefined }) : '—'}</td>
                  <td class="num">{fmtHours(d.expectedHoursToFirst)} <span class="muted">· {fmtHours(d.hours90)}</span></td>
                  {hasLuck && <td class="num loot-luck-col">{first ? fmtNum(lr!.qty) : ''}</td>}
                  {hasLuck && <td class="num">{first ? `${lr!.approx ? '≈' : ''}${fmtNum(lr!.expected)}` : ''}</td>}
                  {hasLuck && <td class="loot-stand-cell">{first ? <StandCell row={lr!} /> : ''}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {picked && history && <LuckDetail rc={rc} row={picked} timesLooted={history.timesLooted} />}
    </>
  );
}

function SurvivalSection(props: { rc: RateContext; t: TargetLoot }) {
  const { rc } = props;
  const s = props.t.survival;
  const food = s.food;
  const foodItem = food ? rc.ix.items.get(food.item) : undefined;
  const risk = (v: number) => (v >= 0.05 ? 'loot-risk' : '');
  return (
    <section class="loot-section">
      <h4>Survival</h4>
      <table class="skillpage-kv">
        <tbody>
          <tr><td>Max hitpoints</td><td class="num">{fmtNum(s.maxHp)}</td></tr>
          <tr><td>Max hit on a failed steal</td><td class="num">{fmtNum(s.maxHit)}</td></tr>
          <tr><td>Failed steals per hour</td><td class="num">{fmtNum(s.failsPerHour, { digits: 1 })}</td></tr>
          <tr><td>Damage taken per hour</td><td class="num">{fmtNum(s.damagePerHour, { digits: 0 })}</td></tr>
          <tr>
            <td>Food</td>
            <td class="num">
              {food ? <ItemLabel name={foodItem?.name ?? food.item.replace(/^.*:/, '')} icon={foodItem?.icon} size={18} /> : <span class="muted">No thieving food selected</span>}
            </td>
          </tr>
          {food && (
            <>
              <tr><td>Heals</td><td class="num">{fmtNum(food.healing)} per piece</td></tr>
              <tr><td>Eaten per hour</td><td class="num">{fmtNum(food.perHour, { digits: 1 })}</td></tr>
              <tr><td>In bank</td><td class="num">{fmtNum(food.inBank)}</td></tr>
              <tr><td>Lasts</td><td class="num">{fmtHours(food.lastsHours)}</td></tr>
            </>
          )}
          <tr>
            <td>Death chance per hour{food ? ' (with food)' : ''}</td>
            <td class={`num ${risk(s.deathChancePerHour)}`}>{s.approximate ? '≈' : ''}{fmtChance(s.deathChancePerHour)}</td>
          </tr>
          {food && (
            <tr>
              <td>Death chance per hour without food</td>
              <td class={`num ${risk(s.deathChancePerHourNoFood)}`}>{s.approximate ? '≈' : ''}{fmtChance(s.deathChancePerHourNoFood)}</td>
            </tr>
          )}
          {s.stopsAfterHours !== undefined && (
            <tr><td>Expected to stop after</td><td class="num">{fmtHours(s.stopsAfterHours)}</td></tr>
          )}
        </tbody>
      </table>
      <p class="loot-line">A death: {s.deathCost}</p>
    </section>
  );
}

/** Consumable toolbelt items: stock and how long it lasts when owned, otherwise what one hour at this target would cost. */
function consumableNote(e: MissingEntry, usesPerHour: number): string | null {
  const c = e.consumable;
  if (!c || usesPerHour <= 0) return null;
  const uses = `uses ~${fmtNum(usesPerHour)}/h`;
  if (c.inBank > 0) return `${fmtNum(c.inBank)} in bank, lasts ${fmtHours(c.inBank / usesPerHour)}`;
  const cost = (c.unitCost ?? []).map((u) => `${fmtNum(u.amount * usesPerHour)} ${u.name}`).join(' + ');
  return cost ? `${uses} = ${cost}/h` : uses;
}

function MissingRow(props: { e: MissingEntry; usesPerHour: number }) {
  const { e } = props;
  const note = consumableNote(e, props.usesPerHour);
  return (
    <tr class={`improve-miss${e.ready ? ' loot-ready' : ''}`}>
      <td><ItemLabel name={e.label} icon={e.icon} size={16} /></td>
      <td class="muted">{e.stat ?? ''}</td>
      <td class="num">{fmtStat(e.stat ?? '', e.value)}</td>
      <td class="improve-req">
        {e.ready ? <span class="loot-ready-tag">ready</span> : e.requirement}
        {note && <span class="loot-sub">{e.ready ? ' · ' : <br />}{note}</span>}
      </td>
    </tr>
  );
}

function StealthSection(props: { t: TargetLoot }) {
  const s = props.t.stealth;
  const seen = new Set<string>();
  const missing = s.missing
    .filter((e) => {
      const k = `${e.id}|${e.stat ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => Number(!!b.ready) - Number(!!a.ready) || b.value - a.value);
  return (
    <section class="loot-section">
      <h4>Stealth</h4>
      <table class="skillpage-kv">
        <tbody>
          <tr><td>Stealth against perception</td><td class="num">{fmtNum(s.current)} vs {fmtNum(s.perception)}</td></tr>
          <tr><td>Success now</td><td class="num">{fmtPct(s.success)}</td></tr>
          <tr><td>Best now (sources you can use already)</td><td class="num">{fmtNum(s.bestNowStealth)} · {fmtPct(s.bestNowSuccess)}</td></tr>
          <tr><td>Best ever (every source in the game)</td><td class="num">{fmtNum(s.bestEverStealth)} · {fmtPct(s.bestEverSuccess)}</td></tr>
        </tbody>
      </table>
      {missing.length > 0 && (
        <table class="improve-kv loot-missing">
          <tbody>
            <tr class="improve-subhead"><td colSpan={4}>Missing</td></tr>
            {missing.map((e) => <MissingRow key={`${e.id}|${e.stat ?? ''}`} e={e} usesPerHour={props.t.attemptsPerHour} />)}
          </tbody>
        </table>
      )}
    </section>
  );
}

function AccessSection(props: { rc: RateContext; t: TargetLoot }) {
  const a = props.t.access;
  if (!a.needsAccess) return null;
  const key = a.keyItem ? props.rc.ix.items.get(a.keyItem) : undefined;
  return (
    <section class="loot-section">
      <h4>Access</h4>
      {a.hasKey ? (
        <p class="loot-line">Your key opens this chest; no lockpicks are used.</p>
      ) : (
        <>
          {a.lockpicksPerHour !== undefined && (
            <table class="skillpage-kv">
              <tbody>
                <tr><td>Lockpicks per hour</td><td class="num">{fmtNum(a.lockpicksPerHour, { digits: 1 })}</td></tr>
                <tr><td>Lockpicks equipped</td><td class="num">{fmtNum(a.lockpicksEquipped ?? 0)}</td></tr>
                <tr><td>Lockpicks in bank</td><td class="num">{fmtNum(a.lockpicksInBank ?? 0)}</td></tr>
                <tr><td>Lasts</td><td class="num">{fmtHours(a.lastsHours ?? Infinity)}</td></tr>
              </tbody>
            </table>
          )}
          {a.keyItem && (
            <p class="loot-line">
              <a href={hrefFor.item(a.keyItem)}><ItemLabel name={key?.name ?? a.keyItem.replace(/^.*:/, '')} icon={key?.icon} size={18} /></a>{' '}
              is never used up and gives +500 stealth and +50 fortune on this chest.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function BonusSection(props: { title: string; items: BonusView[] }) {
  if (props.items.length === 0) return null;
  return (
    <section class="loot-section">
      <h4>{props.title}</h4>
      <table class="improve-kv loot-bonuses">
        <tbody>
          {props.items.map((b) => (
            <tr key={b.id} class={b.active ? '' : 'improve-miss'}>
              <td>{b.active ? <span class="loot-check" title="Active">✓</span> : <span class="loot-check" />} {b.name}</td>
              <td>{b.bonusesText.join(' · ')}</td>
              <td class="improve-req">{b.active ? '' : b.requirement ?? 'not owned'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function TargetDetail(props: { rc: RateContext; t: TargetLoot; name: string; names: Map<string, string>; initialDrop?: string }) {
  const { rc, t } = props;
  return (
    <div class="loot-detail">
      <div class="skillpage-keys">
        <Stat label="Success" value={fmtPct(t.successPerAttempt)} />
        <Stat label="Attempts/h" value={fmtNum(t.attemptsPerHour, { compact: true })} />
        <Stat label="Successes/h" value={fmtNum(t.successesPerHour, { compact: true })} />
        <Stat label="Stages" value={fmtNum(t.stages)} />
        <Stat label="XP/h" value={fmtRate(t.xpPerHour)} />
        <Stat label="Gold/h" value={fmtGp(t.gpPerHour) + '/h'} />
      </div>
      <section class="loot-section">
        <h4>Drops</h4>
        <DropTable rc={rc} t={t} names={props.names} initialDrop={props.initialDrop} />
      </section>
      <div class="skillpage-detail-grid">
        <SurvivalSection rc={rc} t={t} />
        <StealthSection t={t} />
        <AccessSection rc={rc} t={t} />
        <BonusSection title="Heist bonuses" items={t.heistBonuses} />
        <BonusSection title="Distractions" items={t.distractions} />
      </div>
      {t.unlocked && <GearSwapsSection rc={rc} recipe={t.recipe} />}
    </div>
  );
}
