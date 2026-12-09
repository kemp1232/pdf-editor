import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { DocumentSession } from '@/features/document/session';
import type { PreviewController } from '@/features/editor/preview';
import { useDevicePixelRatio } from '@/hooks/use-device-pixel-ratio';
import { useIntersection } from '@/hooks/use-intersection';
import { isRenderCancelled } from '@/lib/pdf/viewer/pdfjs';
import { cn } from '@/lib/utils';
import { useEditorStore } from '@/stores/editor-store';
import { PRIORITY_THUMBNAIL, releaseCanvas, scheduleCanvasRender } from './render-scheduler';
import type { PageSize } from './zoom';

/** Thumbnail width in CSS pixels. */
const THUMB_WIDTH = 112;
/** Thumbnails within half a sidebar height of the visible area are rendered. */
const RENDER_MARGIN = '50% 0px';
/** Thumbnail canvases further than three sidebar heights away are released. */
const RETAIN_MARGIN = '300% 0px';

const noSubscribe = () => () => undefined;

export function ThumbnailSidebar({
  session,
  preview = null,
}: {
  session: DocumentSession;
  /** Edited pages render from the engine preview, like the main view. */
  preview?: PreviewController | null;
}) {
  const pages = useEditorStore((s) => s.document?.pages ?? []);
  const currentPage = useEditorStore((s) => s.currentPage);
  const goToPage = useEditorStore((s) => s.goToPage);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const dpr = useDevicePixelRatio();

  return (
    <aside
      aria-label="Page thumbnails"
      data-testid="thumbnails"
      className="flex w-44 shrink-0 flex-col border-r border-neutral-200 bg-neutral-50"
    >
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-neutral-200 px-3 text-xs font-medium text-neutral-600">
        <span>Pages</span>
        <span className="text-neutral-500 tabular-nums">{pages.length}</span>
      </div>
      <div ref={setRoot} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <ol className="flex flex-col items-center gap-3">
          {pages.map((page, index) => (
            <li key={index}>
              <Thumbnail
                session={session}
                pageIndex={index}
                size={page}
                active={index === currentPage}
                root={root}
                devicePixelRatio={dpr}
                onSelect={goToPage}
                preview={preview}
              />
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}

interface ThumbnailProps {
  session: DocumentSession;
  pageIndex: number;
  size: PageSize;
  active: boolean;
  root: HTMLElement | null;
  devicePixelRatio: number;
  onSelect: (pageIndex: number) => void;
  preview: PreviewController | null;
}

const Thumbnail = memo(function Thumbnail({
  session,
  pageIndex,
  size,
  active,
  root,
  devicePixelRatio,
  onSelect,
  preview,
}: ThumbnailProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  const [renderedKey, setRenderedKey] = useState<string | null>(null);
  const visible = useIntersection(buttonRef, root, RENDER_MARGIN);
  const retained = useIntersection(buttonRef, root, RETAIN_MARGIN);
  const scale = THUMB_WIDTH / size.width;
  const height = size.height * scale;
  // Pages with committed edits render from the engine's output (see preview.ts).
  const previewSource = useSyncExternalStore(
    preview?.subscribe ?? noSubscribe,
    () => preview?.source(pageIndex) ?? null,
  );
  const pdf = previewSource?.pdf ?? session.pdf;
  const renderKey = previewSource ? `edited:${previewSource.key}` : 'original';

  useEffect(() => {
    if (!visible || renderedKey === renderKey) return;
    const ticket = scheduleCanvasRender(
      pdf,
      pageIndex,
      scale,
      Math.min(devicePixelRatio, 2),
      PRIORITY_THUMBNAIL,
      (canvas) => {
        const host = hostRef.current;
        if (!host) return releaseCanvas(canvas);
        canvas.className = 'h-full w-full';
        host.querySelectorAll('canvas').forEach((c) => releaseCanvas(c));
        host.replaceChildren(canvas);
        setRenderedKey(renderKey);
      },
    );
    ticket.done.catch((error: unknown) => {
      if (!isRenderCancelled(error) && !session.isDisposed)
        console.error(`Thumbnail ${pageIndex + 1} could not be rendered.`);
    });
    return () => ticket.cancel();
  }, [visible, renderKey, renderedKey, session, pdf, pageIndex, scale, devicePixelRatio]);

  // Free the canvas when the thumbnail is far from the visible part of the sidebar, so a
  // long document keeps a bounded number of thumbnail canvases.
  useEffect(() => {
    if (retained) return;
    const host = hostRef.current;
    if (!host?.querySelector('canvas')) return;
    host.querySelectorAll('canvas').forEach((c) => releaseCanvas(c));
    setRenderedKey(null);
  }, [retained]);

  // Free the canvas when the sidebar unmounts (document closed or sidebar collapsed).
  useEffect(() => {
    const host = hostRef.current;
    return () => {
      host?.querySelectorAll('canvas').forEach((c) => releaseCanvas(c));
    };
  }, []);

  useEffect(() => {
    if (active) buttonRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="thumbnail"
      data-page-index={pageIndex}
      data-preview={previewSource ? 'edited' : 'original'}
      data-rendered={renderedKey === renderKey ? 'true' : 'false'}
      aria-label={`Go to page ${pageIndex + 1}`}
      aria-current={active ? 'page' : undefined}
      onClick={() => onSelect(pageIndex)}
      className="group flex flex-col items-center gap-1 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-neutral-400"
    >
      <span
        ref={hostRef}
        className={cn(
          'block overflow-hidden bg-white shadow-sm ring-1 transition-shadow',
          active ? 'ring-2 ring-neutral-900' : 'ring-black/10 group-hover:ring-neutral-400',
        )}
        style={{ width: THUMB_WIDTH, height }}
      />
      <span
        className={cn('text-xs', active ? 'font-semibold text-neutral-900' : 'text-neutral-500')}
      >
        {pageIndex + 1}
      </span>
    </button>
  );
});
