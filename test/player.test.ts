import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import * as c from '../src/save/components.ts';
import { buildPlayerState, decodeSaveBytes, describeAction } from '../src/save/player.ts';
import { saveInputToCompressed } from '../src/save/decode.ts';
import { parseSaveStructure, type SaveStructure } from '../src/save/structure.ts';

// Local-only fixtures (git-ignored). Tests skip when absent.
const FIXTURES = [
  { name: 'my-save.txt (character select)', path: 'saves/my-save.txt', live: false },
  { name: 'live-smithing.sav (Smithing running)', path: 'saves/live-smithing.sav', live: true },
];

const flushBrotli = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));

function loadInput(path: string): string | Uint8Array {
  const file = readFileSync(path);
  return path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8');
}

function loadStructure(path: string): SaveStructure {
  return parseSaveStructure(flushBrotli(saveInputToCompressed(loadInput(path))));
}

type StrictReader = (b: Uint8Array, strict: boolean) => unknown;

/** Component id -> reader, for components that exist on several entities (regardless of entity). */
const BY_COMPONENT: Record<string, StrictReader> = {
  Experience: c.readExperience,
  Wallet: c.readWallet,
  Shop: c.readShop,
  Quests: c.readQuests,
  Toolbelt: c.readToolbeltState,
  Pets: c.readPets,
  Statistics: c.readStatistics,
  MasteryGuild: c.readMasteryGuild,
  Equipment: c.readEquipment,
  Loadouts: c.readLoadouts,
  Techniques: c.readAgilityTechniques,
  Journal: c.readHuntingJournal,
  BaitComponent: c.readFishingBait,
  Bonfire: c.readBonfire,
  GrainMill: c.readFarmingGrainMill,
  GrainMillInventory: c.readStackableInventoryComponent,
};

/** "Action" / "Passive" readers by skill entity. */
const BY_SKILL: Record<string, Record<string, StrictReader>> = {
  Smithing: { Action: c.readArtisanAction },
  Crafting: { Action: c.readArtisanAction },
  Runecrafting: { Action: c.readArtisanAction },
  Fletching: { Action: c.readArtisanAction },
  Beastcrafting: { Action: c.readArtisanAction },
  Cooking: { Action: c.readCategorizedAction },
  Firemaking: { Action: c.readCategorizedAction },
  Herblore: { Action: c.readHerbloreAction },
  Woodcutting: { Action: c.readWoodcuttingAction },
  Mining: { Action: c.readMiningAction },
  Fishing: { Action: c.readFishingAction },
  Hunting: { Action: c.readHuntingAction },
  Agility: { Action: c.readAgilityAction },
  Thieving: { Action: c.readThievingAction },
  Astrology: { Action: c.readAstrologyAction },
  Combat: { Action: c.readCombatAction },
  Farming: { Passive: c.readFarmingPassive },
  Ranching: { Passive: c.readRanchingPassive },
};

for (const fx of FIXTURES) {
  describe.skipIf(!existsSync(fx.path))(`player state: ${fx.name}`, () => {
    const save = () => loadStructure(fx.path);

    it('every implemented component reader is byte-exact (strict)', () => {
      const s = save();
      const seen = new Set<string>();
      for (const e of s.entities.values()) {
        const skill = e.id.replace('MelvorBase:', '');
        for (const [cid, bytes] of e.components) {
          const reader = BY_SKILL[skill]?.[cid] ?? BY_COMPONENT[cid];
          if (!reader) continue;
          seen.add(`${skill}/${cid}`);
          expect(() => reader(bytes, true), `${e.id}/${cid}`).not.toThrow();
        }
      }
      // Guard against silently testing nothing.
      for (const key of [
        'Woodcutting/Action', 'Mining/Action', 'Fishing/Action', 'Firemaking/Action', 'Cooking/Action', 'Herblore/Action',
        'Hunting/Action', 'Agility/Action', 'Thieving/Action', 'Astrology/Action', 'Smithing/Action', 'Combat/Equipment',
        'Combat/Toolbelt', 'Fishing/BaitComponent', 'Firemaking/Bonfire', 'Agility/Techniques', 'Hunting/Journal',
        'Quests/Quests', 'Farming/Passive', 'Farming/GrainMill', 'Farming/GrainMillInventory', 'Ranching/Passive', 'Combat/Loadouts',
      ]) expect(seen.has(key), key).toBe(true);
    });

    it('decodes the Statistics of every entity that has one, byte-exact', () => {
      const s = save();
      const withStats = [...s.entities.values()].filter((e) => e.components.has('Statistics'));
      expect(withStats.length).toBeGreaterThanOrEqual(23);
      for (const e of withStats) expect(() => c.readStatistics(e.components.get('Statistics')!, true), e.id).not.toThrow();
      const p = buildPlayerState(s, { strict: true });
      expect(Object.keys(p.statistics).sort()).toEqual(withStats.map((e) => e.id).sort());
      const wc = p.statistics['MelvorBase:Woodcutting']!;
      expect(typeof wc['MelvorBase:WoodcuttingActions']).toBe('number');
      const gained = wc['MelvorBase:WoodcuttingItemGained'] as Record<string, number>;
      expect(gained['MelvorBase:NormalLog']).toBeGreaterThan(0);
      // Per-skill extra groups follow the item/currency groups.
      expect(p.statistics['MelvorBase:Agility']!['MelvorBase:AgilityCourseCompleted']).toBeTypeOf('object');
      expect(p.statistics['MelvorBase:Slayer']!['MelvorBase:SlayerMasterTasksCompleted']).toBeTypeOf('object');
    });

    it('mastery tasks: trigger-only tasks with a met trigger are complete (CheckIfMet)', () => {
      const s = save();
      const p = buildPlayerState(s);
      let triggerOnly = 0;
      for (const e of s.entities.values()) {
        const g = e.components.has('MasteryGuild') ? c.readMasteryGuild(e.components.get('MasteryGuild')!, true) : null;
        if (!g) continue;
        for (const [tid, t] of Object.entries(g.tasks)) {
          const prog = p.mastery[e.id]![tid]!;
          expect(prog.triggerGoalMet).toBe(t.triggerGoalMet);
          expect(prog.complete).toBe((t.goal ? t.goal.isComplete : true) && t.triggerGoalMet);
          if (!t.goal && t.triggerGoalMet && prog.complete) triggerOnly++;
        }
      }
      expect(triggerOnly).toBeGreaterThan(0);
    });

    it('marks condition-goal tasks as needsEvaluation when told which ones they are', () => {
      const s = save();
      const first = [...s.entities.values()].find((e) => e.components.has('MasteryGuild'))!;
      const tid = Object.keys(c.readMasteryGuild(first.components.get('MasteryGuild')!).tasks)[0]!;
      const p = buildPlayerState(s, { conditionTaskIds: new Set([tid]) });
      expect(p.mastery[first.id]![tid]!.needsEvaluation).toBe(true);
      expect(buildPlayerState(s).mastery[first.id]![tid]!.needsEvaluation).toBeUndefined();
    });

    it('builds a PlayerState with no warnings (strict)', () => {
      const p = buildPlayerState(save(), { strict: true });
      expect(p.warnings).toEqual([]);
    });

    it('skill levels sum to the header total level; gold equals header gp', () => {
      const s = save();
      const p = buildPlayerState(s);
      const total = Object.values(p.skills).reduce((a, k) => a + k.level, 0);
      expect(total).toBe(s.header.totalLevel);
      expect(p.gold).toBe(s.header.gp);
      expect(p.currencies['MelvorBase:GoldPieces']).toBe(s.header.gp);
    });

    it('has bank totals without placeholders', () => {
      const p = buildPlayerState(save());
      expect(Object.keys(p.bank.totals).length).toBeGreaterThan(0);
      expect(Object.values(p.bank.totals).every((q) => q > 0)).toBe(true);
      const tabTotal = p.bank.tabs.reduce((n, t) => n + t.items.length, 0);
      expect(tabTotal).toBeGreaterThanOrEqual(Object.keys(p.bank.totals).length);
    });

    it('decodes equipment, toolbelt, extras for rate-relevant skills', () => {
      const p = buildPlayerState(save());
      expect(p.toolbelt['MelvorBase:Combat']).toBeDefined();
      expect(p.equipment).toBeDefined();
      const ex = (s: string) => p.skillExtras[`MelvorBase:${s}`]!;
      for (const s of ['Woodcutting', 'Mining', 'Fishing', 'Firemaking', 'Cooking', 'Herblore', 'Hunting', 'Agility', 'Thieving', 'Astrology']) {
        expect(ex(s).action, s).toBeDefined();
      }
      expect(ex('Fishing')).toHaveProperty('bait');
      expect(ex('Firemaking').bonfire).toBeDefined();
      expect(Object.keys(ex('Agility').techniques as object).length).toBeGreaterThan(0);
      expect(ex('Hunting').journal).toBeDefined();
      expect(ex('Farming').passive).toBeDefined();
      expect(ex('Ranching').passive).toBeDefined();
    });

    it('decodeSaveBytes gives the same state as buildPlayerState', async () => {
      const viaBytes = await decodeSaveBytes(loadInput(fx.path), flushBrotli);
      expect(viaBytes).toEqual(buildPlayerState(save()));
    });

    if (fx.live) {
      it('has an active Smithing action (header says Steel Shield; the fixture is not Steel Bars)', () => {
        const p = buildPlayerState(save());
        expect(p.activeActions).toHaveLength(1);
        const a = p.activeActions[0]!;
        expect(a.skill).toBe('MelvorBase:Smithing');
        expect(a.recipe).toBe('MelvorBase:SteelShield');
        expect(save().header.activeActionName).toBe('Steel Shield');
        expect(a.waitTicks).toBeGreaterThan(0);
        expect(a.ticksLeft).toBeGreaterThanOrEqual(0);
        expect(a.stepsRemaining).toBeGreaterThan(0);
      });
    } else {
      it('has no active actions', () => {
        expect(buildPlayerState(save()).activeActions).toEqual([]);
      });
    }
  });
}

describe('herblore action', () => {
  it('reports bottlesRemaining separately from artisan stepsRemaining', () => {
    const action = {
      isStarted: true, timer: { autoRestart: true, state: 1, waitTicks: 100, ticksLeft: 40 },
      selectedRecipe: 'MelvorBase:A', creatingRecipe: 'MelvorBase:A',
      recipes: { 'MelvorBase:A': { state: 0, bottlesRemaining: 7 } },
    } as unknown as c.HerbloreActionState;
    const a = describeAction('MelvorBase:Herblore', 'Action', action);
    expect(a.bottlesRemaining).toBe(7);
    expect(a.stepsRemaining).toBeUndefined();
    expect(a.waitTicks).toBe(100);
  });
});

describe('reader robustness', () => {
  it('strict mode flags trailing bytes and truncation', () => {
    const exp = new Uint8Array(9); // a double + 1 stray byte
    expect(() => c.readExperience(exp, true)).toThrow(/unread/);
    expect(c.readExperience(exp)).toBe(0);
    expect(() => c.readExperience(new Uint8Array(3))).toThrow();
  });
});
