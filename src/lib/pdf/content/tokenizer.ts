/**
 * Byte-level tokenizer for PDF content streams (and the PostScript-like syntax of
 * CMaps). It groups operands with the operator that follows them and records the
 * byte range of every operation so unchanged operations can be copied verbatim.
 */

export type CsOperand =
  | { kind: 'number'; value: number }
  | { kind: 'string'; bytes: Uint8Array; hex: boolean }
  | { kind: 'name'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' }
  | { kind: 'array'; items: CsOperand[] }
  | { kind: 'dict'; entries: Map<string, CsOperand> };

export interface InlineImage {
  entries: Map<string, CsOperand>;
  dataStart: number;
  dataEnd: number;
}

export interface CsOperation {
  operator: string;
  operands: CsOperand[];
  /** Byte offset of the first operand (or of the operator when there are none). */
  start: number;
  /** Byte offset just past the operator (past EI for inline images). */
  end: number;
  inlineImage?: InlineImage;
}

export class ContentParseError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(`${message} at byte ${offset}`);
    this.name = 'ContentParseError';
    this.offset = offset;
  }
}

const enum Ch {
  Nul = 0x00,
  Tab = 0x09,
  Lf = 0x0a,
  Ff = 0x0c,
  Cr = 0x0d,
  Space = 0x20,
  Percent = 0x25,
  LParen = 0x28,
  RParen = 0x29,
  Slash = 0x2f,
  Less = 0x3c,
  Greater = 0x3e,
  LBracket = 0x5b,
  Backslash = 0x5c,
  RBracket = 0x5d,
  LBrace = 0x7b,
  RBrace = 0x7d,
  Hash = 0x23,
}

export function isWhitespace(c: number): boolean {
  return (
    c === Ch.Space || c === Ch.Lf || c === Ch.Cr || c === Ch.Tab || c === Ch.Ff || c === Ch.Nul
  );
}

function isDelimiter(c: number): boolean {
  return (
    c === Ch.LParen ||
    c === Ch.RParen ||
    c === Ch.Less ||
    c === Ch.Greater ||
    c === Ch.LBracket ||
    c === Ch.RBracket ||
    c === Ch.LBrace ||
    c === Ch.RBrace ||
    c === Ch.Slash ||
    c === Ch.Percent
  );
}

function hexValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

type Token =
  | { type: 'operand'; operand: CsOperand; start: number }
  | { type: 'arrayStart'; start: number }
  | { type: 'arrayEnd'; start: number }
  | { type: 'dictStart'; start: number }
  | { type: 'dictEnd'; start: number }
  | { type: 'keyword'; value: string; start: number; end: number }
  | { type: 'eof' };

const NUMBER_PATTERN = /^[+-]?(\d+\.?\d*|\.\d+)$/;

class Lexer {
  pos = 0;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  private byteAt(index: number): number {
    return this.bytes[index] ?? -1;
  }

  skipWhitespaceAndComments(): void {
    const { bytes } = this;
    while (this.pos < bytes.length) {
      const c = this.byteAt(this.pos);
      if (isWhitespace(c)) {
        this.pos++;
      } else if (c === Ch.Percent) {
        while (this.pos < bytes.length) {
          const d = this.byteAt(this.pos);
          if (d === Ch.Lf || d === Ch.Cr) break;
          this.pos++;
        }
      } else if (c === Ch.LBrace || c === Ch.RBrace) {
        // PostScript procedure braces (CMaps only): ignored.
        this.pos++;
      } else {
        return;
      }
    }
  }

  next(): Token {
    this.skipWhitespaceAndComments();
    const { bytes } = this;
    const start = this.pos;
    if (start >= bytes.length) return { type: 'eof' };
    const c = this.byteAt(start);
    switch (c) {
      case Ch.LParen:
        return { type: 'operand', operand: this.readLiteralString(), start };
      case Ch.Less:
        if (this.byteAt(start + 1) === Ch.Less) {
          this.pos += 2;
          return { type: 'dictStart', start };
        }
        return { type: 'operand', operand: this.readHexString(), start };
      case Ch.Greater:
        if (this.byteAt(start + 1) === Ch.Greater) {
          this.pos += 2;
          return { type: 'dictEnd', start };
        }
        throw new ContentParseError('Unexpected ">"', start);
      case Ch.LBracket:
        this.pos++;
        return { type: 'arrayStart', start };
      case Ch.RBracket:
        this.pos++;
        return { type: 'arrayEnd', start };
      case Ch.Slash:
        return { type: 'operand', operand: this.readName(), start };
      case Ch.RParen:
        throw new ContentParseError('Unexpected ")"', start);
      default:
        break;
    }
    const word = this.readRegular();
    if (NUMBER_PATTERN.test(word)) {
      return { type: 'operand', operand: { kind: 'number', value: Number(word) }, start };
    }
    if (word === 'true' || word === 'false') {
      return { type: 'operand', operand: { kind: 'bool', value: word === 'true' }, start };
    }
    if (word === 'null') return { type: 'operand', operand: { kind: 'null' }, start };
    return { type: 'keyword', value: word, start, end: this.pos };
  }

  private readRegular(): string {
    const { bytes } = this;
    const start = this.pos;
    while (this.pos < bytes.length) {
      const c = this.byteAt(this.pos);
      if (isWhitespace(c) || isDelimiter(c)) break;
      this.pos++;
    }
    if (this.pos === start) {
      throw new ContentParseError('Unexpected character', start);
    }
    let word = '';
    for (let i = start; i < this.pos; i++) word += String.fromCharCode(this.byteAt(i));
    return word;
  }

  private readName(): CsOperand {
    const { bytes } = this;
    this.pos++; // "/"
    const out: number[] = [];
    while (this.pos < bytes.length) {
      const c = this.byteAt(this.pos);
      if (isWhitespace(c) || isDelimiter(c)) break;
      if (c === Ch.Hash) {
        const hi = hexValue(this.byteAt(this.pos + 1));
        const lo = hexValue(this.byteAt(this.pos + 2));
        if (hi >= 0 && lo >= 0) {
          out.push(hi * 16 + lo);
          this.pos += 3;
          continue;
        }
      }
      out.push(c);
      this.pos++;
    }
    return { kind: 'name', value: String.fromCharCode(...out) };
  }

  private readHexString(): CsOperand {
    const { bytes } = this;
    const start = this.pos;
    this.pos++; // "<"
    const out: number[] = [];
    let pending = -1;
    while (true) {
      if (this.pos >= bytes.length) throw new ContentParseError('Unterminated hex string', start);
      const c = this.byteAt(this.pos++);
      if (c === Ch.Greater) break;
      if (isWhitespace(c)) continue;
      const v = hexValue(c);
      if (v < 0) throw new ContentParseError('Invalid hex digit', this.pos - 1);
      if (pending < 0) {
        pending = v;
      } else {
        out.push(pending * 16 + v);
        pending = -1;
      }
    }
    if (pending >= 0) out.push(pending * 16);
    return { kind: 'string', bytes: Uint8Array.from(out), hex: true };
  }

  private readLiteralString(): CsOperand {
    const { bytes } = this;
    const start = this.pos;
    this.pos++; // "("
    const out: number[] = [];
    let depth = 1;
    while (true) {
      if (this.pos >= bytes.length) throw new ContentParseError('Unterminated string', start);
      const c = this.byteAt(this.pos++);
      if (c === Ch.LParen) {
        depth++;
        out.push(c);
      } else if (c === Ch.RParen) {
        depth--;
        if (depth === 0) break;
        out.push(c);
      } else if (c === Ch.Backslash) {
        const e = this.byteAt(this.pos++);
        switch (e) {
          case 0x6e: // n
            out.push(Ch.Lf);
            break;
          case 0x72: // r
            out.push(Ch.Cr);
            break;
          case 0x74: // t
            out.push(Ch.Tab);
            break;
          case 0x62: // b
            out.push(0x08);
            break;
          case 0x66: // f
            out.push(Ch.Ff);
            break;
          case Ch.Cr:
            if (this.byteAt(this.pos) === Ch.Lf) this.pos++;
            break;
          case Ch.Lf:
            break;
          default:
            if (e >= 0x30 && e <= 0x37) {
              let value = e - 0x30;
              for (let i = 0; i < 2; i++) {
                const d = this.byteAt(this.pos);
                if (d < 0x30 || d > 0x37) break;
                value = value * 8 + (d - 0x30);
                this.pos++;
              }
              out.push(value & 0xff);
            } else if (e >= 0) {
              out.push(e); // \( \) \\ and unknown escapes keep the character
            }
        }
      } else if (c === Ch.Cr) {
        // An unescaped end-of-line (CR, CRLF or LF) reads as a single LF (ISO 32000 7.3.4.2).
        if (this.byteAt(this.pos) === Ch.Lf) this.pos++;
        out.push(Ch.Lf);
      } else {
        out.push(c);
      }
    }
    return { kind: 'string', bytes: Uint8Array.from(out), hex: false };
  }
}

function readComposite(lexer: Lexer, first: Token): CsOperand {
  if (first.type === 'operand') return first.operand;
  if (first.type === 'arrayStart') {
    const items: CsOperand[] = [];
    while (true) {
      const t = lexer.next();
      if (t.type === 'arrayEnd') return { kind: 'array', items };
      if (t.type === 'eof') throw new ContentParseError('Unterminated array', first.start);
      if (t.type === 'keyword' || t.type === 'dictEnd') {
        throw new ContentParseError('Unexpected token in array', t.start);
      }
      items.push(readComposite(lexer, t));
    }
  }
  if (first.type === 'dictStart') {
    const entries = new Map<string, CsOperand>();
    while (true) {
      const key = lexer.next();
      if (key.type === 'dictEnd') return { kind: 'dict', entries };
      if (key.type !== 'operand' || key.operand.kind !== 'name') {
        throw new ContentParseError('Expected a name key in dictionary', lexer.pos);
      }
      const valueToken = lexer.next();
      if (valueToken.type === 'eof' || valueToken.type === 'keyword') {
        throw new ContentParseError('Expected a dictionary value', lexer.pos);
      }
      entries.set(key.operand.value, readComposite(lexer, valueToken));
    }
  }
  throw new ContentParseError('Unexpected token', lexer.pos);
}

function readInlineImage(bytes: Uint8Array, lexer: Lexer, biStart: number): CsOperation {
  const entries = new Map<string, CsOperand>();
  while (true) {
    const key = lexer.next();
    if (key.type === 'keyword' && key.value === 'ID') break;
    if (key.type !== 'operand' || key.operand.kind !== 'name') {
      throw new ContentParseError('Malformed inline image dictionary', lexer.pos);
    }
    const valueToken = lexer.next();
    if (valueToken.type === 'eof' || valueToken.type === 'keyword') {
      throw new ContentParseError('Malformed inline image value', lexer.pos);
    }
    entries.set(key.operand.value, readComposite(lexer, valueToken));
  }
  // Exactly one whitespace byte separates ID from the data.
  const dataStart = lexer.pos + 1;
  for (let i = dataStart; i + 1 < bytes.length; i++) {
    const before = i === dataStart ? Ch.Space : (bytes[i - 1] ?? -1);
    const after = bytes[i + 2];
    if (
      bytes[i] === 0x45 && // E
      bytes[i + 1] === 0x49 && // I
      isWhitespace(before) &&
      (after === undefined || isWhitespace(after))
    ) {
      lexer.pos = i + 2;
      const dataEnd = Math.max(dataStart, i - 1);
      return {
        operator: 'BI',
        operands: [],
        start: biStart,
        end: i + 2,
        inlineImage: { entries, dataStart, dataEnd },
      };
    }
  }
  throw new ContentParseError('Inline image without EI', biStart);
}

/** Tokenizes a whole content stream into operations. Throws ContentParseError. */
export function parseContent(bytes: Uint8Array): CsOperation[] {
  const lexer = new Lexer(bytes);
  const operations: CsOperation[] = [];
  let operands: CsOperand[] = [];
  let operandStart = -1;
  while (true) {
    const token = lexer.next();
    if (token.type === 'eof') break;
    if (token.type === 'keyword') {
      const start = operandStart >= 0 ? operandStart : token.start;
      if (token.value === 'BI') {
        if (operands.length > 0) throw new ContentParseError('Operands before BI', token.start);
        operations.push(readInlineImage(bytes, lexer, token.start));
      } else {
        operations.push({ operator: token.value, operands, start, end: token.end });
      }
      operands = [];
      operandStart = -1;
      continue;
    }
    if (token.type === 'arrayEnd' || token.type === 'dictEnd') {
      throw new ContentParseError('Unbalanced delimiter', token.start);
    }
    if (operandStart < 0) operandStart = token.start;
    operands.push(readComposite(lexer, token));
  }
  if (operands.length > 0) {
    throw new ContentParseError('Operands without an operator at end of stream', operandStart);
  }
  return operations;
}
