/**
 * Renders PDF pages with PDF.js + @napi-rs/canvas in Node (local assets only) and
 * compares the pixels of two renderings outside / inside given regions.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Rect } from '@/lib/geometry/matrix';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));

export interface RenderedPage {
  width: number;
  height: number;
  /** RGBA pixels. */
  data: Uint8ClampedArray;
  /** Maps a PDF user-space point to canvas pixel coordinates. */
  toPixel(x: number, y: number): [number, number];
}

export async function renderPage(
  bytes: Uint8Array,
  pageIndex: number,
  scale = 2,
): Promise<RenderedPage> {
  const task = getDocument({
    data: bytes.slice(),
    standardFontDataUrl: `${join(pdfjsRoot, 'standard_fonts')}/`,
    cMapUrl: `${join(pdfjsRoot, 'cmaps')}/`,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    await page.render({
      canvas: null,
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;
    const data = context.getImageData(0, 0, width, height).data;
    return {
      width,
      height,
      data: new Uint8ClampedArray(data),
      toPixel: (x, y) => viewport.convertToViewportPoint(x, y) as [number, number],
    };
  } finally {
    await task.destroy();
  }
}

/** Pixel-space bounding box of a user-space rectangle, padded by `pad` pixels. */
export function pixelBox(
  page: RenderedPage,
  rect: Rect,
  pad: number,
): { x0: number; y0: number; x1: number; y1: number } {
  const corners = [
    page.toPixel(rect.x, rect.y),
    page.toPixel(rect.x + rect.width, rect.y),
    page.toPixel(rect.x, rect.y + rect.height),
    page.toPixel(rect.x + rect.width, rect.y + rect.height),
  ];
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return {
    x0: Math.floor(Math.min(...xs)) - pad,
    y0: Math.floor(Math.min(...ys)) - pad,
    x1: Math.ceil(Math.max(...xs)) + pad,
    y1: Math.ceil(Math.max(...ys)) + pad,
  };
}

export interface PixelDiff {
  /** Pixels outside every region whose colour differs by more than the tolerance. */
  outside: number;
  /** Differing pixels inside the regions. */
  inside: number;
}

export function diffPixels(
  a: RenderedPage,
  b: RenderedPage,
  regions: { x0: number; y0: number; x1: number; y1: number }[],
  tolerance = 48,
): PixelDiff {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error('Renderings have different sizes');
  }
  let outside = 0;
  let inside = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = (y * a.width + x) * 4;
      let delta = 0;
      for (let c = 0; c < 3; c++) {
        delta = Math.max(delta, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
      }
      if (delta <= tolerance) continue;
      const inRegion = regions.some((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
      if (inRegion) inside += 1;
      else outside += 1;
    }
  }
  return { outside, inside };
}
