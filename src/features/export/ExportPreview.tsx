import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useDevicePixelRatio } from '@/hooks/use-device-pixel-ratio';
import { useIntersection } from '@/hooks/use-intersection';
import { openPdfjsDocument, renderPageToCanvas, type CanvasRender } from '@/lib/pdf/viewer/pdfjs';
import { releaseCanvas } from '@/features/viewer/render-scheduler';
import { useEditorStore, type PageMeta } from '@/stores/editor-store';

/** Width of a preview page in CSS pixels. */
const PREVIEW_WIDTH = 560;
const NO_PAGES: PageMeta[] = [];

/**
 * Read-only view of the exported bytes: the file is opened with PDF.js (from a copy) and
 * its pages are rendered to canvases as they scroll into view. Everything is released
 * when the preview closes.
 */
export function ExportPreview({ bytes }: { bytes: Uint8Array }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  // The export keeps page count and sizes (verified), so placeholders use the original's.
  const pages = useEditorStore((s) => s.document?.pages ?? NO_PAGES);

  useEffect(() => {
    let active = true;
    const handle = openPdfjsDocument(bytes, () => Promise.resolve(null));
    handle.promise.then(
      (doc) => {
        if (active) setPdf(doc);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
      void handle.destroy();
    };
  }, [bytes]);

  return (
    <div
      ref={setRoot}
      data-testid="export-preview"
      data-page-count={pdf?.numPages ?? 0}
      aria-label="Exported PDF preview"
      role="region"
      className="max-h-[60vh] overflow-auto rounded-md bg-neutral-200/70 p-4"
    >
      {failed ? (
        <p role="alert" className="text-sm text-red-800">
          The exported file could not be displayed.
        </p>
      ) : !pdf ? (
        <p className="flex items-center gap-2 text-sm text-neutral-600">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Opening the exported file…
        </p>
      ) : (
        <ol className="flex flex-col items-center gap-4">
          {Array.from({ length: pdf.numPages }, (_, index) => (
            <li key={index}>
              <PreviewPage pdf={pdf} pageIndex={index} size={pages[index]} root={root} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function PreviewPage({
  pdf,
  pageIndex,
  size,
  root,
}: {
  pdf: PDFDocumentProxy;
  pageIndex: number;
  size: PageMeta | undefined;
  root: HTMLElement | null;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [rendered, setRendered] = useState(false);
  const visible = useIntersection(hostRef, root, '100% 0px');
  const dpr = useDevicePixelRatio();
  const height = size ? (size.height / size.width) * PREVIEW_WIDTH : PREVIEW_WIDTH * 1.294;

  useEffect(() => {
    if (!visible || rendered) return;
    let cancelled = false;
    let render: CanvasRender | null = null;
    const canvas = document.createElement('canvas');
    pdf
      .getPage(pageIndex + 1)
      .then((page) => {
        if (cancelled) return;
        const width = page.getViewport({ scale: 1 }).width;
        render = renderPageToCanvas(page, canvas, PREVIEW_WIDTH / width, Math.min(dpr, 2));
        return render.promise.then(() => {
          const host = hostRef.current;
          if (cancelled || !host) {
            releaseCanvas(canvas);
            return;
          }
          canvas.className = 'h-full w-full';
          host.replaceChildren(canvas);
          setRendered(true);
        });
      })
      .catch(() => releaseCanvas(canvas));
    return () => {
      cancelled = true;
      render?.cancel();
    };
  }, [visible, rendered, pdf, pageIndex, dpr]);

  useEffect(() => {
    const host = hostRef.current;
    return () => host?.querySelectorAll('canvas').forEach((c) => releaseCanvas(c));
  }, []);

  return (
    <div className="flex flex-col items-center gap-1">
      <div
        ref={hostRef}
        data-testid="export-preview-page"
        data-rendered={rendered ? 'true' : 'false'}
        role="img"
        aria-label={`Exported page ${pageIndex + 1}`}
        className="overflow-hidden bg-white shadow-md ring-1 ring-black/5"
        style={{ width: PREVIEW_WIDTH, height }}
      />
      <span className="text-xs text-neutral-500">{pageIndex + 1}</span>
    </div>
  );
}
