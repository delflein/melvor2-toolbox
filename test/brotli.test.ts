import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import * as mod from 'brotli-dec-wasm/web';
import { decodeWithModule } from '../src/ui/state/brotli.ts';
import { base64ToBytes } from '../src/save/decode.ts';

const wasmPath = new URL('../node_modules/brotli-dec-wasm/pkg/brotli_dec_wasm_bg.wasm', import.meta.url);
mod.initSync({ module: readFileSync(wasmPath) });

const str = 'saves/my-save.txt';
const sav = 'saves/live-smithing.sav';

describe('brotli (unterminated stream)', () => {
  it.skipIf(!existsSync(str))('decodes the pasted save string', () => {
    const out = decodeWithModule(mod, base64ToBytes(readFileSync(str, 'utf8')));
    expect(out.length).toBe(2_608_975);
  });
  it.skipIf(!existsSync(sav))('decodes the raw .sav bytes', () => {
    const out = decodeWithModule(mod, new Uint8Array(readFileSync(sav)));
    expect(out.length).toBeGreaterThan(1_000_000);
  });
});
