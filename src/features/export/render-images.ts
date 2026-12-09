/**
 * Browser renderer for "Download as image": opens the exported bytes with PDF.js (from a
 * copy), renders each requested page into an offscreen canvas at the requested DPI and
 * encodes it with canvas.toBlob. Pages are rendered one at a time and every canvas is
 * released right after encoding, so memory holds one page bitmap at a time. A page that
 * would exceed LIMITS.maxCanvasPixels is rendered at a lower resolution (reported back).
 */
import { releaseCanvas } from '@/features/viewer/render-scheduler';
import { openPdfjsDocument, renderPageToCanvas } from '@/lib/pdf/viewer/pdfjs';
import {
  imageMimeType,
  JPEG_QUALITY,
  type ImageExportOptions,
  type ImageRenderer,
  type RenderedImage,
} from './image-export';

/** PDF user space is 72 units per inch. */
const POINTS_PER_INCH = 72;

function canvasToBytes(canvas: HTMLCanvasElement, type: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('The browser could not encode the page image.'));
          return;
        }
        blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
      },
      type,
      type === 'image/jpeg' ? JPEG_QUALITY : undefined,
    );
  });
}

export const renderPagesToImages: ImageRenderer = async (
  bytes: Uint8Array,
  pageIndices: readonly number[],
  options: ImageExportOptions,
): Promise<RenderedImage[]> => {
  const handle = openPdfjsDocument(bytes, () => Promise.resolve(null));
  try {
    const pdf = await handle.promise;
    const type = imageMimeType(options.format);
    const images: RenderedImage[] = [];
    for (const pageIndex of pageIndices) {
      const page = await pdf.getPage(pageIndex + 1);
      const canvas = document.createElement('canvas');
      try {
        // renderPageToCanvas caps the bitmap at LIMITS.maxCanvasPixels (PDF.js paints a
        // white page background, so JPEG has no transparency to lose).
        const render = renderPageToCanvas(page, canvas, options.dpi / POINTS_PER_INCH, 1);
        await render.promise;
        const pointWidth = page.getViewport({ scale: 1 }).width;
        const dpi = Math.round((canvas.width / pointWidth) * POINTS_PER_INCH);
        images.push({
          pageIndex,
          data: await canvasToBytes(canvas, type),
          dpi: Math.min(dpi, options.dpi),
        });
      } finally {
        releaseCanvas(canvas);
        page.cleanup();
      }
    }
    return images;
  } finally {
    await handle.destroy();
  }
};
