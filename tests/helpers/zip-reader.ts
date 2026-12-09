/**
 * Reads stored (uncompressed) ZIP archives, as the image export writes them, through the
 * central directory, checking each entry's CRC-32 independently of src/lib/zip.ts.
 */
import { crc32 as zlibCrc32 } from 'node:zlib';

export interface ZipFile {
  name: string;
  data: Uint8Array;
}

export function readStoredZip(zip: Uint8Array): ZipFile[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  if (view.getUint32(eocd, true) !== 0x06054b50) throw new Error('no end of central directory');
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const files: ZipFile[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error('bad central directory entry');
    if (view.getUint16(pos + 10, true) !== 0) throw new Error('entry is compressed');
    const crc = view.getUint32(pos + 16, true);
    const size = view.getUint32(pos + 20, true);
    const nameLength = view.getUint16(pos + 28, true);
    const offset = view.getUint32(pos + 42, true);
    const name = decoder.decode(zip.subarray(pos + 46, pos + 46 + nameLength));
    const dataStart =
      offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const data = zip.slice(dataStart, dataStart + size);
    if (zlibCrc32(data) !== crc) throw new Error(`CRC mismatch for ${name}`);
    files.push({ name, data });
    pos += 46 + nameLength;
  }
  return files;
}
