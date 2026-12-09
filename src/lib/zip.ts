/**
 * A minimal ZIP writer (no dependency): files are stored without compression, which is
 * what PNG and JPEG data want anyway (they are already compressed). Names are UTF-8
 * (general-purpose flag bit 11) and every timestamp is 1980-01-01 00:00, so the same
 * input always gives the same archive.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3), as ZIP uses it. */
export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const UTF8_FLAG = 0x0800;
/** MS-DOS date for 1980-01-01 (time 00:00 is 0). */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const MAX_UINT32 = 0xffffffff;

/** Builds a stored (uncompressed) ZIP archive. Throws above the classic ZIP size limits. */
export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > 0xffff) throw new Error('Too many files for a ZIP archive.');
  const encoder = new TextEncoder();
  const names = entries.map((entry) => encoder.encode(entry.name));
  const crcs = entries.map((entry) => crc32(entry.data));

  let localSize = 0;
  for (const [i, entry] of entries.entries())
    localSize += 30 + (names[i]?.length ?? 0) + entry.data.length;
  let centralSize = 0;
  for (const name of names) centralSize += 46 + name.length;
  const total = localSize + centralSize + 22;
  if (localSize > MAX_UINT32 || total > MAX_UINT32) {
    throw new Error('The images are too large for a ZIP archive.');
  }

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (value: number) => {
    view.setUint16(pos, value, true);
    pos += 2;
  };
  const u32 = (value: number) => {
    view.setUint32(pos, value >>> 0, true);
    pos += 4;
  };
  const bytes = (data: Uint8Array) => {
    out.set(data, pos);
    pos += data.length;
  };

  const offsets: number[] = [];
  for (const [i, entry] of entries.entries()) {
    const name = names[i] ?? new Uint8Array();
    offsets.push(pos);
    u32(0x04034b50); // local file header
    u16(20); // version needed: 2.0
    u16(UTF8_FLAG);
    u16(0); // method: stored
    u16(0); // time
    u16(DOS_DATE);
    u32(crcs[i] ?? 0);
    u32(entry.data.length); // compressed size
    u32(entry.data.length); // uncompressed size
    u16(name.length);
    u16(0); // extra field length
    bytes(name);
    bytes(entry.data);
  }

  const centralStart = pos;
  for (const [i, entry] of entries.entries()) {
    const name = names[i] ?? new Uint8Array();
    u32(0x02014b50); // central directory header
    u16(20); // version made by
    u16(20); // version needed
    u16(UTF8_FLAG);
    u16(0);
    u16(0);
    u16(DOS_DATE);
    u32(crcs[i] ?? 0);
    u32(entry.data.length);
    u32(entry.data.length);
    u16(name.length);
    u16(0); // extra
    u16(0); // comment
    u16(0); // disk number
    u16(0); // internal attributes
    u32(0); // external attributes
    u32(offsets[i] ?? 0);
    bytes(name);
  }

  const centralLength = pos - centralStart;
  u32(0x06054b50); // end of central directory
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(centralLength);
  u32(centralStart);
  u16(0); // comment length
  return out;
}
