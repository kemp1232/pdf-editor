/**
 * Parser for ToUnicode CMaps (codespacerange, bfchar, bfrange).
 */
import { parseContent, type CsOperand } from '@/lib/pdf/content/tokenizer';

export interface CodespaceRange {
  byteLength: number;
  low: number;
  high: number;
}

export interface ToUnicodeMap {
  codespaces: CodespaceRange[];
  /** Key: `${byteLength}:${code}`. */
  map: Map<string, string>;
}

export function codeKey(byteLength: number, code: number): string {
  return `${byteLength}:${code}`;
}

function bytesToNumber(bytes: Uint8Array): number {
  let value = 0;
  for (const b of bytes) value = value * 256 + b;
  return value;
}

/** Decodes UTF-16BE bytes (as used by bfchar/bfrange destinations). */
export function decodeUtf16be(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
  }
  if (bytes.length % 2 === 1) out += String.fromCharCode(bytes[bytes.length - 1] ?? 0);
  return out;
}

function stringOperand(operand: CsOperand | undefined): Uint8Array | null {
  return operand?.kind === 'string' ? operand.bytes : null;
}

/** Adds `offset` to the last UTF-16 code unit of a bfrange destination. */
function offsetDestination(dst: Uint8Array, offset: number): string {
  const copy = Uint8Array.from(dst);
  if (copy.length >= 2) {
    const last = ((copy[copy.length - 2] ?? 0) << 8) | (copy[copy.length - 1] ?? 0);
    const next = last + offset;
    copy[copy.length - 2] = (next >> 8) & 0xff;
    copy[copy.length - 1] = next & 0xff;
  } else if (copy.length === 1) {
    copy[0] = ((copy[0] ?? 0) + offset) & 0xff;
  }
  return decodeUtf16be(copy);
}

const MAX_RANGE = 0x10000;

export function parseToUnicode(bytes: Uint8Array): ToUnicodeMap {
  const operations = parseContent(bytes);
  const codespaces: CodespaceRange[] = [];
  const map = new Map<string, string>();
  for (const op of operations) {
    const operands = op.operands;
    if (op.operator === 'endcodespacerange') {
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const low = stringOperand(operands[i]);
        const high = stringOperand(operands[i + 1]);
        if (!low || !high) continue;
        codespaces.push({
          byteLength: low.length,
          low: bytesToNumber(low),
          high: bytesToNumber(high),
        });
      }
    } else if (op.operator === 'endbfchar') {
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const src = stringOperand(operands[i]);
        const dst = stringOperand(operands[i + 1]);
        if (!src || !dst) continue;
        map.set(codeKey(src.length, bytesToNumber(src)), decodeUtf16be(dst));
      }
    } else if (op.operator === 'endbfrange') {
      for (let i = 0; i + 2 < operands.length; i += 3) {
        const low = stringOperand(operands[i]);
        const high = stringOperand(operands[i + 1]);
        const dst = operands[i + 2];
        if (!low || !high || !dst) continue;
        const lo = bytesToNumber(low);
        const hi = bytesToNumber(high);
        if (hi < lo || hi - lo > MAX_RANGE) continue;
        for (let code = lo; code <= hi; code++) {
          const offset = code - lo;
          let text: string | null = null;
          if (dst.kind === 'string') text = offsetDestination(dst.bytes, offset);
          else if (dst.kind === 'array') text = stringOperandText(dst.items[offset]);
          if (text !== null) map.set(codeKey(low.length, code), text);
        }
      }
    }
  }
  return { codespaces, map };
}

function stringOperandText(operand: CsOperand | undefined): string | null {
  const bytes = stringOperand(operand);
  return bytes ? decodeUtf16be(bytes) : null;
}
