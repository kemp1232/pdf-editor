/**
 * Zoom maths for the viewer. Zoom 1 = 100% = PDF.js scale PDF_TO_CSS_UNITS (one PDF
 * point is 96/72 CSS pixels), the same convention as the PDF.js viewer.
 */
import { ZOOM } from '@/config/limits';
import { PDF_TO_CSS_UNITS } from '@/lib/geometry/viewport';

export type FitMode = 'none' | 'width' | 'page';

export interface PageSize {
  /** Width and height in PDF points after /Rotate is applied. */
  width: number;
  height: number;
}

/** Horizontal / vertical space kept around pages in the workspace (CSS pixels). */
export const WORKSPACE_PADDING = 32;
/** Vertical gap between pages (CSS pixels). */
export const PAGE_GAP = 16;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM.max, Math.max(ZOOM.min, zoom));
}

const EPSILON = 1e-6;

export function nextZoomStep(zoom: number): number {
  return ZOOM.steps.find((s) => s > zoom + EPSILON) ?? ZOOM.max;
}

export function previousZoomStep(zoom: number): number {
  return [...ZOOM.steps].reverse().find((s) => s < zoom - EPSILON) ?? ZOOM.min;
}

/** Zoom at which the widest page fills the available width. */
export function fitWidthZoom(pages: readonly PageSize[], containerWidth: number): number {
  const widest = Math.max(...pages.map((p) => p.width), 1);
  const available = Math.max(containerWidth - 2 * WORKSPACE_PADDING, 1);
  return clampZoom(available / (widest * PDF_TO_CSS_UNITS));
}

/** Zoom at which `page` fits entirely inside the container. */
export function fitPageZoom(
  page: PageSize,
  containerWidth: number,
  containerHeight: number,
): number {
  const availableW = Math.max(containerWidth - 2 * WORKSPACE_PADDING, 1);
  const availableH = Math.max(containerHeight - 2 * PAGE_GAP, 1);
  return clampZoom(
    Math.min(
      availableW / (page.width * PDF_TO_CSS_UNITS),
      availableH / (page.height * PDF_TO_CSS_UNITS),
    ),
  );
}

/** CSS pixel size of a page at a zoom level. */
export function cssPageSize(page: PageSize, zoom: number): PageSize {
  return {
    width: page.width * zoom * PDF_TO_CSS_UNITS,
    height: page.height * zoom * PDF_TO_CSS_UNITS,
  };
}

/** Top offsets of every page in the scroll container (CSS pixels). */
export function pageOffsets(pages: readonly PageSize[], zoom: number): number[] {
  const offsets: number[] = [];
  let y = PAGE_GAP;
  for (const page of pages) {
    offsets.push(y);
    y += cssPageSize(page, zoom).height + PAGE_GAP;
  }
  return offsets;
}

/** Index of the page shown at `y` (a probe line in scroll coordinates). */
export function pageIndexAt(offsets: readonly number[], y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((offsets[mid] ?? 0) <= y) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

export function formatZoom(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

/**
 * The page with the largest visible height between `top` and `bottom` (scroll
 * coordinates); ties go to the earlier page.
 */
export function mostVisiblePage(
  offsets: readonly number[],
  heights: readonly number[],
  top: number,
  bottom: number,
): number {
  let best = 0;
  let bestVisible = -1;
  for (let i = pageIndexAt(offsets, top); i < offsets.length; i++) {
    const start = offsets[i] ?? 0;
    if (start > bottom) break;
    const visible = Math.min(bottom, start + (heights[i] ?? 0)) - Math.max(top, start);
    if (visible > bestVisible + 0.5) {
      best = i;
      bestVisible = visible;
    }
  }
  return best;
}

/** True when any part of page `index` lies between `top` and `bottom`. */
export function isPageVisible(
  offsets: readonly number[],
  heights: readonly number[],
  index: number,
  top: number,
  bottom: number,
): boolean {
  const start = offsets[index];
  if (start === undefined) return false;
  return start < bottom && start + (heights[index] ?? 0) > top;
}
