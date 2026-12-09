import { describe, expect, it } from 'vitest';
import {
  PDF_TO_CSS_UNITS,
  createViewport,
  normalizeRotation,
  pageViewport,
  pdfQuadToViewport,
  pdfRectToViewportRect,
  pdfToViewportPoint,
  viewBoxFromPageInfo,
  viewportRectToPdfRect,
  viewportToPdfPoint,
  type ViewBox,
} from './viewport';

const A: ViewBox = [0, 0, 600, 800];
const OFFSET: ViewBox = [50, 100, 650, 900];

function close(actual: { x: number; y: number }, x: number, y: number) {
  expect(actual.x).toBeCloseTo(x, 9);
  expect(actual.y).toBeCloseTo(y, 9);
}

describe('createViewport', () => {
  it('rotation 0 flips y and keeps the size', () => {
    const vp = createViewport({ viewBox: A, scale: 1, rotation: 0 });
    expect(vp.width).toBe(600);
    expect(vp.height).toBe(800);
    close(pdfToViewportPoint(vp, { x: 0, y: 0 }), 0, 800);
    close(pdfToViewportPoint(vp, { x: 600, y: 800 }), 600, 0);
    close(pdfToViewportPoint(vp, { x: 100, y: 700 }), 100, 100);
  });

  it('rotation 90 swaps the size and maps the bottom-left corner to the top-left', () => {
    const vp = createViewport({ viewBox: A, scale: 1, rotation: 90 });
    expect(vp.width).toBe(800);
    expect(vp.height).toBe(600);
    close(pdfToViewportPoint(vp, { x: 0, y: 0 }), 0, 0);
    close(pdfToViewportPoint(vp, { x: 600, y: 0 }), 0, 600);
    close(pdfToViewportPoint(vp, { x: 0, y: 800 }), 800, 0);
  });

  it('rotation 180 maps the bottom-left corner to the top-right', () => {
    const vp = createViewport({ viewBox: A, scale: 1, rotation: 180 });
    expect([vp.width, vp.height]).toEqual([600, 800]);
    close(pdfToViewportPoint(vp, { x: 0, y: 0 }), 600, 0);
    close(pdfToViewportPoint(vp, { x: 600, y: 800 }), 0, 800);
  });

  it('rotation 270 maps the bottom-left corner to the bottom-right', () => {
    const vp = createViewport({ viewBox: A, scale: 1, rotation: 270 });
    expect([vp.width, vp.height]).toEqual([800, 600]);
    close(pdfToViewportPoint(vp, { x: 0, y: 0 }), 800, 600);
    close(pdfToViewportPoint(vp, { x: 0, y: 800 }), 0, 600);
  });

  it.each([0, 90, 180, 270])('a view box offset is removed at rotation %i', (rotation) => {
    const plain = createViewport({ viewBox: A, scale: 1, rotation });
    const shifted = createViewport({ viewBox: OFFSET, scale: 1, rotation });
    expect([shifted.width, shifted.height]).toEqual([plain.width, plain.height]);
    const p = pdfToViewportPoint(plain, { x: 120, y: 340 });
    close(pdfToViewportPoint(shifted, { x: 170, y: 440 }), p.x, p.y);
  });

  it.each([0, 90, 180, 270])('zoom scales linearly at rotation %i', (rotation) => {
    const one = createViewport({ viewBox: OFFSET, scale: 1, rotation });
    const two = createViewport({ viewBox: OFFSET, scale: 2.5, rotation });
    expect(two.width).toBeCloseTo(one.width * 2.5, 9);
    expect(two.height).toBeCloseTo(one.height * 2.5, 9);
    const p1 = pdfToViewportPoint(one, { x: 300, y: 222 });
    close(pdfToViewportPoint(two, { x: 300, y: 222 }), p1.x * 2.5, p1.y * 2.5);
  });

  it.each([0, 90, 180, 270])('round-trips points at rotation %i', (rotation) => {
    const vp = createViewport({ viewBox: OFFSET, scale: 1.7, rotation });
    const p = { x: 211.5, y: 433.25 };
    const back = viewportToPdfPoint(vp, pdfToViewportPoint(vp, p));
    close(back, p.x, p.y);
  });

  it('applies userUnit and viewport offsets like PDF.js', () => {
    const vp = createViewport({
      viewBox: A,
      scale: 1,
      rotation: 0,
      userUnit: 2,
      offsetX: 5,
      offsetY: 7,
    });
    expect([vp.width, vp.height]).toEqual([1200, 1600]);
    close(pdfToViewportPoint(vp, { x: 0, y: 0 }), 5, 1607);
  });
});

describe('normalizeRotation', () => {
  it('normalizes negative and large angles', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(360)).toBe(0);
  });

  it('rejects angles that are not multiples of 90', () => {
    expect(() => normalizeRotation(45)).toThrow();
    expect(() => normalizeRotation(Number.NaN)).toThrow();
  });
});

describe('rectangles and quads', () => {
  it.each([0, 90, 180, 270])('maps a rect and back at rotation %i', (rotation) => {
    const vp = createViewport({ viewBox: OFFSET, scale: 1.25, rotation });
    const rect = { x: 100, y: 200, width: 50, height: 20 };
    const v = pdfRectToViewportRect(vp, rect);
    const swapped = rotation === 90 || rotation === 270;
    expect(v.width).toBeCloseTo((swapped ? 20 : 50) * 1.25, 9);
    expect(v.height).toBeCloseTo((swapped ? 50 : 20) * 1.25, 9);
    const back = viewportRectToPdfRect(vp, v);
    expect(back.x).toBeCloseTo(100, 9);
    expect(back.y).toBeCloseTo(200, 9);
    expect(back.width).toBeCloseTo(50, 9);
    expect(back.height).toBeCloseTo(20, 9);
  });

  it('maps quads point by point', () => {
    const vp = createViewport({ viewBox: A, scale: 1, rotation: 0 });
    const quad = pdfQuadToViewport(vp, [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]);
    expect(quad.map((p) => [p.x, p.y])).toEqual([
      [0, 800],
      [10, 800],
      [10, 790],
      [0, 790],
    ]);
  });
});

describe('page helpers', () => {
  const media = { x: 0, y: 0, width: 612, height: 792 };

  it('clips the CropBox to the MediaBox', () => {
    expect(
      viewBoxFromPageInfo({ mediaBox: media, cropBox: { x: 36, y: -10, width: 700, height: 500 } }),
    ).toEqual([36, 0, 612, 490]);
  });

  it('falls back to the MediaBox when the CropBox is outside it', () => {
    expect(
      viewBoxFromPageInfo({
        mediaBox: media,
        cropBox: { x: 1000, y: 1000, width: 10, height: 10 },
      }),
    ).toEqual([0, 0, 612, 792]);
  });

  it('uses CSS units at 100% zoom and honours /Rotate', () => {
    const vp = pageViewport(
      { mediaBox: media, cropBox: { x: 36, y: 36, width: 540, height: 720 }, rotate: 90 },
      1,
    );
    expect(vp.width).toBeCloseTo(720 * PDF_TO_CSS_UNITS, 9);
    expect(vp.height).toBeCloseTo(540 * PDF_TO_CSS_UNITS, 9);
    close(pdfToViewportPoint(vp, { x: 36, y: 36 }), 0, 0);
  });
});
