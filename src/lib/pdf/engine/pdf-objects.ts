/**
 * Small, non-throwing helpers around pdf-lib's object model.
 */
import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  type PDFContext,
  type PDFObject,
} from 'pdf-lib';
import type { Matrix } from '@/lib/geometry/matrix';

export function resolve(context: PDFContext, value: PDFObject | undefined): PDFObject | undefined {
  let current = value;
  for (let depth = 0; current instanceof PDFRef && depth < 32; depth++) {
    current = context.lookup(current);
  }
  return current instanceof PDFRef ? undefined : current;
}

export function get(context: PDFContext, dict: PDFDict, key: string): PDFObject | undefined {
  return resolve(context, dict.get(PDFName.of(key)));
}

/** Returns the dictionary of a dict or stream value. */
export function getDict(context: PDFContext, dict: PDFDict, key: string): PDFDict | undefined {
  const value = get(context, dict, key);
  if (value instanceof PDFDict) return value;
  if (value instanceof PDFStream) return value.dict;
  return undefined;
}

export function getArray(context: PDFContext, dict: PDFDict, key: string): PDFArray | undefined {
  const value = get(context, dict, key);
  return value instanceof PDFArray ? value : undefined;
}

export function getStream(context: PDFContext, dict: PDFDict, key: string): PDFStream | undefined {
  const value = get(context, dict, key);
  return value instanceof PDFStream ? value : undefined;
}

export function getNumber(context: PDFContext, dict: PDFDict, key: string): number | undefined {
  const value = get(context, dict, key);
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

/** Name value without the leading slash. */
export function getName(context: PDFContext, dict: PDFDict, key: string): string | undefined {
  const value = get(context, dict, key);
  return value instanceof PDFName ? value.decodeText() : undefined;
}

export function nameText(value: PDFObject | undefined): string | undefined {
  return value instanceof PDFName ? value.decodeText() : undefined;
}

export function stringBytes(value: PDFObject | undefined): Uint8Array | undefined {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.asBytes();
  return undefined;
}

export function numberArray(
  context: PDFContext,
  value: PDFObject | undefined,
): number[] | undefined {
  const resolved = resolve(context, value);
  if (!(resolved instanceof PDFArray)) return undefined;
  const out: number[] = [];
  for (const item of resolved.asArray()) {
    const n = resolve(context, item);
    if (!(n instanceof PDFNumber)) return undefined;
    out.push(n.asNumber());
  }
  return out;
}

export function toMatrix(values: number[] | undefined): Matrix | undefined {
  if (!values || values.length !== 6) return undefined;
  const [a, b, c, d, e, f] = values as [number, number, number, number, number, number];
  return [a, b, c, d, e, f];
}

export class StreamDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StreamDecodeError';
  }
}

interface UnencodedStream {
  getUnencodedContents(): Uint8Array;
}

function hasUnencodedContents(stream: PDFStream): stream is PDFStream & UnencodedStream {
  return typeof (stream as Partial<UnencodedStream>).getUnencodedContents === 'function';
}

/** Returns the decoded bytes of a stream (Flate, LZW, ASCII85, ASCIIHex, RunLength). */
export function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(stream).decode();
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown error';
      throw new StreamDecodeError(`Cannot decode stream: ${reason}`);
    }
  }
  if (hasUnencodedContents(stream)) return stream.getUnencodedContents();
  return stream.getContents();
}

export function refKey(ref: PDFRef): string {
  return `${ref.objectNumber}.${ref.generationNumber}`;
}
