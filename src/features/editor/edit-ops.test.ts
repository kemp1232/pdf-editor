import { describe, expect, it } from 'vitest';
import type { Glyph, PageTextModel, TextRun, TextUnit } from '@/lib/pdf/engine/types';
import {
  buildAddOp,
  buildDeleteOp,
  buildReplaceOp,
  claimedSpans,
  deletedVersion,
  effectiveStyle,
  hexToRgb,
  removeOp,
  rgbToHex,
  spansOverlap,
  textBaseOf,
  upsertOp,
  withStyle,
} from './edit-ops';

function run(id: string, y: number, text: string, baseFont = 'Helvetica-Bold'): TextRun {
  const glyphs: Glyph[] = [...text].map((ch, i) => ({
    unicode: ch,
    code: new Uint8Array([ch.charCodeAt(0)]),
    quad: [
      { x: 72 + i * 6, y: y - 2 },
      { x: 78 + i * 6, y: y - 2 },
      { x: 78 + i * 6, y: y + 10 },
      { x: 72 + i * 6, y: y + 10 },
    ],
    origin: { x: 72 + i * 6, y },
    advance: 6,
    ref: { streamKey: 'c', opIndex: 0, operandIndex: 0, glyphIndex: i },
  }));
  return {
    id,
    pageIndex: 0,
    text,
    glyphs,
    bbox: { x: 72, y: y - 2, width: text.length * 6, height: 12 },
    baselineOrigin: { x: 72, y },
    angle: 0,
    font: { resourceName: 'F1', baseFont: `ABCDEF+${baseFont}`, kind: 'simple', embedded: true },
    fontSize: 12,
    fill: { r: 0, g: 0, b: 1 },
    textMatrix: [1, 0, 0, 1, 72, y],
    ctm: [1, 0, 0, 1, 0, 0],
    renderMode: 0,
    editable: true,
  };
}

/** Two lines with the same text (duplicates) on one page. */
const first = run('p0:c:o3', 700, 'Same text');
const second = run('p0:c:o7', 680, 'Same text');
const line = (r: TextRun): TextUnit => ({
  id: `${r.id}:l0`,
  kind: 'line',
  pageIndex: 0,
  text: r.text,
  bbox: r.bbox,
  spans: [{ runId: r.id, start: 0, end: r.glyphs.length }],
  editable: true,
});
const MODEL: PageTextModel = {
  pageIndex: 0,
  runs: [first, second],
  words: [],
  lines: [line(first), line(second)],
  blocks: [],
  imageOnly: false,
  editable: true,
};

describe('op builders', () => {
  it('replace ops target the unit spans, so duplicate text gives distinct targets', () => {
    const [a, b] = MODEL.lines;
    if (!a || !b) throw new Error('lines missing');
    const opA = buildReplaceOp('op-1', 0, a.spans, 'One');
    const opB = buildReplaceOp('op-2', 0, b.spans, 'Two');
    expect(opA).toEqual({
      kind: 'replace',
      id: 'op-1',
      pageIndex: 0,
      target: [{ runId: 'p0:c:o3', start: 0, end: 9 }],
      text: 'One',
    });
    expect(opB.target).toEqual([{ runId: 'p0:c:o7', start: 0, end: 9 }]);
    expect(spansOverlap(opA.target, opB.target)).toBe(false);
    // Targets are copies: the op does not share span objects with the model.
    expect(opA.target[0]).not.toBe(a.spans[0]);
    expect(opA.target).not.toBe(a.spans);
  });

  it('replace ops keep only the given overrides and normalise line breaks', () => {
    const op = buildReplaceOp('op-1', 0, [{ runId: 'r', start: 0, end: 2 }], 'a\r\nb\rc', {
      style: { bold: true },
      origin: { x: 1, y: 2 },
      box: { width: 100, wrap: true },
    });
    expect(op).toMatchObject({ text: 'a\nb\nc', style: { bold: true }, origin: { x: 1, y: 2 } });
    expect(buildReplaceOp('op-2', 0, [], 'x', { style: {} }).style).toBeUndefined();
  });

  it('delete and add ops', () => {
    expect(buildDeleteOp('op-3', 1, [{ runId: 'r', start: 1, end: 4 }])).toEqual({
      kind: 'delete',
      id: 'op-3',
      pageIndex: 1,
      target: [{ runId: 'r', start: 1, end: 4 }],
    });
    const style = {
      family: 'serif' as const,
      bold: true,
      italic: false,
      size: 14,
      color: { r: 1, g: 0, b: 0 },
    };
    const add = buildAddOp('op-4', 0, 'Hi', style, { x: 10, y: 20 });
    expect(add).toEqual({
      kind: 'add',
      id: 'op-4',
      pageIndex: 0,
      text: 'Hi',
      style,
      origin: { x: 10, y: 20 },
    });
    expect(add.style).not.toBe(style);
  });

  it('style patches, deletion and list updates keep op ids stable', () => {
    const replace = buildReplaceOp('op-1', 0, [{ runId: 'r', start: 0, end: 2 }], 'ab');
    const styled = withStyle(replace, { size: 20 });
    expect(styled).toMatchObject({ id: 'op-1', style: { size: 20 } });
    expect(deletedVersion(styled)).toEqual({
      kind: 'delete',
      id: 'op-1',
      pageIndex: 0,
      target: [{ runId: 'r', start: 0, end: 2 }],
    });
    const add = buildAddOp('op-2', 0, 'x', effectiveStyle(styled, null), { x: 0, y: 0 });
    expect(deletedVersion(add)).toBeNull();
    const ops = upsertOp(upsertOp([], replace), add);
    expect(upsertOp(ops, styled)).toEqual([styled, add]);
    expect(removeOp(ops, 'op-1')).toEqual([add]);
  });

  it('claimed spans of a page come from replace and delete ops only', () => {
    const ops = [
      buildReplaceOp('op-1', 0, [{ runId: 'a', start: 0, end: 2 }], 'x'),
      buildDeleteOp('op-2', 0, [{ runId: 'b', start: 3, end: 5 }]),
      buildDeleteOp('op-3', 1, [{ runId: 'c', start: 0, end: 1 }]),
      buildAddOp('op-4', 0, 'y', effectiveStyle(buildReplaceOp('t', 0, [], ''), null), {
        x: 0,
        y: 0,
      }),
    ];
    const claimed = claimedSpans(ops, 0);
    expect(claimed.map((s) => s.runId)).toEqual(['a', 'b']);
    expect(spansOverlap([{ runId: 'b', start: 4, end: 9 }], claimed)).toBe(true);
    expect(spansOverlap([{ runId: 'b', start: 5, end: 9 }], claimed)).toBe(false);
  });
});

describe('text base and style', () => {
  it('reads origin, angle and the original look from the first glyph of the target', () => {
    const base = textBaseOf(MODEL, [{ runId: 'p0:c:o7', start: 2, end: 5 }]);
    expect(base).toEqual({
      origin: { x: 84, y: 680 },
      angle: 0,
      fontName: 'Helvetica-Bold',
      style: {
        family: 'original',
        bold: true,
        italic: false,
        size: 12,
        color: { r: 0, g: 0, b: 1 },
      },
    });
    expect(textBaseOf(MODEL, [{ runId: 'missing', start: 0, end: 1 }])).toBeNull();
  });

  it('effective style of a replace op layers its overrides on the base', () => {
    const base = textBaseOf(MODEL, MODEL.lines[0]?.spans ?? [])?.style ?? null;
    if (!base) throw new Error('no base');
    const op = buildReplaceOp('op-1', 0, [], 'x', { style: { italic: true, size: 9 } });
    expect(effectiveStyle(op, base)).toEqual({ ...base, italic: true, size: 9 });
  });

  it('converts colours to and from hex', () => {
    expect(rgbToHex({ r: 1, g: 0, b: 0.5 })).toBe('#ff0080');
    expect(hexToRgb('#ff0000')).toEqual({ r: 1, g: 0, b: 0 });
    expect(hexToRgb('red')).toBeNull();
  });
});
