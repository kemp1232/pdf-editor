import type { PDFPageProxy } from 'pdfjs-dist';
import {
  RenderJobCancelledError,
  RenderQueue,
  type RenderTicket,
} from '@/lib/pdf/viewer/render-queue';
import { renderPageToCanvas, type CanvasRender } from '@/lib/pdf/viewer/pdfjs';
import type { PdfDocumentLike } from '@/features/document/session';

/** Shared by the page view and the thumbnails: two concurrent renders at most. */
export const viewerRenderQueue = new RenderQueue(2);

export const PRIORITY_PAGE = 0;
export const PRIORITY_THUMBNAIL = 1;

/**
 * Queues a render of page `pageIndex` into a new canvas. `onRendered` receives the canvas
 * once it is complete, so the previous canvas can stay visible until then.
 */
export function scheduleCanvasRender(
  pdf: PdfDocumentLike,
  pageIndex: number,
  cssScale: number,
  devicePixelRatio: number,
  priority: number,
  onRendered: (canvas: HTMLCanvasElement) => void,
): RenderTicket {
  return viewerRenderQueue.schedule(() => {
    let cancelled = false;
    let render: CanvasRender | null = null;
    const canvas = document.createElement('canvas');
    const promise = pdf.getPage(pageIndex + 1).then((page: PDFPageProxy) => {
      if (cancelled) throw new RenderJobCancelledError();
      render = renderPageToCanvas(page, canvas, cssScale, devicePixelRatio);
      return render.promise.then(() => {
        if (cancelled) throw new RenderJobCancelledError();
        onRendered(canvas);
      });
    });
    promise.catch(() => releaseCanvas(canvas));
    return {
      promise,
      cancel: () => {
        cancelled = true;
        render?.cancel();
      },
    };
  }, priority);
}

/** Frees a canvas backing store immediately (browsers otherwise keep it until GC). */
export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
}
