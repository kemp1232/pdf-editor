import { describe, expect, it } from 'vitest';
import type { PageInfo } from '@/lib/pdf/engine/types';
import {
  constrainDelta,
  elementQuad,
  maxWidthWithinPage,
  originForClick,
  pageBox,
  rayExit,
  resizedWidth,
} from './edit-geometry';

const PAGE = { x: 0, y: 0, width: 612, height: 792 };

describe('drag constraint', () => {
  const rect = { x: 100, y: 500, width: 200, height: 20 };

  it('keeps a free move unchanged inside the page', () => {
    expect(constrainDelta(rect, { x: 50, y: -100 }, PAGE)).toEqual({ x: 50, y: -100 });
  });

  it('clamps at every page edge', () => {
    expect(constrainDelta(rect, { x: -500, y: 0 }, PAGE)).toEqual({ x: -100, y: 0 });
    expect(constrainDelta(rect, { x: 500, y: 0 }, PAGE)).toEqual({ x: 312, y: 0 });
    expect(constrainDelta(rect, { x: 0, y: 1000 }, PAGE)).toEqual({ x: 0, y: 272 });
    expect(constrainDelta(rect, { x: 0, y: -1000 }, PAGE)).toEqual({ x: 0, y: -500 });
  });

  it('works with a CropBox offset', () => {
    const page = pageBox({
      mediaBox: { x: 0, y: 0, width: 612, height: 792 },
      cropBox: { x: 50, y: 40, width: 512, height: 712 },
    } satisfies Pick<PageInfo, 'mediaBox' | 'cropBox'>);
    expect(page).toEqual({ x: 50, y: 40, width: 512, height: 712 });
    expect(constrainDelta(rect, { x: -500, y: -1000 }, page)).toEqual({ x: -50, y: -460 });
  });

  it('pins an element larger than the page to the low edges', () => {
    const big = { x: 10, y: 10, width: 700, height: 20 };
    expect(constrainDelta(big, { x: 40, y: 0 }, PAGE)).toEqual({ x: -10, y: 0 });
  });
});

describe('resize limits', () => {
  it('ray exit distance inside and outside the page', () => {
    expect(rayExit({ x: 100, y: 100 }, { x: 1, y: 0 }, PAGE)).toBe(512);
    expect(rayExit({ x: 100, y: 100 }, { x: 0, y: 1 }, PAGE)).toBe(692);
    expect(rayExit({ x: -5, y: 100 }, { x: 1, y: 0 }, PAGE)).toBe(0);
  });

  it('max width keeps both left corners of the box on the page (upright and 90°)', () => {
    const upright = elementQuad({ x: 100, y: 700 }, 0, {
      size: 10,
      lines: 1,
      width: 50,
      ascent: 8,
      descent: -2,
    });
    expect(maxWidthWithinPage(upright, 0, PAGE)).toBeCloseTo(512, 6);
    const vertical = elementQuad({ x: 300, y: 100 }, 90, {
      size: 10,
      lines: 1,
      width: 50,
      ascent: 8,
      descent: -2,
    });
    expect(maxWidthWithinPage(vertical, 90, PAGE)).toBeCloseTo(692, 6);
  });

  it('resized width follows the pointer along the baseline and stays within limits', () => {
    expect(resizedWidth(100, { x: 30, y: 5 }, 0, { min: 10, max: 400 })).toBe(130);
    expect(resizedWidth(100, { x: 0, y: 30 }, 90, { min: 10, max: 400 })).toBeCloseTo(130, 9);
    expect(resizedWidth(100, { x: -500, y: 0 }, 0, { min: 10, max: 400 })).toBe(10);
    expect(resizedWidth(100, { x: 500, y: 0 }, 0, { min: 10, max: 400 })).toBe(400);
  });
});

describe('element boxes', () => {
  it('spans the ascent of the first line to the descent of the last line', () => {
    const quad = elementQuad({ x: 72, y: 700 }, 0, {
      size: 10,
      lines: 3,
      width: 100,
      ascent: 8,
      descent: -2,
    });
    // Lines step down by size * 1.2.
    expect(quad[0]).toEqual({ x: 72, y: 700 - 2 - 24 });
    expect(quad[2]).toEqual({ x: 172, y: 708 });
  });

  it('a click is the top-left corner of added text (rotated with the page)', () => {
    expect(originForClick({ x: 100, y: 500 }, 0, 10)).toEqual({ x: 100, y: 492 });
    const rotated = originForClick({ x: 100, y: 500 }, 90, 10);
    expect(rotated.x).toBeCloseTo(108, 9);
    expect(rotated.y).toBeCloseTo(500, 9);
  });
});
