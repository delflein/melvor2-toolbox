import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameDataFromFile } from '../src/data/load.ts';
import type { GameData } from '../src/data/types.ts';
import type { PlayerState, QuestProgress } from '../src/model/player.ts';
import { decodeSaveBytes } from '../src/save/player.ts';
import { computeSkillRates, createRateContext } from '../src/engine/rates/index.ts';
import { isDisplayed, requirementStatus, type RateContext } from '../src/engine/rates/common.ts';
import { getBankIndex } from '../src/engine/bank.ts';
import { buildSearchIndex, search } from '../src/engine/search.ts';

const DATA_PATH = 'public/data/game-data.json';
const FIXTURES = [
  { name: 'my-save.txt', path: 'saves/my-save.txt' },
  { name: 'live-smithing.sav', path: 'saves/live-smithing.sav' },
];
const flush = (b: Uint8Array) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
async function loadPlayer(path: string): Promise<PlayerState> {
  const file = readFileSync(path);
  return decodeSaveBytes(path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8'), flush, { strict: true });
}
const M = 'MelvorBase:';
const ids = (data: GameData, player: PlayerState, skill: string) => {
  const rc = createRateContext(data, player);
  return new Set(computeSkillRates(rc, `${M}${skill}`).rows.map((r) => r.actionId));
};

/** A quest in progress whose `step` is the active one (all earlier steps complete). */
function withQuestAt(player: PlayerState, quest: string, step: number): PlayerState {
  const q = structuredClone(player.quests[quest]!) as QuestProgress;
  q.state = 'InProgress';
  q.steps.forEach((s, i) => {
    s.state = i < step ? 'Complete' : i === step ? 'Active' : 'Inactive';
    s.tasks.forEach((t, j) => { t.state = i < step ? 'Complete' : i === step && j === 0 ? 'Active' : 'Inactive'; });
  });
  return { ...player, quests: { ...player.quests, [quest]: q } };
}

describe('quest conditions (synthetic)', () => {
  const quest = (state: QuestProgress['state'], stepStates: ('Inactive' | 'Active' | 'Complete')[]): QuestProgress => ({
    state,
    steps: stepStates.map((s, i) => ({
      id: String(i), state: s, visible: true,
      tasks: [{ id: '0', state: s, visible: true, goals: { '0': { complete: s === 'Complete', active: s === 'Active' } } }],
    })),
  });
  const player = { skills: {}, shop: {}, quests: { 'M:Q': quest('InProgress', ['Complete', 'Active', 'Inactive']) } } as unknown as PlayerState;
  const rc = { player, data: { quests: [] }, ix: {}, guild: {} } as unknown as RateContext;
  const st = (r: Record<string, unknown>) => requirementStatus(rc, { quest: 'M:Q', ...r } as never).met;

  it('QuestStepActive indexes the ordered step list; optional task must be active', () => {
    expect(st({ type: `${M}QuestStepActive`, step: 1 })).toBe(true);
    expect(st({ type: `${M}QuestStepActive`, step: 0 })).toBe(false);
    expect(st({ type: `${M}QuestStepActive`, step: 2 })).toBe(false);
    expect(st({ type: `${M}QuestStepActive`, step: 1, task: 0 })).toBe(true);
    expect(st({ type: `${M}QuestStepActive`, step: 1, task: 5 })).toBe(false);
  });
  it('QuestComplete needs Claimed; QuestTaskGoalActive = task active and goal incomplete; DemoLocked is false', () => {
    expect(st({ type: `${M}QuestComplete` })).toBe(false);
    expect(st({ type: `${M}QuestTaskGoalActive`, step: 1, task: 0, goalId: '0' })).toBe(true);
    expect(st({ type: `${M}QuestTaskGoalActive`, step: 0, task: 0, goalId: '0' })).toBe(false);
    expect(requirementStatus(rc, { type: `${M}DemoLocked` }).met).toBe(false);
    const done = { ...player, quests: { 'M:Q': quest('Claimed', ['Complete', 'Complete', 'Complete']) } } as unknown as PlayerState;
    expect(requirementStatus({ ...rc, player: done }, { type: `${M}QuestComplete`, quest: 'M:Q' }).met).toBe(true);
    expect(requirementStatus({ ...rc, player: done }, { type: `${M}QuestStepActive`, quest: 'M:Q', step: 1 }).met).toBe(false);
  });
  it('isDisplayed: absent = true; OR groups; unknown never hides', () => {
    const q = (step: number, isOr = false) => ({ type: `${M}QuestStepActive`, quest: 'M:Q', step, ...(isOr ? { isOr: true } : {}) });
    expect(isDisplayed(rc, {})).toBe(true);
    expect(isDisplayed(rc, { displayRequirements: [q(0)] })).toBe(false);
    expect(isDisplayed(rc, { displayRequirements: [q(0), q(1, true)] })).toBe(true);
    expect(isDisplayed(rc, { displayRequirements: [q(1), q(0)] })).toBe(false);
  });
});

describe.skipIf(!existsSync(DATA_PATH) || !FIXTURES.every((f) => existsSync(f.path)))('display requirements on real saves', () => {
  let data: GameData;
  beforeAll(async () => { data = await loadGameDataFromFile(DATA_PATH); });

  for (const fx of FIXTURES) {
    describe(fx.name, () => {
      let player: PlayerState;
      beforeAll(async () => { player = await loadPlayer(fx.path); });

      it('decodes the quests (byte-exact via strict load)', () => {
        expect(player.warnings).toEqual([]);
        expect(Object.keys(player.quests).length).toBe(17); // the save only holds the main-story quests (MQ*)
        expect(player.quests[`${M}MQ10`]).toBeDefined();
      });

      it('hides quest-gated actions unless the quest step is active', () => {
        const mq10 = player.quests[`${M}MQ10`]!;
        const stonehopperVisible = mq10.state === 'InProgress' && mq10.steps[3]?.state === 'Active';
        expect(ids(data, player, 'Firemaking').has(`${M}StonehopperSmokeOut`)).toBe(stonehopperVisible);
        expect(stonehopperVisible).toBe(false); // both fixtures: MQ10 not started
        expect(ids(data, player, 'Cooking').has(`${M}ReliefRationsMeat`)).toBe(false);
        expect(ids(data, player, 'Thieving').has(`${M}CapitalGuard`)).toBe(false);
        for (const w of ['FortressWall1', 'FortressWall2']) expect(ids(data, player, 'Woodcutting').has(`${M}${w}`)).toBe(false);
        // ungated actions stay
        expect(ids(data, player, 'Firemaking').has(`${M}Brazier1`)).toBe(false);
        expect(ids(data, player, 'Firemaking').size).toBeGreaterThan(10);
      });

      it('a patched save with the quest step active shows the action', () => {
        expect(ids(data, withQuestAt(player, `${M}MQ10`, 3), 'Firemaking').has(`${M}StonehopperSmokeOut`)).toBe(true);
        expect(ids(data, withQuestAt(player, `${M}MQ10`, 5), 'Thieving').has(`${M}CapitalGuard`)).toBe(true);
        expect(ids(data, withQuestAt(player, `${M}MQ9`, 2), 'Cooking').has(`${M}ReliefRationsMeat`)).toBe(true);
        expect(ids(data, withQuestAt(player, `${M}MQ6`, 1), 'Woodcutting').has(`${M}FortressWall1`)).toBe(true);
        // a hidden parent hides children, a shown parent shows them
        expect(ids(data, player, 'Fishing').has(`${M}LifebinderPool`)).toBe(false);
        expect(ids(data, withQuestAt(player, `${M}MQ17`, 2), 'Fishing').has(`${M}LifebinderPool`)).toBe(true);
      });

      it('hidden rows vanish from the bank index and the search', () => {
        const rc = createRateContext(data, player);
        expect(getBankIndex(rc).rows.some((r) => r.actionId === `${M}StonehopperSmokeOut`)).toBe(false);
        expect(search(buildSearchIndex(rc), 'Stonehopper Smoke').some((r) => JSON.stringify(r).includes('StonehopperSmokeOut'))).toBe(false);
        const rc2 = createRateContext(data, withQuestAt(player, `${M}MQ10`, 3));
        expect(getBankIndex(rc2).rows.some((r) => r.actionId === `${M}StonehopperSmokeOut`)).toBe(true);
      });
    });
  }
});
