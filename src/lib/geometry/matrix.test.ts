import { describe, expect, it } from 'vitest';
import {
  IDENTITY,
  applyToPoint,
  invert,
  multiply,
  quadBounds,
  translate,
  unionRects,
  verticalScale,
  type Matrix,
} from './matrix';

describe('matrix', () => {
  it('multiplies in PDF order (first argument applied first)', () => {
    const scale: Matrix = [2, 0, 0, 2, 0, 0];
    const moved = multiply(scale, translate(10, 5));
    expect(applyToPoint(moved, { x: 1, y: 1 })).toEqual({ x: 12, y: 7 });
    expect(applyToPoint(multiply(translate(10, 5), scale), { x: 1, y: 1 })).toEqual({
      x: 22,
      y: 12,
    });
  });

  it('inverts a rotation with translation', () => {
    const m: Matrix = [0, 1, -1, 0, 100, 50];
    const p = applyToPoint(m, { x: 3, y: 4 });
    const back = applyToPoint(invert(m), p);
    expect(back.x).toBeCloseTo(3);
    expect(back.y).toBeCloseTo(4);
    expect(multiply(m, invert(m)).map((v) => Math.round(v * 1e9) / 1e9)).toEqual([...IDENTITY]);
  });

  it('refuses to invert a singular matrix', () => {
    expect(() => invert([0, 0, 0, 0, 1, 1])).toThrow();
  });

  it('computes bounds and unions', () => {
    const r = quadBounds([
      [
        { x: 1, y: 2 },
        { x: 5, y: 2 },
        { x: 5, y: 8 },
        { x: 1, y: 8 },
      ],
    ]);
    expect(r).toEqual({ x: 1, y: 2, width: 4, height: 6 });
    expect(unionRects([r, { x: 0, y: 0, width: 1, height: 1 }])).toEqual({
      x: 0,
      y: 0,
      width: 5,
      height: 8,
    });
    expect(quadBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('measures vertical scale', () => {
    expect(verticalScale([1, 0, 0, 3, 0, 0])).toBe(3);
    expect(verticalScale([0.7071, 0.7071, -0.7071, 0.7071, 0, 0])).toBeCloseTo(1, 3);
  });
});
