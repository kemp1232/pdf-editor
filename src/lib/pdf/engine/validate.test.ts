import { describe, expect, it } from 'vitest';
import type { Quad } from '@/lib/geometry/matrix';
import type {
  DocumentInfo,
  EditOperation,
  Editability,
  Glyph,
  PageTextModel,
  TextRun,
  TextStyle,
} from './types';
import {
  glyphId,
  hasInvalidChars,
  validateStructure,
  verifyDocumentShape,
  verifyPage,
} from './validate';

function glyph(unicode: string, x: number, y: number): Glyph {
  const quad: Quad = [
    { x, y },
    { x: x + 5, y },
    { x: x + 5, y: y + 8 },
    { x, y: y + 8 },
  ];
  return {
    unicode,
    code: Uint8Array.of(unicode.charCodeAt(0)),
    quad,
    origin: { x, y },
    advance: 5,
    ref: { streamKey: 'c', opIndex: 0, operandIndex: 0, glyphIndex: 0 },
  };
}

function run(id: string, text: string, y: number, editable: Editability = true): TextRun {
  const glyphs = Array.from(text, (c, i) => glyph(c, 10 + i * 5, y));
  return {
    id,
    pageIndex: 0,
    text,
    glyphs,
    bbox: { x: 10, y, width: text.length * 5, height: 8 },
    baselineOrigin: { x: 10, y },
    angle: 0,
    font: { resourceName: 'F1', baseFont: 'Helvetica', kind: 'simple', embedded: false },
    fontSize: 10,
    fill: null,
    textMatrix: [1, 0, 0, 1, 0, 0],
    ctm: [1, 0, 0, 1, 0, 0],
    renderMode: 0,
    editable,
  };
}

function page(runs: TextRun[], editable: Editability = true): PageTextModel {
  return { pageIndex: 0, runs, words: [], lines: [], blocks: [], imageOnly: false, editable };
}

const pageInfo = {
  width: 200,
  height: 200,
  mediaBox: { x: 0, y: 0, width: 200, height: 200 },
  cropBox: { x: 0, y: 0, width: 200, height: 200 },
  rotate: 0 as const,
};

function info(overrides: Partial<DocumentInfo> = {}): DocumentInfo {
  return {
    pageCount: 1,
    pages: [pageInfo],
    encrypted: false,
    signed: false,
    editable: true,
    warnings: [],
    ...overrides,
  };
}

const style: TextStyle = {
  family: 'sans',
  bold: false,
  italic: false,
  size: 12,
  color: { r: 0, g: 0, b: 0 },
};

describe('validateStructure', () => {
  const model = page([
    run('p0:c:o1', 'hello', 100),
    run('p0:c:o2', 'locked', 80, { code: 'TYPE3_FONT', message: 'Type3' }),
  ]);
  const ctx = (docInfo = info()) => ({
    info: docInfo,
    page: (i: number) => (i === 0 ? model : undefined),
  });
  const codes = (ops: EditOperation[], docInfo?: DocumentInfo) =>
    validateStructure(ops, ctx(docInfo)).map((i) => [i.opId, i.severity, i.code]);

  it('accepts valid edits', () => {
    expect(
      codes([
        {
          kind: 'replace',
          id: 'a',
          pageIndex: 0,
          target: [{ runId: 'p0:c:o1', start: 0, end: 2 }],
          text: 'He',
        },
        { kind: 'add', id: 'b', pageIndex: 0, text: 'new', origin: { x: 10, y: 10 }, style },
      ]),
    ).toEqual([]);
  });

  it('rejects unsupported runs with their reason, bad targets and pages', () => {
    expect(
      codes([
        { kind: 'delete', id: 'a', pageIndex: 0, target: [{ runId: 'p0:c:o2', start: 0, end: 1 }] },
        { kind: 'delete', id: 'b', pageIndex: 0, target: [{ runId: 'p0:c:o1', start: 3, end: 9 }] },
        { kind: 'delete', id: 'c', pageIndex: 0, target: [] },
        { kind: 'delete', id: 'd', pageIndex: 2, target: [{ runId: 'p0:c:o1', start: 0, end: 1 }] },
        { kind: 'delete', id: 'd', pageIndex: 0, target: [{ runId: 'p0:c:o1', start: 0, end: 1 }] },
      ]),
    ).toEqual([
      ['a', 'error', 'TYPE3_FONT'],
      ['b', 'error', 'TARGET_NOT_FOUND'],
      ['c', 'error', 'TARGET_NOT_FOUND'],
      ['d', 'error', 'PAGE_OUT_OF_RANGE'],
      ['d', 'error', 'DUPLICATE_OP_ID'],
    ]);
  });

  it('rejects overlapping targets within and across operations', () => {
    expect(
      codes([
        { kind: 'delete', id: 'a', pageIndex: 0, target: [{ runId: 'p0:c:o1', start: 0, end: 3 }] },
        {
          kind: 'replace',
          id: 'b',
          pageIndex: 0,
          target: [{ runId: 'p0:c:o1', start: 2, end: 4 }],
          text: 'x',
        },
        {
          kind: 'delete',
          id: 'c',
          pageIndex: 0,
          target: [
            { runId: 'p0:c:o1', start: 4, end: 5 },
            { runId: 'p0:c:o1', start: 4, end: 5 },
          ],
        },
      ]),
    ).toEqual([
      ['b', 'error', 'OVERLAPPING_TARGETS'],
      ['c', 'error', 'OVERLAPPING_TARGETS'],
    ]);
  });

  it('checks text, style, box and position', () => {
    expect(
      codes([
        { kind: 'add', id: 'a', pageIndex: 0, text: 'bad\u0007', origin: { x: 1, y: 1 }, style },
        { kind: 'add', id: 'b', pageIndex: 0, text: ' ', origin: { x: 1, y: 1 }, style },
        {
          kind: 'add',
          id: 'c',
          pageIndex: 0,
          text: 'x',
          origin: { x: 1, y: 1 },
          style: { ...style, size: 0 },
        },
        {
          kind: 'add',
          id: 'd',
          pageIndex: 0,
          text: 'x',
          origin: { x: 1, y: 1 },
          style: { ...style, color: { r: 2, g: 0, b: 0 } },
        },
        {
          kind: 'add',
          id: 'e',
          pageIndex: 0,
          text: 'x',
          origin: { x: 1, y: 1 },
          style,
          box: { width: -5, wrap: true },
        },
        { kind: 'add', id: 'f', pageIndex: 0, text: 'x', origin: { x: NaN, y: 1 }, style },
        { kind: 'add', id: 'g', pageIndex: 0, text: 'x', origin: { x: 500, y: 1 }, style },
      ]),
    ).toEqual([
      ['a', 'error', 'INVALID_TEXT'],
      ['b', 'error', 'EMPTY_TEXT'],
      ['c', 'error', 'INVALID_STYLE'],
      ['d', 'error', 'INVALID_STYLE'],
      ['e', 'error', 'INVALID_STYLE'],
      ['f', 'error', 'INVALID_POSITION'],
      ['g', 'warning', 'OUTSIDE_PAGE'],
    ]);
    expect(hasInvalidChars('line\nbreak\r\n')).toBe(false);
    expect(hasInvalidChars('tab\there')).toBe(true);
    expect(hasInvalidChars('\ufffd')).toBe(true);
  });

  it('blocks every operation on a non-editable document and warns on signed ones', () => {
    const op: EditOperation = {
      kind: 'add',
      id: 'a',
      pageIndex: 0,
      text: 'x',
      origin: { x: 1, y: 1 },
      style,
    };
    expect(codes([op], info({ editable: { code: 'ENCRYPTED', message: 'locked' } }))).toEqual([
      ['a', 'error', 'ENCRYPTED'],
    ]);
    expect(codes([op], info({ signed: true }))).toEqual([['document', 'warning', 'SIGNED']]);
  });
});

describe('verifyPage', () => {
  const before = page([run('r1', 'abc', 100), run('r2', 'xyz', 50)]);

  it('accepts output where only the removed glyphs changed and the new text appeared', () => {
    const after = page([run('n1', 'ab', 100), run('n2', 'xyz', 50), run('n3', 'NEW', 20)]);
    expect(
      verifyPage(before, after, { removed: new Set([glyphId('r1', 2)]), inserted: ['NEW'] }),
    ).toEqual([]);
  });

  it('detects old text that survived and neighbours that moved', () => {
    const survived = page([run('n1', 'abc', 100), run('n2', 'xyz', 50), run('n3', 'NEW', 20)]);
    expect(
      verifyPage(before, survived, { removed: new Set([glyphId('r1', 2)]), inserted: ['NEW'] }),
    ).toHaveLength(1);
    const moved = page([
      { ...run('n1', 'abc', 100), glyphs: run('n1', 'abc', 100.5).glyphs },
      run('n2', 'xyz', 50),
    ]);
    expect(verifyPage(before, moved, { removed: new Set(), inserted: [] })[0]).toMatch(/moved/);
  });

  it('detects missing inserted text and unreadable pages', () => {
    const after = page([run('n1', 'ab', 100), run('n2', 'xyz', 50)]);
    expect(
      verifyPage(before, after, { removed: new Set([glyphId('r1', 2)]), inserted: ['NEW'] }),
    ).toHaveLength(1);
    expect(
      verifyPage(before, page([], { code: 'PARSE_ERROR', message: 'bad' }), {
        removed: new Set(),
        inserted: [],
      }),
    ).toHaveLength(1);
  });
});

describe('verifyDocumentShape', () => {
  it('requires identical page count, sizes and rotation', () => {
    expect(verifyDocumentShape(info(), info())).toEqual([]);
    expect(
      verifyDocumentShape(info(), info({ pageCount: 2, pages: [pageInfo, pageInfo] })),
    ).toHaveLength(1);
    expect(
      verifyDocumentShape(info(), info({ pages: [{ ...pageInfo, rotate: 90 }] })),
    ).toHaveLength(1);
    expect(
      verifyDocumentShape(info(), info({ pages: [{ ...pageInfo, width: 201 }] })),
    ).toHaveLength(1);
  });
});
