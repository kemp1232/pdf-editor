import { describe, expect, it } from 'vitest';
import { crc32, createZip } from './zip';

interface ReadEntry {
  name: string;
  data: Uint8Array;
  crc: number;
}

/** A small reader for stored archives: walks the central directory like an unzip tool. */
function readZip(zip: Uint8Array): ReadEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  let pos = view.getUint32(eocd + 16, true);
  expect(pos + centralSize).toBe(eocd);
  const decoder = new TextDecoder();
  const entries: ReadEntry[] = [];
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    expect(view.getUint16(pos + 10, true)).toBe(0); // stored
    const crc = view.getUint32(pos + 16, true);
    const size = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const offset = view.getUint32(pos + 42, true);
    const name = decoder.decode(zip.subarray(pos + 46, pos + 46 + nameLength));
    // The local header repeats the name and sizes.
    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    expect(view.getUint32(offset + 14, true)).toBe(crc);
    const localName = view.getUint16(offset + 26, true);
    const dataStart = offset + 30 + localName + view.getUint16(offset + 28, true);
    entries.push({ name, data: zip.slice(dataStart, dataStart + size), crc });
    pos += 46 + nameLength;
  }
  return entries;
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('createZip', () => {
  it('stores every file with its name, bytes and CRC', () => {
    const files = [
      { name: 'report-page-1.png', data: Uint8Array.from([137, 80, 78, 71, 1, 2, 3]) },
      { name: 'rapport-é-2.png', data: Uint8Array.from([9, 8, 7]) },
      { name: 'empty.bin', data: new Uint8Array() },
    ];
    const entries = readZip(createZip(files));
    expect(entries.map((e) => e.name)).toEqual(files.map((f) => f.name));
    entries.forEach((entry, i) => {
      expect(Array.from(entry.data)).toEqual(Array.from(files[i]?.data ?? []));
      expect(entry.crc).toBe(crc32(files[i]?.data ?? new Uint8Array()));
    });
  });

  it('marks names as UTF-8 and is deterministic', () => {
    const files = [{ name: 'ü.png', data: Uint8Array.from([1]) }];
    const a = createZip(files);
    expect(Array.from(a)).toEqual(Array.from(createZip(files)));
    expect(new DataView(a.buffer).getUint16(6, true) & 0x0800).toBe(0x0800);
  });

  it('writes a valid empty archive', () => {
    expect(readZip(createZip([]))).toEqual([]);
  });
});
