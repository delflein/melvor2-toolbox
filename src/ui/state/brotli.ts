/**
 * Browser Brotli decoding for the save container.
 *
 * Decoder: brotli-dec-wasm (~200 KB wasm, bundled by Vite, works offline). We use its streaming API because
 * the game's Brotli stream is flushed but never finished: the one-shot decompress() reports an error, while the
 * streaming decoder simply returns everything decodable and asks for more input (NeedsMoreInput).
 * Native DecompressionStream('brotli') is deliberately not used (not universally available, and it rejects
 * truncated streams).
 */
import type * as BrotliModule from 'brotli-dec-wasm/web';

export type BrotliWasm = typeof BrotliModule;

const CHUNK = 1 << 20;

/** Decode a possibly unterminated Brotli stream with an initialised brotli-dec-wasm module. */
export function decodeWithModule(mod: BrotliWasm, input: Uint8Array): Uint8Array {
  const stream = new mod.DecompressStream();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let offset = 0;
  try {
    for (;;) {
      const res = stream.decompress(input.subarray(offset), CHUNK);
      offset += res.input_offset;
      if (res.buf.length) {
        // buf lives in a wasm-backed view that may be reused: copy.
        chunks.push(res.buf.slice());
        total += res.buf.length;
      }
      // Output is capped per call, so keep draining until nothing more comes out. The stream never ends with a final
      // block, so a flush-only end shows up as NeedsMoreInput with an empty buffer and all input consumed.
      if (res.code === mod.BrotliStreamResultCode.ResultSuccess) break;
      if (res.code === mod.BrotliStreamResultCode.NeedsMoreInput && res.buf.length === 0) break;
    }
  } finally {
    stream.free();
  }
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

let modPromise: Promise<BrotliWasm> | null = null;

function loadModule(): Promise<BrotliWasm> {
  modPromise ??= (async () => {
    const [mod, wasm] = await Promise.all([
      import('brotli-dec-wasm/web'),
      import('brotli-dec-wasm/web/bg.wasm?url'),
    ]);
    await mod.default({ module_or_path: fetch(wasm.default) });
    return mod;
  })();
  modPromise.catch(() => (modPromise = null));
  return modPromise;
}

/** Browser entry point: decompress save bytes (passes as the `brotli` argument of decodeSaveBytes). */
export async function brotliDecode(compressed: Uint8Array): Promise<Uint8Array> {
  return decodeWithModule(await loadModule(), compressed);
}
