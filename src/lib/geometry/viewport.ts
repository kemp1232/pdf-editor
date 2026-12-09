/**
 * PDF user space <-> viewport (CSS pixel) conversions with the exact semantics of the
 * PDF.js `PageViewport` transform: the view box (CropBox clipped to the MediaBox) is
 * centred, rotated clockwise by the page /Rotate (plus any extra rotation), flipped so y
 * grows downwards and scaled. Chunk C uses this for overlay coordinates.
 */
import type { PageInfo } from '@/lib/pdf/engine/types';
import { applyToPoint, invert, type Matrix, type Point, type Quad, type Rect } from './matrix';

/** CSS pixels per PDF point at 100% zoom (PDF.js PixelsPerInch.PDF_TO_CSS_UNITS). */
export const PDF_TO_CSS_UNITS = 96 / 72;

export type Rotation = 0 | 90 | 180 | 270;

/** [xMin, yMin, xMax, yMax] in PDF user space, like PDFPageProxy.view. */
export type ViewBox = [number, number, number, number];

export interface ViewportParams {
  viewBox: ViewBox;
  /** Viewport scale (PDF.js `scale`, i.e. zoom * PDF_TO_CSS_UNITS for CSS pixels). */
  scale: number;
  /** Total clockwise rotation in degrees, a multiple of 90. */
  rotation: number;
  userUnit?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface ViewportGeometry {
  viewBox: ViewBox;
  scale: number;
  rotation: Rotation;
  /** PDF user space -> viewport pixels (x' = a*x + c*y + e, y' = b*x + d*y + f). */
  transform: Matrix;
  width: number;
  height: number;
}

export function normalizeRotation(rotation: number): Rotation {
  if (!Number.isFinite(rotation) || rotation % 90 !== 0) {
    throw new Error('Rotation must be a multiple of 90 degrees.');
  }
  const r = ((rotation % 360) + 360) % 360;
  return r as Rotation;
}

/** Builds the PDF.js viewport transform. */
export function createViewport(params: ViewportParams): ViewportGeometry {
  const { viewBox } = params;
  const rotation = normalizeRotation(params.rotation);
  const scale = params.scale * (params.userUnit ?? 1);
  const offsetX = params.offsetX ?? 0;
  const offsetY = params.offsetY ?? 0;
  const centerX = (viewBox[2] + viewBox[0]) / 2;
  const centerY = (viewBox[3] + viewBox[1]) / 2;
  const [ra, rb, rc, rd] =
    rotation === 0
      ? [1, 0, 0, -1]
      : rotation === 90
        ? [0, 1, 1, 0]
        : rotation === 180
          ? [-1, 0, 0, 1]
          : [0, -1, -1, 0];
  let offsetCanvasX: number;
  let offsetCanvasY: number;
  let width: number;
  let height: number;
  if (ra === 0) {
    offsetCanvasX = Math.abs(centerY - viewBox[1]) * scale + offsetX;
    offsetCanvasY = Math.abs(centerX - viewBox[0]) * scale + offsetY;
    width = (viewBox[3] - viewBox[1]) * scale;
    height = (viewBox[2] - viewBox[0]) * scale;
  } else {
    offsetCanvasX = Math.abs(centerX - viewBox[0]) * scale + offsetX;
    offsetCanvasY = Math.abs(centerY - viewBox[1]) * scale + offsetY;
    width = (viewBox[2] - viewBox[0]) * scale;
    height = (viewBox[3] - viewBox[1]) * scale;
  }
  const transform: Matrix = [
    ra * scale,
    rb * scale,
    rc * scale,
    rd * scale,
    offsetCanvasX - ra * scale * centerX - rc * scale * centerY,
    offsetCanvasY - rb * scale * centerX - rd * scale * centerY,
  ];
  return { viewBox: [...viewBox], scale: params.scale, rotation, transform, width, height };
}

/** The PDF.js view box of a page: its CropBox clipped to the MediaBox. */
export function viewBoxFromPageInfo(page: Pick<PageInfo, 'cropBox' | 'mediaBox'>): ViewBox {
  const { cropBox: c, mediaBox: m } = page;
  const x0 = Math.max(c.x, m.x);
  const y0 = Math.max(c.y, m.y);
  const x1 = Math.min(c.x + c.width, m.x + m.width);
  const y1 = Math.min(c.y + c.height, m.y + m.height);
  // A CropBox entirely outside the MediaBox falls back to the MediaBox, like PDF.js.
  if (x1 <= x0 || y1 <= y0) return [m.x, m.y, m.x + m.width, m.y + m.height];
  return [x0, y0, x1, y1];
}

/** Viewport of a page described by the engine, at a zoom level (1 = 100%). */
export function pageViewport(
  page: Pick<PageInfo, 'cropBox' | 'mediaBox' | 'rotate'>,
  zoom: number,
  extraRotation = 0,
): ViewportGeometry {
  return createViewport({
    viewBox: viewBoxFromPageInfo(page),
    scale: zoom * PDF_TO_CSS_UNITS,
    rotation: page.rotate + extraRotation,
  });
}

export function pdfToViewportPoint(viewport: Pick<ViewportGeometry, 'transform'>, p: Point): Point {
  return applyToPoint(viewport.transform, p);
}

export function viewportToPdfPoint(viewport: Pick<ViewportGeometry, 'transform'>, p: Point): Point {
  return applyToPoint(invert(viewport.transform), p);
}

export function pdfQuadToViewport(viewport: Pick<ViewportGeometry, 'transform'>, quad: Quad): Quad {
  return quad.map((p) => pdfToViewportPoint(viewport, p)) as Quad;
}

function boundsOf(points: Point[]): Rect {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

function corners(r: Rect): Point[] {
  return [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
}

/** Axis-aligned viewport rectangle (top-left origin) covering a PDF user-space rectangle. */
export function pdfRectToViewportRect(
  viewport: Pick<ViewportGeometry, 'transform'>,
  rect: Rect,
): Rect {
  return boundsOf(corners(rect).map((p) => pdfToViewportPoint(viewport, p)));
}

/** PDF user-space rectangle (bottom-left origin) covering a viewport rectangle. */
export function viewportRectToPdfRect(
  viewport: Pick<ViewportGeometry, 'transform'>,
  rect: Rect,
): Rect {
  const inverse = invert(viewport.transform);
  return boundsOf(corners(rect).map((p) => applyToPoint(inverse, p)));
}
