import { describe, expect, it } from 'vitest';
import { latin1Bytes, serializeOperation, serializeOperand, formatNumber } from './serialize';
import { ContentParseError, parseContent, type CsOperand } from './tokenizer';

const bytes = (s: string) => latin1Bytes(s);
const text = (operand: CsOperand | undefined) =>
  operand?.kind === 'string' ? String.fromCharCode(...operand.bytes) : null;

describe('parseContent', () => {
  it('groups operands with their operator and records byte ranges', () => {
    const source = 'BT /F1 12 Tf 72 700 Td (Hi) Tj ET';
    const ops = parseContent(bytes(source));
    expect(ops.map((o) => o.operator)).toEqual(['BT', 'Tf', 'Td', 'Tj', 'ET']);
    const tf = ops[1];
    expect(tf?.operands).toEqual([
      { kind: 'name', value: 'F1' },
      { kind: 'number', value: 12 },
    ]);
    expect(source.slice(tf?.start, tf?.end)).toBe('/F1 12 Tf');
    expect(source.slice(ops[3]?.start, ops[3]?.end)).toBe('(Hi) Tj');
  });

  it('decodes literal string escapes, nesting and octal codes', () => {
    const [op] = parseContent(bytes('(a\\(b\\)c (nested) \\n\\101\\7\\\\ end\\\nx) Tj'));
    expect(text(op?.operands[0])).toBe('a(b)c (nested) \nA\x07\\ endx');
  });

  it('reads an unescaped CR or CRLF inside a literal string as a single LF', () => {
    const [op] = parseContent(bytes('(a\rb\r\nc\nd\n\re\\rf) Tj'));
    expect(Array.from(op?.operands[0]?.kind === 'string' ? op.operands[0].bytes : [])).toEqual(
      Array.from(bytes('a\nb\nc\nd\n\ne\rf')),
    );
    // A backslash before CR, CRLF or LF is a line continuation (no byte at all).
    const [cont] = parseContent(bytes('(x\\\ry\\\r\nz) Tj'));
    expect(text(cont?.operands[0])).toBe('xyz');
  });

  it('decodes hex strings with whitespace and an odd digit count', () => {
    const [op] = parseContent(bytes('<48 65 6c6C 6> Tj'));
    expect(op?.operands[0]).toEqual({
      kind: 'string',
      bytes: Uint8Array.of(0x48, 0x65, 0x6c, 0x6c, 0x60),
      hex: true,
    });
  });

  it('parses names with #xx escapes, numbers, booleans, null, arrays and dictionaries', () => {
    const [op] = parseContent(
      bytes('/A#20B -.5 +3 4. true null [1 (x) /N] <</K [2] /D <</E 1>>>> op'),
    );
    expect(op?.operands).toEqual([
      { kind: 'name', value: 'A B' },
      { kind: 'number', value: -0.5 },
      { kind: 'number', value: 3 },
      { kind: 'number', value: 4 },
      { kind: 'bool', value: true },
      { kind: 'null' },
      {
        kind: 'array',
        items: [
          { kind: 'number', value: 1 },
          { kind: 'string', bytes: Uint8Array.of(0x78), hex: false },
          { kind: 'name', value: 'N' },
        ],
      },
      {
        kind: 'dict',
        entries: new Map<string, CsOperand>([
          ['K', { kind: 'array', items: [{ kind: 'number', value: 2 }] }],
          ['D', { kind: 'dict', entries: new Map([['E', { kind: 'number', value: 1 }]]) }],
        ]),
      },
    ]);
  });

  it('skips comments', () => {
    const ops = parseContent(bytes('% comment (not a string)\nq % trailing\nQ'));
    expect(ops.map((o) => o.operator)).toEqual(['q', 'Q']);
  });

  it('keeps inline image data as a raw byte range', () => {
    const data = '\x00EI\xffE\x49x';
    const source = `q BI /W 2 /H 2 /CS /G /BPC 8 ID ${data} EI Q`;
    const ops = parseContent(bytes(source));
    expect(ops.map((o) => o.operator)).toEqual(['q', 'BI', 'Q']);
    const image = ops[1]?.inlineImage;
    expect(image?.entries.get('W')).toEqual({ kind: 'number', value: 2 });
    expect(source.slice(image?.dataStart, image?.dataEnd)).toBe(data);
    expect(source.slice(ops[1]?.start, ops[1]?.end)).toBe(
      `BI /W 2 /H 2 /CS /G /BPC 8 ID ${data} EI`,
    );
  });

  it.each([
    ['(unterminated Tj', 'Unterminated string'],
    ['<4G> Tj', 'Invalid hex digit'],
    ['[1 2 Tj', 'Unexpected token in array'],
    ['] Tj', 'Unbalanced delimiter'],
    ['1 2', 'Operands without an operator'],
    ['BI /W 1 ID xx', 'Inline image without EI'],
  ])('rejects malformed input %j', (source, message) => {
    expect(() => parseContent(bytes(source))).toThrow(ContentParseError);
    expect(() => parseContent(bytes(source))).toThrow(message);
  });
});

describe('serialize', () => {
  it('formats numbers without exponents', () => {
    expect(formatNumber(1)).toBe('1');
    expect(formatNumber(-0.25)).toBe('-0.25');
    expect(formatNumber(1e-7)).toBe('0');
    expect(formatNumber(1 / 3)).toBe('0.333333');
    expect(() => formatNumber(Number.NaN)).toThrow();
  });

  it('escapes strings and names', () => {
    expect(serializeOperand({ kind: 'string', bytes: bytes('a(b)\\\n\xe9'), hex: false })).toBe(
      '(a\\(b\\)\\\\\\n\\351)',
    );
    expect(serializeOperand({ kind: 'string', bytes: Uint8Array.of(0, 255), hex: true })).toBe(
      '<00ff>',
    );
    expect(serializeOperand({ kind: 'name', value: 'A B/#' })).toBe('/A#20B#2f#23');
  });

  it('round-trips operations through the tokenizer', () => {
    const source =
      '/F1 12 Tf [(Hel) -20 <6c6f> 3.5] TJ /Span <</ActualText (x) /MCID 2>> BDC (a\\)b) Tj';
    const ops = parseContent(bytes(source));
    const rebuilt = ops.map(serializeOperation).join('\n');
    const reparsed = parseContent(bytes(rebuilt));
    expect(reparsed.map((o) => ({ operator: o.operator, operands: o.operands }))).toEqual(
      ops.map((o) => ({ operator: o.operator, operands: o.operands })),
    );
  });

  it('refuses to rebuild inline images', () => {
    const ops = parseContent(bytes('BI /W 1 ID x EI'));
    expect(() => serializeOperation(ops[0] ?? { operator: 'BI', operands: [] })).toThrow();
  });
});
