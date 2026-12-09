import { describe, expect, it } from 'vitest';
import type { Point, Quad, Rect } from '@/lib/geometry/matrix';
import {
  PDF_TO_CSS_UNITS,
  pageViewport,
  pdfToViewportPoint,
  viewportToPdfPoint,
} from '@/lib/geometry/viewport';
import type {
  Glyph,
  PageInfo,
  PageTextModel,
  TextRun,
  TextUnit,
  Unsupported,
} from '@/lib/pdf/engine/types';
import {
  blockedReason,
  buildOverlayUnits,
  displayFontName,
  hitTest,
  orientedQuad,
  pointInQuad,
  selectionLabel,
  unitCssBox,
} from './text-units';

const GLYPH_WIDTH = 6;

/** The value, or a test failure when it is missing. */
function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('expected a value');
  return value;
}

/** A run of `text` at (x, y) along `angle` degrees, glyphs GLYPH_WIDTH wide and `size` tall. */
function makeRun(id: string, x: number, y: number, text: string, size = 12, angle = 0): TextRun {
  const t = (angle * Math.PI) / 180;
  const u = { x: Math.cos(t), y: Math.sin(t) };
  const v = { x: -Math.sin(t), y: Math.cos(t) };
  const at = (a: number, b: number): Point => ({
    x: x + a * u.x + b * v.x,
    y: y + a * u.y + b * v.y,
  });
  const glyphs: Glyph[] = [...text].map((ch, i) => {
    const a0 = i * GLYPH_WIDTH;
    const a1 = a0 + GLYPH_WIDTH;
    const quad: Quad = [at(a0, -2), at(a1, -2), at(a1, size - 2), at(a0, size - 2)];
    return {
      unicode: ch,
      code: new Uint8Array([ch.charCodeAt(0)]),
      quad,
      origin: at(a0, 0),
      advance: GLYPH_WIDTH,
      ref: { streamKey: 'c', opIndex: 0, operandIndex: 0, glyphIndex: i },
    };
  });
  const points = glyphs.flatMap((g) => g.quad);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const bbox: Rect = {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
  return {
    id,
    pageIndex: 0,
    text,
    glyphs,
    bbox,
    baselineOrigin: { x, y },
    angle,
    font: { resourceName: 'F1', baseFont: 'ABCDEF+Helvetica', kind: 'simple', embedded: true },
    fontSize: size,
    fill: null,
    textMatrix: [1, 0, 0, 1, x, y],
    ctm: [1, 0, 0, 1, 0, 0],
    renderMode: 0,
    editable: true,
  };
}

function unitOf(
  kind: TextUnit['kind'],
  run: TextRun,
  start = 0,
  end = run.glyphs.length,
  editable: TextUnit['editable'] = true,
): TextUnit {
  const points = run.glyphs.slice(start, end).flatMap((g) => g.quad);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    id: `${run.id}:${kind[0]}${start}`,
    kind,
    pageIndex: 0,
    text: run.text.slice(start, end),
    bbox: {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    },
    spans: [{ runId: run.id, start, end }],
    editable,
  };
}

const TYPE3: Unsupported = { code: 'TYPE3_FONT', message: 'Type3 fonts cannot be edited.' };

/**
 * A page like rotated.pdf page 1: an upright line "Hello world" at (72, 700) and a 45°
 * "Diagonal" run at (200, 300).
 */
function model(): PageTextModel {
  const line = makeRun('p0:c:o3', 72, 700, 'Hello world');
  const diag = makeRun('p0:c:o9', 200, 300, 'Diagonal', 12, 45);
  return {
    pageIndex: 0,
    runs: [line, diag],
    words: [unitOf('word', line, 0, 5), unitOf('word', line, 6, 11), unitOf('word', diag)],
    lines: [unitOf('line', line), unitOf('line', diag, 0, 8, TYPE3)],
    blocks: [unitOf('block', line), unitOf('block', diag)],
    imageOnly: false,
    editable: true,
  };
}

/** /Rotate 90 page with a CropBox offset (rotated.pdf page 1). */
const ROTATED_90: PageInfo = {
  width: 712,
  height: 512,
  mediaBox: { x: 0, y: 0, width: 612, height: 792 },
  cropBox: { x: 50, y: 40, width: 512, height: 712 },
  rotate: 90,
};

function withRotation(rotate: PageInfo['rotate']): PageInfo {
  return { ...ROTATED_90, rotate };
}

const center = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

describe('buildOverlayUnits', () => {
  it('picks the units of the granularity in paint order', () => {
    const m = model();
    expect(buildOverlayUnits(m, 'word').map((u) => u.text)).toEqual(['Hello', 'world', 'Diagonal']);
    expect(buildOverlayUnits(m, 'line').map((u) => u.order)).toEqual([0, 1]);
    expect(buildOverlayUnits(m, 'block').every((u) => u.kind === 'block')).toBe(true);
  });

  it('uses the engine bbox as the quad of upright text', () => {
    const [line] = buildOverlayUnits(model(), 'line');
    expect(line?.angle).toBe(0);
    expect(line?.quad).toEqual([
      { x: 72, y: 698 },
      { x: 72 + 66, y: 698 },
      { x: 72 + 66, y: 710 },
      { x: 72, y: 710 },
    ]);
    expect(line?.area).toBeCloseTo(66 * 12, 9);
  });

  it('builds a rotated quad for 45° text that is tighter than its axis-aligned bbox', () => {
    const diag = must(buildOverlayUnits(model(), 'line')[1]);
    expect(diag.angle).toBe(45);
    const [bl, br, , tl] = diag.quad;
    expect(Math.hypot(br.x - bl.x, br.y - bl.y)).toBeCloseTo(48, 9);
    expect(Math.hypot(tl.x - bl.x, tl.y - bl.y)).toBeCloseTo(12, 9);
    // The baseline edge follows the text direction.
    expect(Math.atan2(br.y - bl.y, br.x - bl.x)).toBeCloseTo(Math.PI / 4, 9);
    expect(diag.area).toBeLessThan(diag.bbox.width * diag.bbox.height);
  });

  it('describes the font and keeps unit editability', () => {
    const [line, diag] = buildOverlayUnits(model(), 'line');
    expect(line?.fontLabel).toBe('Helvetica 12pt');
    expect(selectionLabel(must(line))).toBe('Line selected · Helvetica 12pt');
    expect(diag?.editable).toEqual(TYPE3);
    expect(displayFontName('Times-Roman')).toBe('Times-Roman');
  });

  it('labels units spanning several fonts as mixed', () => {
    const m = model();
    const big = makeRun('p0:c:o20', 72, 600, 'Big', 18);
    m.runs.push(big);
    const mixed: TextUnit = {
      ...unitOf('block', must(m.runs[0])),
      spans: [
        { runId: 'p0:c:o3', start: 0, end: 11 },
        { runId: big.id, start: 0, end: 3 },
      ],
    };
    m.blocks = [mixed];
    const [unit] = buildOverlayUnits(m, 'block');
    expect(unit?.fontLabel).toBe('Mixed fonts');
    expect(selectionLabel(must(unit))).toBe('Block selected · Mixed fonts');
  });
});

describe('pointInQuad / orientedQuad', () => {
  const square: Quad = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];

  it('accepts inside and edge points in either winding and rejects outside points', () => {
    expect(pointInQuad({ x: 5, y: 5 }, square)).toBe(true);
    expect(pointInQuad({ x: 10, y: 5 }, square)).toBe(true);
    expect(pointInQuad({ x: 5, y: 5 }, [...square].reverse() as Quad)).toBe(true);
    expect(pointInQuad({ x: 10.01, y: 5 }, square)).toBe(false);
    expect(pointInQuad({ x: -1, y: -1 }, square)).toBe(false);
  });

  it('builds an oriented rectangle around points', () => {
    const q = orientedQuad(
      [
        { x: 0, y: 0 },
        { x: 3, y: 3 },
        { x: 2, y: 4 },
      ],
      45,
    );
    expect(pointInQuad({ x: 1.5, y: 1.5 }, q)).toBe(true);
    // Outside the diagonal strip although inside the axis-aligned bounds.
    expect(pointInQuad({ x: 3, y: 0.2 }, q)).toBe(false);
  });
});

describe('hitTest', () => {
  it('returns the unit under the point, or null', () => {
    const units = buildOverlayUnits(model(), 'word');
    expect(hitTest(units, { x: 80, y: 703 })?.text).toBe('Hello');
    expect(hitTest(units, { x: 72 + 6 * 7, y: 703 })?.text).toBe('world');
    // Between the two words (the space glyph is not part of either word).
    expect(hitTest(units, { x: 72 + 6 * 5.5, y: 703 })).toBeNull();
    expect(hitTest(units, { x: 10, y: 10 })).toBeNull();
  });

  it('prefers the smallest unit, then the topmost one', () => {
    const quad = (x: number, w: number): Quad => [
      { x, y: 0 },
      { x: x + w, y: 0 },
      { x: x + w, y: 10 },
      { x, y: 10 },
    ];
    const big = { id: 'big', quad: quad(0, 100), area: 1000, order: 2 };
    const small = { id: 'small', quad: quad(10, 10), area: 100, order: 0 };
    const sameA = { id: 'a', quad: quad(10, 10), area: 100, order: 1 };
    expect(hitTest([big, small], { x: 15, y: 5 })?.id).toBe('small');
    expect(hitTest([small, sameA, big], { x: 15, y: 5 })?.id).toBe('a');
    expect(hitTest([big, small], { x: 50, y: 5 })?.id).toBe('big');
  });

  it('only hits the rotated quad of diagonal text, not its axis-aligned bbox corner', () => {
    const units = buildOverlayUnits(model(), 'line');
    const diag = must(units[1]);
    const corner = { x: diag.bbox.x + diag.bbox.width - 1, y: diag.bbox.y + 1 };
    expect(hitTest(units, corner)).toBeNull();
    expect(hitTest(units, center(diag.bbox))?.id).toBe(diag.id);
  });

  it.each([0, 90, 180, 270] as const)(
    'hits the same unit through the viewport at /Rotate %i with a CropBox offset',
    (rotate) => {
      const units = buildOverlayUnits(model(), 'word');
      for (const zoom of [0.5, 1, 2]) {
        const vp = pageViewport(withRotation(rotate), zoom);
        for (const unit of units) {
          const target = center(rectOfQuad(unit.quad));
          const screen = pdfToViewportPoint(vp, target);
          const back = viewportToPdfPoint(vp, screen);
          expect(hitTest(units, back)?.id).toBe(unit.id);
        }
      }
    },
  );
});

function rectOfQuad(q: Quad): Rect {
  // Centre of an oriented rectangle = midpoint of its diagonal.
  const [a, , c] = q;
  return { x: a.x, y: a.y, width: c.x - a.x, height: c.y - a.y };
}

describe('unitCssBox', () => {
  const line = () => must(buildOverlayUnits(model(), 'line')[0]);
  // Line bbox: x 72, y 698, width 66, height 12 (PDF user space).

  it.each([0.5, 1, 2])('maps the bbox at zoom %f on an upright page', (zoom) => {
    const s = zoom * PDF_TO_CSS_UNITS;
    const vp = pageViewport({ ...ROTATED_90, rotate: 0, cropBox: ROTATED_90.mediaBox }, zoom);
    const box = unitCssBox(line(), vp);
    expect(box.rotation).toBe(0);
    expect(box.left).toBeCloseTo(72 * s, 9);
    expect(box.top).toBeCloseTo((792 - 710) * s, 9);
    expect(box.width).toBeCloseTo(66 * s, 9);
    expect(box.height).toBeCloseTo(12 * s, 9);
    expect(box.bounds).toEqual({ x: box.left, y: box.top, width: box.width, height: box.height });
  });

  it.each([0.5, 1, 2])(
    'maps the bbox at zoom %f on a /Rotate 90 page with a CropBox offset',
    (zoom) => {
      const s = zoom * PDF_TO_CSS_UNITS;
      const box = unitCssBox(line(), pageViewport(ROTATED_90, zoom));
      // View box [50, 40, 562, 752]; rotate 90: x' = s(y - 40), y' = s(x - 50).
      expect(box.bounds.x).toBeCloseTo((698 - 40) * s, 9);
      expect(box.bounds.y).toBeCloseTo((72 - 50) * s, 9);
      expect(box.bounds.width).toBeCloseTo(12 * s, 9);
      expect(box.bounds.height).toBeCloseTo(66 * s, 9);
      // The text reads top-to-bottom: the box is rotated 90° clockwise around its top-left
      // corner, which is the text's top-left (PDF (72, 710)).
      expect(box.rotation).toBeCloseTo(90, 9);
      expect(box.left).toBeCloseTo((710 - 40) * s, 9);
      expect(box.top).toBeCloseTo((72 - 50) * s, 9);
      expect(box.width).toBeCloseTo(66 * s, 9);
      expect(box.height).toBeCloseTo(12 * s, 9);
    },
  );

  it('maps the bbox on /Rotate 180 and 270 pages with a CropBox offset', () => {
    const s = PDF_TO_CSS_UNITS;
    const r180 = unitCssBox(line(), pageViewport(withRotation(180), 1));
    // rotate 180: x' = s(562 - x), y' = s(y - 40).
    expect(r180.bounds.x).toBeCloseTo((562 - 138) * s, 9);
    expect(r180.bounds.y).toBeCloseTo((698 - 40) * s, 9);
    expect(r180.bounds.width).toBeCloseTo(66 * s, 9);
    expect(r180.bounds.height).toBeCloseTo(12 * s, 9);
    expect(Math.abs(r180.rotation)).toBeCloseTo(180, 9);

    const r270 = unitCssBox(line(), pageViewport(withRotation(270), 1));
    // rotate 270: x' = s(752 - y), y' = s(562 - x).
    expect(r270.bounds.x).toBeCloseTo((752 - 710) * s, 9);
    expect(r270.bounds.y).toBeCloseTo((562 - 138) * s, 9);
    expect(r270.bounds.width).toBeCloseTo(12 * s, 9);
    expect(r270.bounds.height).toBeCloseTo(66 * s, 9);
    expect(r270.rotation).toBeCloseTo(-90, 9);
  });

  it('keeps 45° text as a rotated box', () => {
    const diag = must(buildOverlayUnits(model(), 'line')[1]);
    const box = unitCssBox(diag, pageViewport({ ...ROTATED_90, rotate: 0 }, 1));
    expect(box.rotation).toBeCloseTo(-45, 9);
    expect(box.width).toBeCloseTo(48 * PDF_TO_CSS_UNITS, 9);
    expect(box.height).toBeCloseTo(12 * PDF_TO_CSS_UNITS, 9);
  });
});

describe('blockedReason', () => {
  const unit = { editable: true as const };
  it('prefers document, then page, then unit reasons', () => {
    expect(blockedReason(unit, true, null)).toBeNull();
    expect(blockedReason({ editable: TYPE3 }, true, null)).toBe(TYPE3.message);
    expect(blockedReason(unit, { code: 'PARSE_ERROR', message: 'Broken content.' }, null)).toBe(
      'Broken content.',
    );
    expect(blockedReason({ editable: TYPE3 }, true, 'Password protected.')).toBe(
      'Password protected.',
    );
    expect(blockedReason(null, true, null)).toBeNull();
  });
});
