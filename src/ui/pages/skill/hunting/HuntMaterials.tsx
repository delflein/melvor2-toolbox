/** Beastcrafting row detail: where each material comes from, what the bank covers and how long the hunt takes. */
import type { RateContext } from '../../../../engine/rates/index.ts';
import type { HuntMaterial, HuntPlan } from '../../../../engine/hunt-time.ts';
import { fmtDur, fmtGp, fmtNum, fmtRate } from '../../../format.ts';
import { ItemLabel } from '../../../components/kit.tsx';
import { hrefFor } from '../../../state/router.ts';
import { itemName } from '../../../../engine/rates/common.ts';
import './hunting.css';

const count = (n: number) => fmtNum(Math.max(0, Math.ceil(n - 1e-6)), { compact: true });

function Source(props: { m: HuntMaterial }) {
  const { m } = props;
  if (!m.via) return <span class="muted">{m.missing > 1e-6 ? 'not hunted, time not included' : 'not hunted'}</span>;
  return (
    <>
      <a href={hrefFor.skill(m.via.skill, m.via.actionId)}>{m.source === 'craft' ? `Crafting: ${m.via.name}` : m.via.name}</a>
      <span class="muted">
        {m.via.method ? ` · ${m.via.method}` : ''}
        {m.via.unlocked ? '' : ` · ${m.via.lockedReason ?? 'locked'}`}
      </span>
    </>
  );
}

export function HuntMaterials(props: { rc: RateContext; plan: HuntPlan }) {
  const { rc, plan: p } = props;
  if (!p.materials.some((m) => m.source !== 'none')) return null;
  const traps = new Map<string, number>();
  for (const a of p.animals) for (const t of a.traps) traps.set(t.item, (traps.get(t.item) ?? 0) + t.quantity);
  const shared = p.materials.filter((m) => m.source === 'hunt' && m.missing > 0).length > p.animals.length;
  return (
    <div class="hunting-detail">
      <section>
        <h4>Materials for {fmtNum(p.crafts)} crafts</h4>
        <table class="skillpage-kv hunting-methods">
          <thead>
            <tr>
              <th>Material</th>
              <th class="num">Needed</th>
              <th class="num">From bank</th>
              <th class="num">Missing</th>
              <th>Source</th>
              <th class="num">Time</th>
            </tr>
          </thead>
          <tbody>
            {p.materials.map((m) => (
              <tr key={m.item}>
                <td><a href={hrefFor.item(m.item)}><ItemLabel name={m.name} icon={m.icon} size={18} /></a></td>
                <td class="num">{count(m.needed)}</td>
                <td class="num">{count(m.fromBank)}</td>
                <td class="num">{m.missing > 1e-6 ? count(m.missing) : '—'}</td>
                <td><Source m={m} /></td>
                <td class="num">{m.ms > 0 ? fmtDur(m.ms) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shared && <p class="muted hunting-note">Materials of the same animal are hunted together.</p>}
      </section>
      <section>
        <h4>With hunting</h4>
        <table class="skillpage-kv">
          <tbody>
            <tr><td>Hunting</td><td class="num">{p.huntMs > 0 ? fmtDur(p.huntMs) : '—'}</td></tr>
            {p.prepMs > 0 && <tr><td>Tanning and string</td><td class="num">{fmtDur(p.prepMs)}</td></tr>}
            <tr><td>Crafting</td><td class="num">{fmtDur(p.craftMs)}</td></tr>
            <tr class="skillpage-net"><td>Beastcrafting XP</td><td class="num">{fmtRate(p.xpPerHour)}</td></tr>
            <tr class="skillpage-net"><td>Net gold</td><td class="num">{fmtGp(p.netGpPerHour)}/h</td></tr>
            {p.huntingXp > 0 && <tr><td>Hunting XP on the way</td><td class="num">{fmtNum(p.huntingXp, { compact: true })}</td></tr>}
            {[...traps].map(([item, q]) => (
              <tr key={item}><td>{itemName(rc.ix, item)} used</td><td class="num">{count(q)}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
