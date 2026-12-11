/**
 * Dispatch: skill id -> rate engine. Each module exports `rates(rc, skill): SkillRates`.
 */
import type { SkillRates } from '../types.ts';
import { isActionDisplayed, unsupported, type RateContext } from './common.ts';
import * as artisan from './artisan.ts';
import * as cooking from './cooking.ts';
import * as herblore from './herblore.ts';
import * as firemaking from './firemaking.ts';
import * as woodcutting from './woodcutting.ts';
import * as mining from './mining.ts';
import * as fishing from './fishing.ts';
import * as thieving from './thieving.ts';
import * as hunting from './hunting.ts';
import * as agility from './agility.ts';
import * as astrology from './astrology.ts';
import * as farming from './farming.ts';
import * as ranching from './ranching.ts';

type Engine = { rates(rc: RateContext, skill: string): SkillRates };

export const RATE_ENGINES: Record<string, Engine> = {
  'MelvorBase:Smithing': artisan,
  'MelvorBase:Crafting': artisan,
  'MelvorBase:Fletching': artisan,
  'MelvorBase:Runecrafting': artisan,
  'MelvorBase:Beastcrafting': artisan,
  'MelvorBase:Cooking': cooking,
  'MelvorBase:Herblore': herblore,
  'MelvorBase:Firemaking': firemaking,
  'MelvorBase:Woodcutting': woodcutting,
  'MelvorBase:Mining': mining,
  'MelvorBase:Fishing': fishing,
  'MelvorBase:Thieving': thieving,
  'MelvorBase:Hunting': hunting,
  'MelvorBase:Agility': agility,
  'MelvorBase:Astrology': astrology,
  'MelvorBase:Farming': farming,
  'MelvorBase:Ranching': ranching,
};

export function computeSkillRates(rc: RateContext, skill: string): SkillRates {
  const engine = RATE_ENGINES[skill];
  if (!engine) return unsupported(skill, 'Combat skills are not covered (see spec: combat last)');
  try {
    const out = engine.rates(rc, skill);
    return { ...out, rows: out.rows.filter((row) => isActionDisplayed(rc, skill, row.actionId, row.category)) };
  } catch (e) {
    return unsupported(skill, `Rate engine error: ${(e as Error).message}`);
  }
}

export { createRateContext, withEngine, type RateContext } from './common.ts';
