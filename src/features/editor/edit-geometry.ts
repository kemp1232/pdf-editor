/**
 * Pure geometry for edited and added text in PDF user space: the box of a text element,
 * the page-bounds constraint for drags, and the width limit for resizes.
 */
import { quadBounds, type Point, type Quad, type Rect } from '@/lib/geometry/matrix';
import { viewBoxFromPageInfo } from '@/lib/geometry/viewport';
import { LINE_HEIGHT } from '@/lib/pdf/engine/layout';
import type { PageInfo } from '@/lib/pdf/engine/types';

export { LINE_HEIGHT };

/** Approximate ascent / descent (fractions of the size) until the engine has measured. */
export const APPROX_ASCENT = 0.8;
export const APPROX_DESCENT = -0.2;
/** Smallest box width a resize can produce, as a multiple of the font size. */
export const MIN_BOX_WIDTH_EM = 1;

const DEG = Math.PI / 180;
const EPSILON = 1e-9;

/** Vertical metrics and extent of a laid-out text element. */
export interface TextMetrics {
  size: number;
  /** Number of laid-out lines (at least 1). */
  lines: number;
  /** Widest line, or the box width when the text wraps. */
  width: number;
  /** Above the baseline (positive), font units scaled to the size. */
  ascent: number;
  /** Below the baseline (negative). */
  descent: number;
}

export function direction(angleDeg: number): { u: Point; up: Point } {
  const c = Math.cos(angleDeg * DEG);
  const s = Math.sin(angleDeg * DEG);
  return { u: { x: c, y: s }, up: { x: -s, y: c } };
}

const add = (p: Point, v: Point, k: number): Point => ({ x: p.x + v.x * k, y: p.y + v.y * k });

/**
 * Oriented box of a text element whose first baseline starts at `origin`:
 * [bottom-left, bottom-right, top-right, top-left] in the reading direction.
 */
export function elementQuad(origin: Point, angleDeg: number, m: TextMetrics): Quad {
  const { u, up } = direction(angleDeg);
  const top = m.ascent;
  const bottom = m.descent - (Math.max(1, m.lines) - 1) * m.size * LINE_HEIGHT;
  const width = Math.max(m.width, m.size * 0.25);
  const bl = add(origin, up, bottom);
  const tl = add(origin, up, top);
  return [bl, add(bl, u, width), add(tl, u, width), tl];
}

/** Metrics estimated from the text alone (used until the engine has measured it). */
export function approximateMetrics(
  text: string,
  size: number,
  box?: { width: number; wrap: boolean },
): TextMetrics {
  const paragraphs = text.split('\n');
  const longest = Math.max(1, ...paragraphs.map((p) => p.length));
  const natural = longest * size * 0.5;
  let lines = paragraphs.length;
  if (box?.wrap && box.width > 0) {
    lines = paragraphs.reduce(
      (n, p) => n + Math.max(1, Math.ceil((p.length * size * 0.5) / box.width)),
      0,
    );
  }
  return {
    size,
    lines,
    width: box?.wrap ? box.width : Math.max(natural, box?.width ?? 0),
    ascent: size * APPROX_ASCENT,
    descent: size * APPROX_DESCENT,
  };
}

/** The visible page area in user space (CropBox clipped to the MediaBox). */
export function pageBox(page: Pick<PageInfo, 'cropBox' | 'mediaBox'>): Rect {
  const [x0, y0, x1, y1] = viewBoxFromPageInfo(page);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function clampAxis(delta: number, min: number, max: number): number {
  // An element larger than the page is pinned to the page's low edge.
  if (min > max) return min;
  return Math.min(max, Math.max(min, delta));
}

/**
 * Clamps a drag offset so that `rect` (the element's bounds at the start of the drag)
 * stays inside `page`.
 */
export function constrainDelta(rect: Rect, delta: Point, page: Rect): Point {
  return {
    x: clampAxis(delta.x, page.x - rect.x, page.x + page.width - (rect.x + rect.width)),
    y: clampAxis(delta.y, page.y - rect.y, page.y + page.height - (rect.y + rect.height)),
  };
}

/** Distance from `p` along the unit vector `u` to the edge of `box` (0 when outside). */
export function rayExit(p: Point, u: Point, box: Rect): number {
  const inside =
    p.x >= box.x - EPSILON &&
    p.x <= box.x + box.width + EPSILON &&
    p.y >= box.y - EPSILON &&
    p.y <= box.y + box.height + EPSILON;
  if (!inside) return 0;
  let t = Infinity;
  if (u.x > EPSILON) t = Math.min(t, (box.x + box.width - p.x) / u.x);
  if (u.x < -EPSILON) t = Math.min(t, (box.x - p.x) / u.x);
  if (u.y > EPSILON) t = Math.min(t, (box.y + box.height - p.y) / u.y);
  if (u.y < -EPSILON) t = Math.min(t, (box.y - p.y) / u.y);
  return Number.isFinite(t) ? Math.max(0, t) : 0;
}

/** Largest box width that keeps the element's left edge inside the page. */
export function maxWidthWithinPage(quad: Quad, angleDeg: number, page: Rect): number {
  const { u } = direction(angleDeg);
  return Math.min(rayExit(quad[0], u, page), rayExit(quad[3], u, page));
}

/** Box width for a resize gesture: start width plus the pointer offset along the baseline. */
export function resizedWidth(
  startWidth: number,
  delta: Point,
  angleDeg: number,
  limits: { min: number; max: number },
): number {
  const { u } = direction(angleDeg);
  const width = startWidth + delta.x * u.x + delta.y * u.y;
  const max = Math.max(limits.min, limits.max);
  return Math.min(max, Math.max(limits.min, width));
}

/** Baseline origin for text added by clicking: the click point is the text's top-left. */
export function originForClick(point: Point, angleDeg: number, size: number): Point {
  const { up } = direction(angleDeg);
  return add(point, up, -size * APPROX_ASCENT);
}

export function boundsOf(quad: Quad): Rect {
  return quadBounds([quad]);
}
