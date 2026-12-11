/**
 * Ranching rate engine (passive skill).
 *
 * Mirrors the game's ranching rules (ranching stats, animals, passive product timer, enclosures).
 *
 * One row per animal species = the numbers of ONE adult animal. Every ProductTimer tick (RanchingPassiveComponent.BaseProductCooldown
 * = 1 h, the same for every animal; the saved timer is 216000 ticks) each animal in an enclosure
 *   - grants XP:        (BaseExperience + FlatXP) * (1 + PercentXP) * Happiness
 *   - produces:         max(0, (qty + FlatProductQuantity) * (1 + PercentProductQuantity)) * Happiness per product,
 *                       x2 with DoublingChance (rolled per product); only while Hunger > 0 and Safety > 0.
 * Every FoodConsumptionTimer tick (base 1 h, stat) it eats Eats = max(1, trunc((qty + FlatEats) * (1 + PercentEats))) unless
 * FoodPreservationChance saves it. Happiness = max(0, 0.3 Hunger + 0.3 S + 0.4 Satisfaction + FlatHappiness)
 * with S = 1 when Safety >= 0.75 (else Safety) and Satisfaction = 0.5 (fed) + 0.4 (safe) + treats + 0.04 (petted, species that need pets) + pack bonuses.
 *
 * Row action = one product cycle (1 h) of one fed adult animal in a maintained enclosure, no treats and no pack bonus.
 */
import type { Entry, ModifierValue, RanchingAnimal } from '../../data/types.ts';
import type { RanchingPassiveState } from '../../save/components.ts';
import type { ModifierEngine, ModifierSource } from '../modifiers.ts';
import type { ActionRate, BreakdownLine, ItemAmount, SkillRates, StatTotal } from '../types.ts';
import { clamp01, finishRow, fmtMs, fmtPct, HOUR_MS, itemName, quantizeMs, requirementsStatus, TICK_MS, type RateContext } from './common.ts';

const RA = (name: string) => ({ type: 'MelvorBase:RanchingAction', name });
const XP = { type: 'MelvorBase:Experience', name: 'PercentXPGained' };
const XP_FLAT = { type: 'MelvorBase:Experience', name: 'FlatXPGained' };

/** RanchingPassiveComponent.BaseProductCooldown / BaseFoodConsumptionCooldown / BaseMaintenanceCooldown (ms). */
const PRODUCT_COOLDOWN = 3_600_000;
const FOOD_COOLDOWN = 3_600_000;
/** ActiveRanchingAnimal.UpdateSatisfaction constants. */
const SAT_FED = 0.5;
const SAT_SAFE = 0.4;
const SAT_PETTED = 0.04;

const fmtNum = (x: number, digits = 2): string => (Number.isFinite(x) ? String(Number(x.toFixed(digits))) : String(x));
const line = (label: string, value: string, stat?: StatTotal): BreakdownLine => (stat ? { label, value, stat } : { label, value });
const modInterval = (base: number, flat: number, pct: number): number => Math.max(TICK_MS, Math.floor((base + flat) * (1 + pct)));

interface VariantEntry extends Entry { selfBonuses?: ModifierValue[]; globalBonuses?: ModifierValue[] }
interface Enclosure extends Entry { animals?: string[]; animalLimit?: number }

/** Engine with the expected bonus of the adult variant roll added (variants are weighted; most have no bonus). */
function variantEngine(rc: RateContext, animal: RanchingAnimal, variants: Map<string, VariantEntry>): { eng: ModifierEngine; labels: string[] } {
  const total = animal.variants.reduce((s, v) => s + v.weight, 0);
  const add: ModifierSource[] = [];
  const labels: string[] = [];
  for (const v of animal.variants) {
    const entry = variants.get(v.variant);
    const values = [...(entry?.selfBonuses ?? []), ...(entry?.globalBonuses ?? [])];
    if (!entry || values.length === 0 || total <= 0) continue;
    const p = v.weight / total;
    add.push({ id: `ranching:variant:${v.variant}`, kind: 'other', label: `${entry.name ?? v.variant} variant (${fmtPct(p)} of adults)`, values, multiplier: p });
    labels.push(`${entry.name ?? v.variant} ${fmtPct(p)}`);
  }
  return { eng: add.length ? rc.engine.withChanges(add) : rc.engine, labels };
}

export function rates(rc: RateContext, skill: string): SkillRates {
  const { data, ix } = rc;
  const ranching = data.recipes.ranching;
  const passive = rc.player.skillExtras[skill]?.passive as RanchingPassiveState | undefined;
  const variants = new Map(ranching.variants.map((v) => [v.id, v as VariantEntry]));
  const enclosures = new Map(ranching.enclosures.map((e) => [e.id, e as Enclosure]));
  const xpCtx = rc.engine.ctx('Experience', { skill });

  // ---- what the player has
  const landIds = ranching.lands.map((l) => l.id);
  const purchasedLands = passive ? landIds.filter((id) => passive.lands[id]?.isPurchased) : [];
  const builtEnclosures = passive
    ? purchasedLands.map((id) => passive.lands[id]!).filter((l) => l.enclosure && l.data)
    : [];
  const animalCount = (id: string): number => builtEnclosures.reduce((n, l) => n + l.data!.animals.filter((a) => a.animal === id).length, 0);
  const capacity = (id: string): number =>
    builtEnclosures.reduce((n, l) => {
      const e = enclosures.get(l.enclosure!);
      return n + (e?.animals?.includes(id) ? (e.animalLimit ?? 0) : 0);
    }, 0);

  const rows: ActionRate[] = [];
  for (const a of ranching.animals as RanchingAnimal[]) {
    const { eng, labels } = variantEngine(rc, a, variants);
    const ctx = eng.ctx('RanchingAction', { skill, animal: a.id });
    const st = (n: string) => eng.stat(RA(n), ctx);
    const flatQ = st('FlatProductQuantity'), pctQ = st('PercentProductQuantity'), dbl = st('DoublingChance');
    const flatEat = st('FlatEatsQuantity'), pctEat = st('PercentEatsQuantity'), foodPres = st('FoodPreservationChance');
    const flatFood = st('FlatFoodConsumptionterval'), pctFood = st('PercentFoodConsumptionInterval');
    const flatHappy = st('FlatHappiness');
    const flatLife = st('FlatLifespanInterval'), pctLife = st('PercentLifespanInterval');
    const flatChild = st('FlatBaseVariantInterval'), pctChild = st('PercentBaseVariantInterval');
    const xpPct = eng.stat(XP, xpCtx, ctx);
    const xpFlat = eng.stat(XP_FLAT, xpCtx, ctx);

    // Happiness of a fed animal in a well-kept enclosure (see header). Treats / packs raise it further.
    const baseSat = SAT_FED + SAT_SAFE + (a.requiresPets ? SAT_PETTED : 0);
    const happiness = (sat: number): number => Math.max(0, 0.3 + 0.3 + 0.4 * sat + flatHappy.total);
    const happy = happiness(baseSat);
    const maxSat = baseSat + (a.treats ?? []).reduce((s, t) => s + t.satisfaction, 0)
      + (a.packSatisfactionBonuses ?? []).reduce((s, p) => s + p.satisfaction, 0);

    const doubling = clamp01(dbl.total);
    const outputs: ItemAmount[] = a.products.map((p) => ({
      item: p.item,
      quantity: Math.max(0, (p.quantity + flatQ.total) * (1 + pctQ.total)) * happy * (1 + doubling),
    }));
    const xp = (a.baseExperience! + xpFlat.total) * (1 + xpPct.total) * happy;

    const foodMs = quantizeMs(modInterval(FOOD_COOLDOWN, flatFood.total, pctFood.total));
    const mealsPerCycle = PRODUCT_COOLDOWN / foodMs;
    const eats = (a.eats ?? []).map((e) => ({ item: e.item, quantity: Math.max(1, Math.trunc((e.quantity + flatEat.total) * (1 + pctEat.total))) }));
    const inputs: ItemAmount[] = eats.map((e) => ({ item: e.item, quantity: e.quantity * (1 - clamp01(foodPres.total)) * mealsPerCycle }));

    const lifeMs = modInterval(a.lifespanInterval, flatLife.total, pctLife.total);
    const childMs = modInterval(a.baseVariantInterval, flatChild.total, pctChild.total);
    const timeMs = quantizeMs(PRODUCT_COOLDOWN);
    const req = requirementsStatus(rc, a.requirements);

    const have = animalCount(a.id);
    const cap = capacity(a.id);
    const perHour = HOUR_MS / timeMs;
    const totalLine = (n: number) => `${fmtNum(xp * perHour * n, 1)} XP/h, ` +
      outputs.map((o) => `${fmtNum(o.quantity * perHour * n, 1)} ${itemName(ix, o.item)}/h`).join(', ');

    const bd: BreakdownLine[] = [
      line('Product cycle', `${fmtMs(timeMs)} for every animal (global product timer)`),
      line('Happiness', `${fmtPct(happy)} (fed + safe${a.requiresPets ? ' + petted' : ''}); up to ${fmtPct(happiness(maxSat))} with all treats and pack bonuses`, flatHappy),
      line('Products per cycle', a.products.map((p, i) => `${p.quantity} -> ${fmtNum(outputs[i]!.quantity)} ${itemName(ix, p.item)}`).join(', '), pctQ),
      line('Doubling chance', fmtPct(doubling), dbl),
      line('XP per cycle', `${a.baseExperience} base -> ${fmtNum(xp)} (x happiness)`, xpPct),
      line('Food', eats.length
        ? `${eats.map((e) => `${e.quantity} ${itemName(ix, e.item)}`).join(', ')} per ${fmtMs(foodMs)}, ${fmtPct(clamp01(foodPres.total))} saved`
        : 'none (grazes)', foodPres),
      line('Life', `child (-50% products and XP) for ${fmtMs(childMs)}, adult until ${fmtMs(lifeMs)}`, pctLife),
      line('Purchase cost', (a.purchaseCosts?.currencies ?? []).map((c) => `${c.quantity} ${c.currency.replace(/^.*:/, '')}`)
        .concat((a.purchaseCosts?.items ?? []).map((i) => `${i.quantity} ${itemName(ix, i.item)}`)).join(', ') || 'free'),
    ];
    if (labels.length) bd.push(line('Variants', `expected bonus of: ${labels.join(', ')}`));
    if (passive) {
      bd.push(line('Lands', `${purchasedLands.length} of ${landIds.length} purchased, ${builtEnclosures.length} with an enclosure`));
      bd.push(line(`${a.name} room`, `${cap} places in your enclosures, ${have} animals now`));
      if (have > 0) bd.push(line(`Your ${have} ${a.name}`, totalLine(have)));
      if (cap > have) bd.push(line(`All ${cap} places filled`, totalLine(cap)));
    } else {
      bd.push(line('Lands', 'unknown (no Ranching data in the save)'));
    }

    const notes = [
      'Passive skill: rates are per animal and run in parallel with other skills; multiply by the number of animals.',
      'Assumes adult animals that are fed every hour and kept in a maintained enclosure (repair costs, treats, petting not included).',
      'Enclosure upgrades are not modeled. Quantities are floored per product timer tick over all animals in the game.',
    ];
    if (cap === 0 && passive) notes.push(`None of your enclosures can hold ${a.name}.`);

    rows.push(finishRow(rc, {
      skill, actionId: a.id, name: a.name, icon: a.icon, category: a.category,
      levelRequired: req.levelRequired, unlocked: req.unlocked, lockedReason: req.reason,
      timePerActionMs: timeMs, xpPerAction: xp,
      inputsPerAction: inputs, outputsPerAction: outputs,
      breakdown: bd, notes,
    }));
  }

  const ctx = rc.engine.ctx('RanchingAction', { skill });
  const st = (n: string) => rc.engine.stat(RA(n), ctx);
  const skillBonuses: Record<string, StatTotal> = {
    'Product quantity %': st('PercentProductQuantity'),
    'Flat product quantity': st('FlatProductQuantity'),
    'Doubling chance': st('DoublingChance'),
    'Food preservation chance': st('FoodPreservationChance'),
    'Food quantity %': st('PercentEatsQuantity'),
    'Happiness': st('FlatHappiness'),
    'Lifespan %': st('PercentLifespanInterval'),
    'Growing-up time %': st('PercentBaseVariantInterval'),
    'Maintenance skip chance': st('EnclosureMaintenanceSkipChance'),
    'XP %': rc.engine.stat(XP, xpCtx, ctx),
  };
  return { skill, rows, skillBonuses };
}
