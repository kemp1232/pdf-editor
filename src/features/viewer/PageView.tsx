import { ImageIcon } from 'lucide-react';
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DocumentSession } from '@/features/document/session';
import type { PreviewController, PreviewSource } from '@/features/editor/preview';
import { TextOverlay } from '@/features/editor/TextOverlay';
import { useOpElements } from '@/features/editor/use-op-elements';
import { useIntersection } from '@/hooks/use-intersection';
import { PDF_TO_CSS_UNITS } from '@/lib/geometry/viewport';
import type { PageTextModel } from '@/lib/pdf/engine/types';
import { isRenderCancelled } from '@/lib/pdf/viewer/pdfjs';
import { PRIORITY_PAGE, releaseCanvas, scheduleCanvasRender } from './render-scheduler';
import { cssPageSize, type PageSize } from './zoom';

/** Pages within one viewport height of the visible area are rendered. */
const RENDER_MARGIN = '100% 0px';
/** Canvases of pages further than three viewport heights away are released. */
const RETAIN_MARGIN = '300% 0px';

export interface PageViewProps {
  session: DocumentSession;
  pageIndex: number;
  size: PageSize;
  zoom: number;
  devicePixelRatio: number;
  scrollRoot: HTMLElement | null;
  /** Whether the engine has opened the document (enables the text model lookup). */
  engineReady: boolean;
  /** Why the document cannot be edited (shown when its text is clicked), or null. */
  documentReason: string | null;
  /** Engine-rendered preview of committed edits (null: always render the original). */
  preview?: PreviewController | null;
}

const noSubscribe = () => () => undefined;

export const PageView = memo(function PageView({
  session,
  pageIndex,
  size,
  zoom,
  devicePixelRatio,
  scrollRoot,
  engineReady,
  documentReason,
  preview = null,
}: PageViewProps) {
  const pageRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const [model, setModel] = useState<PageTextModel | null>(null);
  const imageOnly = model?.imageOnly ?? false;
  const pageInfo = engineReady ? (session.engine?.info.pages[pageIndex] ?? null) : null;
  const near = useIntersection(pageRef, scrollRoot, RENDER_MARGIN);
  const retained = useIntersection(pageRef, scrollRoot, RETAIN_MARGIN);
  const css = cssPageSize(size, zoom);
  // Pages with committed edits render from the engine's output (see preview.ts).
  const source: PreviewSource | null = useSyncExternalStore(
    preview?.subscribe ?? noSubscribe,
    () => preview?.source(pageIndex) ?? null,
  );
  const pdf = source?.pdf ?? session.pdf;
  const renderKey = `${zoom}@${devicePixelRatio}#${source ? source.key : 'original'}`;
  const engine = engineReady ? session.engine : null;
  const elements = useOpElements(engine, pageIndex, model, pageInfo);

  // Render (or re-render after a zoom change or a new preview) near the viewport.
  useEffect(() => {
    if (!near || renderedKey === renderKey) return;
    const ticket = scheduleCanvasRender(
      pdf,
      pageIndex,
      zoom * PDF_TO_CSS_UNITS,
      devicePixelRatio,
      PRIORITY_PAGE,
      (canvas) => {
        const host = hostRef.current;
        if (!host) {
          releaseCanvas(canvas);
          return;
        }
        canvas.className = 'absolute inset-0 h-full w-full';
        canvas.setAttribute('aria-hidden', 'true');
        if (canvasRef.current) releaseCanvas(canvasRef.current);
        host.appendChild(canvas);
        canvasRef.current = canvas;
        setRenderedKey(renderKey);
      },
    );
    ticket.done.catch((error: unknown) => {
      if (!isRenderCancelled(error) && !session.isDisposed)
        console.error(`Page ${pageIndex + 1} could not be rendered.`);
    });
    return () => ticket.cancel();
  }, [near, renderKey, renderedKey, session, pdf, pageIndex, zoom, devicePixelRatio]);

  // Release the canvas when the page is far away, and on unmount.
  useEffect(() => {
    if (retained) return;
    if (canvasRef.current) {
      releaseCanvas(canvasRef.current);
      canvasRef.current = null;
      setRenderedKey(null);
    }
  }, [retained]);

  useEffect(
    () => () => {
      if (canvasRef.current) releaseCanvas(canvasRef.current);
      canvasRef.current = null;
    },
    [],
  );

  // Load the engine's text model (cached by the session) once the page comes near the
  // viewport: it feeds the selection overlay and flags image-only pages.
  useEffect(() => {
    if (!near || !engineReady || model) return;
    let active = true;
    session.pageModel(pageIndex).then(
      (next) => {
        if (active) setModel(next);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [near, engineReady, model, session, pageIndex]);

  return (
    <div
      ref={pageRef}
      data-testid="page"
      data-page-index={pageIndex}
      data-rendered={renderedKey === renderKey ? 'true' : 'false'}
      data-preview={source ? 'edited' : 'original'}
      data-image-only={imageOnly ? 'true' : undefined}
      aria-label={`Page ${pageIndex + 1}`}
      role="img"
      className="relative shrink-0 bg-white shadow-md ring-1 ring-black/5"
      style={{ width: css.width, height: css.height }}
    >
      <div ref={hostRef} className="absolute inset-0 overflow-hidden" />
      <TextOverlay
        pageIndex={pageIndex}
        model={model}
        pageInfo={pageInfo}
        zoom={zoom}
        documentReason={documentReason}
        elements={elements}
        engine={engine}
      />
      {imageOnly && (
        <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded bg-neutral-900/75 px-2 py-1 text-xs text-white">
          <ImageIcon aria-hidden="true" className="size-3" />
          Image-only page: no editable text
        </div>
      )}
    </div>
  );
});
