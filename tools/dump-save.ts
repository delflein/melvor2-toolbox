/**
 * Dev tool: decode a save (Base64 save-string file or .sav) and print the PlayerState summary.
 *   npm run dump-save -- saves/my-save.txt
 * Add --json to print the complete PlayerState as JSON instead.
 */
import { readFileSync } from 'node:fs';
import { brotliDecompressSync, constants } from 'node:zlib';
import { decodeSaveBytes } from '../src/save/player.ts';
import type { PlayerState } from '../src/model/player.ts';

const args = process.argv.slice(2);
const json = args.includes('--json');
const path = args.find((a) => !a.startsWith('--')) ?? 'saves/my-save.txt';
const file = readFileSync(path);
const input = path.endsWith('.sav') ? new Uint8Array(file) : file.toString('utf8');
const state: PlayerState = await decodeSaveBytes(
  input,
  (b) => new Uint8Array(brotliDecompressSync(b, { finishFlush: constants.BROTLI_OPERATION_FLUSH })),
  { strict: true },
);

if (json) {
  console.log(JSON.stringify(state, null, 2));
  process.exit(0);
}

const short = (id: string | null | undefined) => (id ? id.slice(id.indexOf(':') + 1) : '-');
const m = state.meta;
console.log(`${m.characterName} (${m.gamemode}) · save ${m.saveVersionName} · ${new Date(m.timestamp).toISOString()}`);
console.log(`Total level ${m.totalLevel} · GP ${state.gold} · currencies ${JSON.stringify(state.currencies)}`);

console.log('\nActive actions:');
if (!state.activeActions.length) console.log('  none');
for (const a of state.activeActions) {
  console.log(`  ${short(a.skill)}/${a.component}: ${short(a.recipe)}${a.location ? ` @ ${short(a.location)}` : ''}` +
    `${a.path ? ` path ${short(a.path)}` : ''} · steps left ${a.stepsRemaining ?? '-'} · timer ${a.ticksLeft ?? '-'}/${a.waitTicks ?? '-'} ticks`);
}

console.log('\nSkills:');
for (const [id, s] of Object.entries(state.skills)) {
  const tasks = Object.values(state.mastery[id] ?? {});
  console.log(`  ${short(id).padEnd(14)} lvl ${String(s.level).padStart(3)}  xp ${Math.floor(s.xp).toString().padStart(10)}  guild ${tasks.filter((t) => t.complete).length}/${tasks.length}`);
}

console.log('\nPer-skill selection (Action component):');
for (const [id, ex] of Object.entries(state.skillExtras)) {
  const a = ex.action as Record<string, unknown> | undefined;
  if (!a) continue;
  const pick = ['selectedRecipe', 'creatingRecipe', 'cuttingTree', 'currentRock', 'currentLocation', 'currentRecipe', 'selectedAnimal',
    'currentAnimal', 'selectedLocation', 'currentCourse', 'currentPath', 'selectedConstellation', 'studiedConstellation', 'selectedPotionGroup'];
  const sel = pick.filter((k) => a[k]).map((k) => `${k}=${short(a[k] as string)}`).join(' ');
  console.log(`  ${short(id).padEnd(14)} started ${String(a.isStarted)}  ${sel}`);
}

console.log('\nEquipment:');
for (const [slot, e] of Object.entries(state.equipment)) console.log(`  ${short(slot).padEnd(14)} ${short(e.item)}${e.quantity > 1 ? ` x${e.quantity}` : ''}`);
console.log(`  (${Object.keys(state.equipmentLoadouts).length} equipment loadouts)`);

console.log('\nToolbelts:');
for (const [skill, slots] of Object.entries(state.toolbelt)) {
  const items = Object.values(slots).map((s) => short(s.item));
  if (items.length) console.log(`  ${short(skill).padEnd(14)} ${items.join(', ')}`);
}

console.log('\nExtras:');
const ex = state.skillExtras;
console.log('  Fishing bait:', short(ex['MelvorBase:Fishing']?.bait as string | null));
console.log('  Firemaking bonfire:', JSON.stringify(ex['MelvorBase:Firemaking']?.bonfire));
const techniques = ex['MelvorBase:Agility']?.techniques as Record<string, number> | undefined;
console.log('  Agility techniques:', techniques ? Object.entries(techniques).map(([k, v]) => `${short(k)}=${Math.floor(v)}`).join(' ') : '-');
const ast = (ex['MelvorBase:Astrology']?.action as { constellations: Record<string, { knowledge: number; unlockedMinorNodes: string[]; unlockedMajorNodes: string[] }> } | undefined)?.constellations ?? {};
console.log('  Astrology (minor/major nodes):', Object.entries(ast).map(([k, v]) => `${short(k)} ${v.unlockedMinorNodes.length}/${v.unlockedMajorNodes.length}`).join(', ') || '-');
const journal = ex['MelvorBase:Hunting']?.journal as { entries: Record<string, { isDiscovered: boolean }> } | undefined;
console.log('  Hunting journal: discovered', Object.values(journal?.entries ?? {}).filter((e) => e.isDiscovered).length, '/', Object.keys(journal?.entries ?? {}).length);
const farm = ex['MelvorBase:Farming']?.passive as { plots: Record<string, { state: string; recipe: string | null }> } | undefined;
console.log('  Farming plots:', Object.entries(farm?.plots ?? {}).map(([k, p]) => `${short(k)}:${p.state}${p.recipe ? `(${short(p.recipe)})` : ''}`).join(' ') || '-');
const ranch = ex['MelvorBase:Ranching']?.passive as { lands: Record<string, { isPurchased: boolean; enclosure: string | null; data: { animals: unknown[] } | null }> } | undefined;
console.log('  Ranching lands:', Object.entries(ranch?.lands ?? {}).map(([k, l]) => `${short(k)}:${l.isPurchased ? (l.enclosure ? `${short(l.enclosure)}[${l.data?.animals.length} animals]` : 'bought') : 'locked'}`).join(' ') || '-');

const bankItems = Object.keys(state.bank.totals).length;
console.log(`\nBank: ${state.bank.tabs.length} tabs, ${bankItems} distinct items · shop purchases ${Object.keys(state.shop).length} · pets unlocked ${Object.values(state.pets).filter(Boolean).length}/${Object.keys(state.pets).length}`);
console.log(`\nWarnings: ${state.warnings.length ? '\n  ' + state.warnings.join('\n  ') : 'none'}`);
