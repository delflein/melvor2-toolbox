/**
 * Survival model for failed thieving steals: an exact Markov chain over the player's hitpoints.
 *
 * Rules (one failed steal = one step):
 *   - the damage is uniform over 1..maxHit, unless avoided (DamageAvoidanceChance); nothing reduces it;
 *   - hitpoints that reach 0 or less mean death (absorbing: thieving stops, hitpoints are restored);
 *   - after a hit that leaves at least 1 hitpoint at or below `trigger` and while food is available, the auto-eat eats
 *     max(1, floor((limit x maxHp - hp) / healing)) pieces, which heal `pieces x healing` (capped at the maximum);
 *   - there is no regeneration.
 *
 * The state is the integer hitpoints 0..maxHp, so one step costs O(maxHp) with prefix sums. The work is capped; beyond the cap the
 * chain is computed on a coarser hitpoint grid and the result is flagged `approximate`.
 */

export interface FoodRule {
  /** Auto-eat fires when the hitpoints after a hit are <= trigger (and >= 1). */
  trigger: number;
  /** Fraction of the maximum the auto-eat heals up to. */
  limit: number;
  /** Healing of one auto-eaten piece. */
  healing: number;
  /** Pieces in stock (food is taken from the bank). */
  stock: number;
  /** Chance a piece is not used up when eaten. */
  preservation: number;
}

export interface SurvivalInput {
  maxHp: number;
  /** Highest possible hit (a failed steal deals uniform 1..maxHit). */
  maxHit: number;
  /** Chance a hit is avoided entirely. */
  avoid: number;
  /** Failed steals per hour. */
  failsPerHour: number;
  food?: FoodRule;
  /**
   * Damage avoidance and failed steals per hour once the food is gone (the food's own bonuses end with it). Defaults to the values
   * above.
   */
  noFood?: { avoid: number; failsPerHour: number };
}

export interface SurvivalOutcome {
  /** P(death within one hour), starting at full hitpoints; with the food while it lasts. */
  deathChancePerHour: number;
  /** The same without any food (after the food runs out, or with none). */
  deathChancePerHourNoFood: number;
  /** Expected pieces eaten per failed steal while food is available (before preservation), conditioned on being alive. */
  eatsPerFail: number;
  /** Pieces of food consumed per failed steal (eatsPerFail x (1 - preservation)). */
  foodPerFail: number;
  /** Failed steals the stock lasts (Infinity without consumption or without food). */
  foodLastsFails: number;
  /** Expected failed steals until the first death, with food while it lasts, then without. Infinity when no death can happen. */
  expectedFailsToDeath: number;
  /** Expected hours until the first death (Infinity when none can happen or there are no fails); the food phase and the no-food phase
   *  use their own failed steals per hour. */
  expectedHoursToDeath: number;
  /** False when a death can never happen. */
  canDie: boolean;
  /** True when the coarser hitpoint grid or the geometric tail estimate was used. */
  approximate: boolean;
}

const WORK_CAP = 2e7;
const cache = new Map<string, SurvivalOutcome>();

interface Params { maxHp: number; maxHit: number; avoid: number; food?: Omit<FoodRule, 'stock' | 'preservation'> }

/**
 * One step of the chain. `p` is indexed by hitpoints (1..maxHp); returns the death probability and the expected pieces eaten.
 * Avoided hits leave the hitpoints unchanged and never trigger the auto-eat; only the damaged mass is checked against the trigger.
 */
function step(pr: Params, p: Float64Array, next: Float64Array, suffix: Float64Array, eat: boolean): { death: number; eats: number } {
  const { maxHp, maxHit: d, avoid: a } = pr;
  suffix[maxHp + 1] = 0;
  for (let h = maxHp; h >= 1; h--) suffix[h] = suffix[h + 1]! + p[h]!;
  next.fill(0);
  let death = 0;
  let eats = 0;
  // Probability of dying from hitpoints h: P(hit >= h) = min(1, (d - h + 1) / d).
  const hit = 1 - a;
  for (let h = 1; h <= Math.min(maxHp, d); h++) death += p[h]! * hit * Math.min(1, (d - h + 1) / d);
  const f = pr.food;
  for (let h = 1; h <= maxHp; h++) {
    if (a > 0) next[h] = next[h]! + a * p[h]!;
    // damaged mass landing on h: a hit of size k from h + k (k = 1..d)
    const hi = Math.min(maxHp, h + d);
    const q = (hit / d) * (suffix[h + 1]! - suffix[hi + 1]!);
    if (q === 0) continue;
    if (eat && f && h <= f.trigger) {
      const n = Math.max(1, Math.floor((f.limit * maxHp - h) / f.healing));
      const to = Math.min(maxHp, h + n * f.healing);
      next[to] = next[to]! + q;
      eats += q * n;
    } else {
      next[h] = next[h]! + q;
    }
  }
  return { death, eats };
}

/** Whether a hit can ever kill with food available: some reachable hitpoint value is at most the highest hit. */
function canDieWithFood(pr: Params): boolean {
  const { maxHp, maxHit: d } = pr;
  const f = pr.food!;
  if (pr.avoid >= 1) return false;
  const seen = new Uint8Array(maxHp + 1);
  const stack = [maxHp];
  seen[maxHp] = 1;
  while (stack.length) {
    const h = stack.pop()!;
    if (h <= d) return true;
    for (let k = 1; k < h && k <= d; k++) {
      let to = h - k;
      if (to <= f.trigger) {
        const n = Math.max(1, Math.floor((f.limit * maxHp - to) / f.healing));
        to = Math.min(maxHp, to + n * f.healing);
      }
      if (!seen[to]) { seen[to] = 1; stack.push(to); }
    }
  }
  return false;
}

/** Expected failed steals until death without food from each hitpoint value (1..maxHp), the fatal one included. */
function noFoodHitting(pr: Params): Float64Array {
  const { maxHp, maxHit: d, avoid: a } = pr;
  const g = new Float64Array(maxHp + 1);
  const prefix = new Float64Array(maxHp + 2); // prefix[h] = sum g[1..h-1]
  for (let h = 1; h <= maxHp; h++) {
    // every fail costs one step; with chance 1 - a it hurts: uniform k in 1..d, k >= h kills, else continue from h - k
    const lo = Math.max(1, h - d);
    const sum = prefix[h]! - prefix[lo]!;
    g[h] = 1 / (1 - a) + sum / d;
    prefix[h + 1] = prefix[h]! + g[h]!;
  }
  return g;
}

function interpolate(series: number[], x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const at = (k: number) => series[Math.min(k, series.length - 1)]!;
  return at(i) * (1 - f) + at(i + 1) * f;
}

/** Survival of the player over repeated failed steals (see the module comment). */
export function survival(input: SurvivalInput): SurvivalOutcome {
  const key = JSON.stringify([input.maxHp, input.maxHit, input.avoid, Math.round(input.failsPerHour * 1000), input.food,
    input.noFood && [input.noFood.avoid, Math.round(input.noFood.failsPerHour * 1000)]]);
  const hit = cache.get(key);
  if (hit) return hit;
  const out = compute(input);
  if (cache.size > 4000) cache.clear();
  cache.set(key, out);
  return out;
}

/** Survival over `steps` failed steals without food: P(alive) after each. */
function noFoodSurvival(pr: Params, steps: number): number[] {
  const surv: number[] = [1];
  let p = new Float64Array(pr.maxHp + 2);
  let nx = new Float64Array(pr.maxHp + 2);
  const sf = new Float64Array(pr.maxHp + 3);
  p[pr.maxHp] = 1;
  let alive = 1;
  for (let n = 0; n < steps && alive > 1e-15; n++) {
    alive -= step(pr, p, nx, sf, false).death;
    surv.push(Math.max(0, alive));
    [p, nx] = [nx, p];
  }
  return surv;
}

function compute(input: SurvivalInput): SurvivalOutcome {
  const F1 = input.failsPerHour;
  const F2 = input.noFood?.failsPerHour ?? F1;
  const a1 = Math.min(1, Math.max(0, input.avoid));
  const a2 = Math.min(1, Math.max(0, input.noFood?.avoid ?? input.avoid));
  const noDeath: SurvivalOutcome = {
    deathChancePerHour: 0, deathChancePerHourNoFood: 0, eatsPerFail: 0, foodPerFail: 0, foodLastsFails: Infinity,
    expectedFailsToDeath: Infinity, expectedHoursToDeath: Infinity, canDie: false, approximate: false,
  };
  const maxHp = Math.max(1, Math.floor(input.maxHp));
  const maxHit = Math.max(1, Math.floor(input.maxHit));
  const dieNo = a2 < 1 && F2 > 0; // a death is possible without food
  const dieFood = a1 < 1 && F1 > 0;
  if (!dieNo && !dieFood) return noDeath;

  // Coarser grid when the work would exceed the cap: one hitpoint cell = `scale` real hitpoints.
  const hourly1 = Math.ceil(F1) + 2;
  const hourly2 = Math.ceil(F2) + 2;
  const scale = Math.max(1, Math.ceil((maxHp * Math.max(hourly1, hourly2, 200)) / WORK_CAP));
  const sc = (x: number) => Math.max(1, Math.round(x / scale));
  const f = input.food;
  const grid = { maxHp: Math.max(1, Math.round(maxHp / scale)), maxHit: sc(maxHit) };
  const prNo: Params = { ...grid, avoid: a2 };
  const pr: Params = {
    ...grid, avoid: a1,
    ...(f ? { food: { trigger: Math.round(f.trigger / scale), limit: f.limit, healing: sc(f.healing) } } : {}),
  };
  let approximate = scale > 1;

  // Without food the hitpoints only go down, so a death is certain eventually.
  const deathNoFood = dieNo ? 1 - interpolate(noFoodSurvival(prNo, hourly2), F2) : 0;
  const noFoodFails = dieNo ? noFoodHitting(prNo)[prNo.maxHp]! : Infinity;

  if (!f || f.stock <= 0 || !dieFood) {
    if (!dieNo) return noDeath;
    return {
      deathChancePerHour: deathNoFood, deathChancePerHourNoFood: deathNoFood, eatsPerFail: 0, foodPerFail: 0, foodLastsFails: Infinity,
      expectedFailsToDeath: noFoodFails, expectedHoursToDeath: noFoodFails / F2, canDie: true, approximate,
    };
  }
  const g = dieNo ? noFoodHitting(prNo) : new Float64Array(0);

  // Pass 1, with food (unlimited): the death chance in the first hour and the steady eating rate.
  const lethal = canDieWithFood(pr);
  const avgHit = Math.max(1, ((pr.maxHit + 1) / 2) * (1 - a1));
  const maxSteps = Math.max(hourly1 + 1, Math.floor(WORK_CAP / pr.maxHp));
  const warm = Math.min(maxSteps, Math.max(lethal ? hourly1 : 0, 300, Math.ceil((3 * pr.maxHp) / avgHit)));
  const preservedAway = 1 - Math.min(1, Math.max(0, f.preservation));
  const survFood: number[] = [1];
  let eatsAll = 0, aliveAll = 0, eatsLate = 0, aliveLate = 0;
  let steady = new Float64Array(pr.maxHp + 2);
  {
    let p = new Float64Array(pr.maxHp + 2);
    let nx = new Float64Array(pr.maxHp + 2);
    const sf = new Float64Array(pr.maxHp + 3);
    p[pr.maxHp] = 1;
    let alive = 1;
    for (let n = 0; n < warm && alive > 1e-12; n++) {
      const before = alive;
      const r = step(pr, p, nx, sf, true);
      eatsAll += r.eats; aliveAll += before;
      if (n >= warm / 2) { eatsLate += r.eats; aliveLate += before; }
      alive -= r.death;
      if (n < hourly1) survFood.push(Math.max(0, alive));
      [p, nx] = [nx, p];
    }
    steady = p;
    while (survFood.length < hourly1 + 1) survFood.push(Math.max(0, lethal ? survFood[survFood.length - 1]! : 1));
  }
  const eatsPerFail = aliveLate > 1e-6 ? eatsLate / aliveLate : aliveAll > 0 ? eatsAll / aliveAll : 0;
  const perFail = eatsPerFail * preservedAway;
  const foodFails = perFail > 0 ? f.stock / perFail : Infinity;
  const deathFood = lethal ? 1 - interpolate(survFood, F1) : 0;
  const base = { deathChancePerHour: deathFood, deathChancePerHourNoFood: deathNoFood, eatsPerFail, foodPerFail: perFail, foodLastsFails: foodFails };
  const phase2Of = (dist: Float64Array, mass: number): number => {
    if (!dieNo) return Infinity;
    let sum = 0;
    for (let h = 1; h <= pr.maxHp; h++) sum += dist[h]! * g[h]!;
    return mass > 0 ? sum : 0;
  };
  const result = (fails1: number, fails2: number): SurvivalOutcome => {
    const hours = fails1 / F1 + (fails2 === 0 ? 0 : fails2 / F2);
    return { ...base, expectedFailsToDeath: fails1 + fails2, expectedHoursToDeath: hours, canDie: true, approximate };
  };

  if (!lethal) {
    // No hit can kill while food lasts: the food phase is linear, then the steady-state hitpoints decide the rest.
    if (!Number.isFinite(foodFails)) return { ...noDeath, ...base, deathChancePerHourNoFood: deathNoFood, foodLastsFails: Infinity, approximate };
    if (!dieNo) return { ...noDeath, ...base, deathChancePerHourNoFood: 0, approximate };
    let mass = 0;
    for (let h = 1; h <= pr.maxHp; h++) mass += steady[h]!;
    return result(foodFails, phase2Of(steady, mass) / (mass || 1));
  }

  // Pass 2: expected failed steals to the first death: with food for `foodFails` steals, then without.
  const stockSteps = Number.isFinite(foodFails) ? Math.floor(foodFails) : Infinity;
  let p = new Float64Array(pr.maxHp + 2);
  let nx = new Float64Array(pr.maxHp + 2);
  const sf = new Float64Array(pr.maxHp + 3);
  p[pr.maxHp] = 1;
  let alive = 1;
  let phase1 = 0;
  let hazard = 0;
  let used = 0;
  let stable = 0;
  let converged = false;
  for (; used < Math.min(stockSteps, maxSteps) && alive > 1e-12; used++) {
    const before = alive;
    const r = step(pr, p, nx, sf, true);
    phase1 += before;
    alive -= r.death;
    const hz = before > 0 ? r.death / before : 0;
    // the hazard settles once the hitpoint distribution has reached its steady shape
    stable = hz > 1e-13 && Math.abs(hz - hazard) <= 1e-10 * hz ? stable + 1 : 0;
    hazard = hz;
    [p, nx] = [nx, p];
    if (stable >= 25 && used >= warm) { converged = true; used++; break; }
  }
  const phase2 = (): number => phase2Of(p, alive);
  if (alive <= 1e-12) return result(phase1, 0);
  if (used >= stockSteps) return result(phase1, phase2());
  if (hazard > 1e-13) {
    if (!converged) approximate = true;
    const rest = stockSteps - used;
    const tail = Number.isFinite(rest) ? (alive * (1 - (1 - hazard) ** rest)) / hazard : alive / hazard;
    const kept = Number.isFinite(rest) ? (1 - hazard) ** rest : 0;
    return result(phase1 + tail, kept > 0 ? kept * phase2() : 0);
  }
  if (!Number.isFinite(stockSteps)) return { ...noDeath, ...base, deathChancePerHourNoFood: deathNoFood, approximate: true };
  approximate = true;
  return result(phase1 + (stockSteps - used) * alive, phase2());
}
