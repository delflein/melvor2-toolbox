/**
 * Save container decoding: Base64 save string -> Brotli stream -> raw save bytes.
 *
 * The game flushes its BrotliStream but never closes it, so the stream has no final
 * block. Decoders must be run in flush mode and accept an unterminated stream.
 */
export type BrotliDecoder = (compressed: Uint8Array) => Uint8Array | Promise<Uint8Array>;

export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(clean, 'base64'));
}

/** Accepts either a pasted save string (Base64) or the raw .sav file bytes. */
export function saveInputToCompressed(input: string | Uint8Array): Uint8Array {
  return typeof input === 'string' ? base64ToBytes(input) : input;
}
