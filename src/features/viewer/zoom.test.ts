import { describe, expect, it } from 'vitest';
import { PDF_TO_CSS_UNITS } from '@/lib/geometry/viewport';
import {
  PAGE_GAP,
  WORKSPACE_PADDING,
  clampZoom,
  cssPageSize,
  fitPageZoom,
  fitWidthZoom,
  formatZoom,
  isPageVisible,
  mostVisiblePage,
  nextZoomStep,
  pageIndexAt,
  pageOffsets,
  previousZoomStep,
} from './zoom';

const LETTER = { width: 612, height: 792 };

describe('zoom steps', () => {
  it('moves to the next and previous step', () => {
    expect(nextZoomStep(1)).toBe(1.1);
    expect(previousZoomStep(1)).toBe(0.9);
    expect(nextZoomStep(1.05)).toBe(1.1);
    expect(previousZoomStep(1.05)).toBe(1);
  });

  it('stops at the limits', () => {
    expect(nextZoomStep(4)).toBe(4);
    expect(previousZoomStep(0.25)).toBe(0.25);
  });

  it('clamps arbitrary values', () => {
    expect(clampZoom(10)).toBe(4);
    expect(clampZoom(0.01)).toBe(0.25);
    expect(clampZoom(Number.NaN)).toBe(1);
  });
});

describe('fit modes', () => {
  it('fit width fills the container minus padding with the widest page', () => {
    const width = 612 * PDF_TO_CSS_UNITS + 2 * WORKSPACE_PADDING;
    expect(fitWidthZoom([LETTER, { width: 300, height: 300 }], width)).toBeCloseTo(1, 9);
    expect(fitWidthZoom([LETTER], width * 2 - 2 * WORKSPACE_PADDING)).toBeCloseTo(2, 9);
  });

  it('fit page uses the limiting dimension', () => {
    const h = 792 * PDF_TO_CSS_UNITS + 2 * PAGE_GAP;
    expect(fitPageZoom(LETTER, 5000, h)).toBeCloseTo(1, 9);
    const w = 612 * PDF_TO_CSS_UNITS * 0.5 + 2 * WORKSPACE_PADDING;
    expect(fitPageZoom(LETTER, w, 5000)).toBeCloseTo(0.5, 9);
  });
});

describe('page layout', () => {
  it('computes CSS sizes and offsets', () => {
    expect(cssPageSize(LETTER, 1)).toEqual({ width: 816, height: 1056 });
    expect(pageOffsets([LETTER, LETTER, LETTER], 1)).toEqual([
      PAGE_GAP,
      PAGE_GAP * 2 + 1056,
      PAGE_GAP * 3 + 2 * 1056,
    ]);
  });

  it('finds the page under a probe line', () => {
    const offsets = [16, 1088, 2160];
    expect(pageIndexAt(offsets, 0)).toBe(0);
    expect(pageIndexAt(offsets, 1087)).toBe(0);
    expect(pageIndexAt(offsets, 1088)).toBe(1);
    expect(pageIndexAt(offsets, 99999)).toBe(2);
    expect(pageIndexAt([], 10)).toBe(0);
  });

  it('formats zoom as a percentage', () => {
    expect(formatZoom(1.25)).toBe('125%');
  });
});

describe('visibility', () => {
  const offsets = [16, 1088, 2160];
  const heights = [1056, 1056, 1056];

  it('picks the page with the largest visible height', () => {
    expect(mostVisiblePage(offsets, heights, 0, 700)).toBe(0);
    expect(mostVisiblePage(offsets, heights, 800, 1500)).toBe(1);
    expect(mostVisiblePage(offsets, heights, 2000, 2700)).toBe(2);
  });

  it('prefers the earlier page when several are fully visible', () => {
    expect(mostVisiblePage([16, 116, 216], [90, 90, 90], 0, 800)).toBe(0);
  });

  it('reports whether a page intersects the visible range', () => {
    expect(isPageVisible(offsets, heights, 1, 0, 1000)).toBe(false);
    expect(isPageVisible(offsets, heights, 1, 0, 1100)).toBe(true);
    expect(isPageVisible(offsets, heights, 7, 0, 1100)).toBe(false);
  });
});
