/**
 * Little-endian reader matching .NET's BinaryWriter as used by the game's SaveWriter.
 * Strings are UTF-8 with a 7-bit encoded length prefix.
 */
const utf8 = new TextDecoder('utf-8', { fatal: true });

export class SaveFormatError extends Error {}

export class BinaryReader {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  pos: number;
  readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = start;
    this.end = end;
  }

  get remaining(): number {
    return this.end - this.pos;
  }

  get atEnd(): boolean {
    return this.pos >= this.end;
  }

  private need(n: number): void {
    if (this.pos + n > this.end) {
      throw new SaveFormatError(`Unexpected end of data at ${this.pos} (need ${n}, have ${this.remaining})`);
    }
  }

  bool(): boolean {
    this.need(1);
    return this.bytes[this.pos++] !== 0;
  }

  u8(): number {
    this.need(1);
    return this.bytes[this.pos++]!;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** Int64 as a JS number. Exact up to 2^53, which covers gold, quantities and timestamps we use. */
  i64(): number {
    this.need(8);
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    return Number(v);
  }

  i64Big(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    return v;
  }

  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  private varint(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = this.u8();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
      if (shift > 28) throw new SaveFormatError(`Bad 7-bit length at ${this.pos}`);
    }
  }

  string(): string {
    const len = this.varint();
    this.need(len);
    const s = utf8.decode(this.bytes.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }

  raw(n: number): Uint8Array {
    this.need(n);
    const v = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  /** .NET Guid.ToByteArray() layout: first three groups little-endian. */
  guid(): string {
    const b = this.raw(16);
    const h = (i: number) => b[i]!.toString(16).padStart(2, '0');
    const g = (idx: number[]) => idx.map(h).join('');
    return `${g([3, 2, 1, 0])}-${g([5, 4])}-${g([7, 6])}-${g([8, 9])}-${g([10, 11, 12, 13, 14, 15])}`;
  }

  /** A length-prefixed region (SaveWriter.StartRegion/EndRegion). Returns a reader scoped to it and skips past it. */
  region(): BinaryReader {
    const len = this.i32();
    if (len < 0) throw new SaveFormatError(`Negative region length at ${this.pos - 4}`);
    this.need(len);
    const sub = new BinaryReader(this.bytes, this.pos, this.pos + len);
    this.pos += len;
    return sub;
  }

  /** Count-prefixed list. */
  list<T>(read: (r: BinaryReader) => T): T[] {
    const n = this.i32();
    if (n < 0) throw new SaveFormatError(`Negative list length at ${this.pos - 4}`);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read(this));
    return out;
  }

  /** Bool-prefixed optional value. */
  optional<T>(read: (r: BinaryReader) => T): T | null {
    return this.bool() ? read(this) : null;
  }
}

/** .NET DateTime.ToBinary(): low 62 bits are ticks (100ns since 0001-01-01), top 2 bits are Kind. */
export function dotnetBinaryDateToMs(value: bigint): number {
  const ticks = value & 0x3fffffffffffffffn;
  const epochTicks = 621355968000000000n; // 1970-01-01
  return Number((ticks - epochTicks) / 10000n);
}
