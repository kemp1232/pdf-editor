/**
 * Pure geometry behind the selection overlay: text units of the engine's page model in
 * PDF user space (oriented boxes, so rotated text stays a rotated rectangle), hit testing
 * and the mapping of a unit to CSS box geometry through a page viewport.
 *
 * Hit testing works in PDF user space, so it is independent of the zoom level, the page
 * /Rotate and the CropBox offset: the pointer position is converted with the inverse of
 * the viewport transform first (see `viewportToPdfPoint`).
 */
import type { Point, Quad, Rect } from '@/lib/geometry/matrix';
import { pdfQuadToViewport, type ViewportGeometry } from '@/lib/geometry/viewport';
import type { Editability, PageTextModel, TextRun, TextUnit } from '@/lib/pdf/engine/types';

export type Granularity = TextUnit['kind'];

export const GRANULARITIES: readonly Granularity[] = ['word', 'line', 'block'];

/** A selectable text unit prepared for the overlay (PDF user space). */
export interface OverlayUnit {
  id: string;
  kind: Granularity;
  text: string;
  /** Axis-aligned bounding box reported by the engine. */
  bbox: Rect;
  /**
   * Oriented box along the text baseline: [bottom-left, bottom-right, top-right, top-left]
   * in the reading direction. Equals the corners of `bbox` for upright text.
   */
  quad: Quad;
  /** Baseline angle in degrees (page user space). */
  angle: number;
  /** Area of the oriented box (smaller units win hit tests). */
  area: number;
  /** Paint order on the page; later units are on top. */
  order: number;
  editable: Editability;
  /** E.g. "Helvetica 12pt", or "Mixed fonts". */
  fontLabel: string;
}

const EPSILON = 1e-6;

export function unitsOf(model: PageTextModel, granularity: Granularity): TextUnit[] {
  switch (granularity) {
    case 'word':
      return model.words;
    case 'line':
      return model.lines;
    case 'block':
      return model.blocks;
  }
}

/** The base font name without a subset prefix ("ABCDEF+Arial" -> "Arial"). */
export function displayFontName(baseFont: string): string {
  return baseFont.replace(/^[A-Z]{6}\+/, '');
}

export function formatFontSize(size: number): string {
  return `${Math.round(size * 10) / 10}pt`;
}

function fontLabelOf(unit: TextUnit, runs: ReadonlyMap<string, TextRun>): string {
  const labels = new Set<string>();
  for (const span of unit.spans) {
    const run = runs.get(span.runId);
    if (run) labels.add(`${displayFontName(run.font.baseFont)} ${formatFontSize(run.fontSize)}`);
  }
  if (labels.size === 1) return [...labels][0] ?? '';
  return labels.size === 0 ? '' : 'Mixed fonts';
}

/** Oriented rectangle (as a quad) around `points`, aligned with a baseline angle. */
export function orientedQuad(points: readonly Point[], angleDeg: number): Quad {
  const theta = (angleDeg * Math.PI) / 180;
  const ux = Math.cos(theta);
  const uy = Math.sin(theta);
  let minA = Infinity;
  let maxA = -Infinity;
  let minB = Infinity;
  let maxB = -Infinity;
  for (const p of points) {
    const a = p.x * ux + p.y * uy;
    const b = -p.x * uy + p.y * ux;
    minA = Math.min(minA, a);
    maxA = Math.max(maxA, a);
    minB = Math.min(minB, b);
    maxB = Math.max(maxB, b);
  }
  const at = (a: number, b: number): Point => ({ x: a * ux - b * uy, y: a * uy + b * ux });
  return [at(minA, minB), at(maxA, minB), at(maxA, maxB), at(minA, maxB)];
}

export function rectQuad(r: Rect): Quad {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
}

function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function isUpright(angle: number): boolean {
  const theta = (angle * Math.PI) / 180;
  return Math.abs(Math.sin(theta)) < EPSILON && Math.cos(theta) > 0;
}

function unitQuad(unit: TextUnit, runs: ReadonlyMap<string, TextRun>, angle: number): Quad {
  if (isUpright(angle)) return rectQuad(unit.bbox);
  const points: Point[] = [];
  for (const span of unit.spans) {
    const glyphs = runs.get(span.runId)?.glyphs ?? [];
    for (let i = span.start; i < span.end && i < glyphs.length; i++) {
      const glyph = glyphs[i];
      if (glyph) points.push(...glyph.quad);
    }
  }
  return points.length > 0 ? orientedQuad(points, angle) : rectQuad(unit.bbox);
}

/** The units of a page at one granularity, with oriented boxes, in paint order. */
export function buildOverlayUnits(model: PageTextModel, granularity: Granularity): OverlayUnit[] {
  const runs = new Map(model.runs.map((run) => [run.id, run]));
  return unitsOf(model, granularity).map((unit, order) => {
    const firstRun = unit.spans[0] ? runs.get(unit.spans[0].runId) : undefined;
    const angle = firstRun?.angle ?? 0;
    const quad = unitQuad(unit, runs, angle);
    return {
      id: unit.id,
      kind: unit.kind,
      text: unit.text,
      bbox: unit.bbox,
      quad,
      angle,
      area: distance(quad[0], quad[1]) * distance(quad[0], quad[3]),
      order,
      editable: unit.editable,
      fontLabel: fontLabelOf(unit, runs),
    };
  });
}

/** True when `p` lies inside (or on the edge of) a convex quad of either winding. */
export function pointInQuad(p: Point, quad: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i] as Point;
    const b = quad[(i + 1) % 4] as Point;
    const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(cross) <= EPSILON) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

/**
 * The unit under a point in PDF user space: the smallest unit containing it wins, and among
 * units of the same size the topmost (painted last).
 */
export function hitTest<T extends Pick<OverlayUnit, 'quad' | 'area' | 'order'>>(
  units: readonly T[],
  point: Point,
): T | null {
  let best: T | null = null;
  for (const unit of units) {
    if (!pointInQuad(point, unit.quad)) continue;
    if (
      !best ||
      unit.area < best.area - EPSILON ||
      (Math.abs(unit.area - best.area) <= EPSILON && unit.order > best.order)
    ) {
      best = unit;
    }
  }
  return best;
}

/** CSS geometry of an oriented unit box inside the page element (viewport pixels). */
export interface CssBox {
  /** Position of the box's top-left corner (in the reading direction). */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Clockwise rotation in degrees around the top-left corner (CSS `rotate`). */
  rotation: number;
  /** Axis-aligned bounds of the rotated box. */
  bounds: Rect;
}

export function unitCssBox(
  unit: Pick<OverlayUnit, 'quad'>,
  viewport: Pick<ViewportGeometry, 'transform'>,
): CssBox {
  const corners = pdfQuadToViewport(viewport, unit.quad);
  const [bl, , tr, tl] = corners;
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  let rotation = (Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI;
  if (Math.abs(rotation) < EPSILON) rotation = 0;
  return {
    left: tl.x,
    top: tl.y,
    width: distance(tl, tr),
    height: distance(tl, bl),
    rotation,
    bounds: { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y },
  };
}

/** Status bar text for a selected unit, e.g. "Line selected · Helvetica 12pt". */
export function selectionLabel(unit: Pick<OverlayUnit, 'kind' | 'fontLabel'>): string {
  const kind = unit.kind === 'word' ? 'Word' : unit.kind === 'line' ? 'Line' : 'Block';
  return unit.fontLabel ? `${kind} selected · ${unit.fontLabel}` : `${kind} selected`;
}

/**
 * Why a unit cannot be edited, or null when it can. Document-level reasons (password,
 * engine failure, encryption) take precedence over page-level and unit-level ones.
 */
export function blockedReason(
  unit: Pick<OverlayUnit, 'editable'> | null,
  pageEditable: Editability,
  documentReason: string | null,
): string | null {
  if (documentReason) return documentReason;
  if (pageEditable !== true) return pageEditable.message;
  if (unit && unit.editable !== true) return unit.editable.message;
  return null;
}
