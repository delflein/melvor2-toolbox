import { existsSync, readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { saveInputToCompressed } from '../src/save/decode.ts';
import { parseSaveStructure, SUPPORTED_SAVE_VERSION } from '../src/save/structure.ts';
import {
  readArtisanAction, readBank, readExperience, readMasteryGuild, readPets, readShop, readToolbelt, readWallet,
} from '../src/save/components.ts';
import { levelFromXp, xpForLevel } from '../src/game/experience.ts';

describe('experience table', () => {
  // The game computes pow(2^(1/7), i) rather than 2^(i/7); float rounding at multiples of 7
  // makes it differ slightly from the textbook table (99 = 13,034,427, not 13,034,431).
  it('matches the game table', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(83);
    expect(xpForLevel(50)).toBe(101331);
    expect(xpForLevel(99)).toBe(13034427);
    expect(levelFromXp(0)).toBe(1);
    expect(levelFromXp(82)).toBe(1);
    expect(levelFromXp(83)).toBe(2);
    expect(levelFromXp(13034427)).toBe(99);
  });

  it('round-trips level -> xp -> level', () => {
    for (let l = 1; l <= 120; l++) expect(levelFromXp(xpForLevel(l))).toBe(l);
  });
});

// Local-only fixture: the developer's own save (git-ignored). Skipped when absent.
const SAVE = 'saves/my-save.txt';
const hasSave = existsSync(SAVE);

describe.skipIf(!hasSave)('real save', () => {
  if (!hasSave) return; // skipped suites are still collected; don't load fixtures
  const load = () => {
    const compressed = saveInputToCompressed(readFileSync(SAVE, 'utf8'));
    const bytes = new Uint8Array(brotliDecompressSync(compressed, { finishFlush: constants.BROTLI_OPERATION_FLUSH }));
    return parseSaveStructure(bytes);
  };

  it('parses header and every entity region', () => {
    const save = load();
    expect(save.header.version).toBe(SUPPORTED_SAVE_VERSION);
    expect(save.entities.size).toBeGreaterThan(30);
    expect(save.entities.has('MelvorBase:Smithing')).toBe(true);
  });

  it('reads skill XP for every skill entity', () => {
    const save = load();
    let skills = 0;
    for (const e of save.entities.values()) {
      const xp = e.components.get('Experience');
      if (!xp) continue;
      skills++;
      const value = readExperience(xp);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(value)).toBe(true);
    }
    expect(skills).toBeGreaterThanOrEqual(20);
  });

  it('skill levels sum to the header total level', () => {
    const save = load();
    let total = 0;
    for (const e of save.entities.values()) {
      const xp = e.components.get('Experience');
      if (xp) total += levelFromXp(readExperience(xp));
    }
    expect(total).toBe(save.header.totalLevel);
  });

  it('reads every mastery guild, pets and toolbelt component', () => {
    const save = load();
    for (const e of save.entities.values()) {
      const guild = e.components.get('MasteryGuild');
      if (guild) expect(Object.keys(readMasteryGuild(guild).tasks).length).toBeGreaterThan(0);
      const pets = e.components.get('Pets');
      if (pets) readPets(pets);
      const toolbelt = e.components.get('Toolbelt');
      if (toolbelt) readToolbelt(toolbelt);
    }
  });

  it('reads bank, wallet and shop', () => {
    const save = load();
    const bank = save.entities.get('MelvorBase:Bank')!;
    const tabs = readBank(bank.components.get('Inventory')!);
    expect(tabs.length).toBeGreaterThan(0);
    expect(tabs.flatMap((t) => t.stacks).every((s) => s.item.includes(':'))).toBe(true);
    const wallet = readWallet(bank.components.get('Wallet')!);
    expect(wallet['MelvorBase:GoldPieces']).toBe(save.header.gp);
    const shop = readShop(save.entities.get('MelvorBase:Shop')!.components.get('Shop')!);
    expect(Object.keys(shop).length).toBeGreaterThan(0);
  });

  it('reads artisan action state', () => {
    const save = load();
    for (const id of ['Smithing', 'Crafting', 'Fletching', 'Runecrafting', 'Beastcrafting']) {
      const a = readArtisanAction(save.entities.get(`MelvorBase:${id}`)!.components.get('Action')!);
      expect(a.timer.waitTicks).toBeGreaterThan(0);
      expect(Object.keys(a.recipeHealth).length).toBeGreaterThan(0);
    }
  });
});
