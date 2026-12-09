import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DocumentSession } from '@/features/document/session';
import { useDevicePixelRatio } from '@/hooks/use-device-pixel-ratio';
import {
  editorStore,
  selectEditingAvailability,
  useEditorStore,
  type PageMeta,
} from '@/stores/editor-store';
import type { PreviewController } from '@/features/editor/preview';
import { installTestHooks } from '@/features/editor/test-hooks';
import { PageView } from './PageView';
import {
  PAGE_GAP,
  WORKSPACE_PADDING,
  cssPageSize,
  fitPageZoom,
  fitWidthZoom,
  isPageVisible,
  mostVisiblePage,
  pageIndexAt,
  pageOffsets,
} from './zoom';

const NO_PAGES: PageMeta[] = [];

interface ScrollAnchor {
  /** Page at the top edge of the viewport and the position inside it (0..1). */
  page: number;
  fraction: number;
  /** Horizontal centre of the viewport as a fraction of the scroll width. */
  centerX: number;
}

/**
 * Vertically scrolling page list. Every page has a placeholder sized from its viewport
 * (so the scroll height is right from the start); canvases are rendered lazily by
 * PageView. Tracks the current page, follows navigation requests and keeps the reading
 * position when the zoom changes.
 */
export function Viewer({
  session,
  preview = null,
}: {
  session: DocumentSession;
  /** Engine-rendered preview of committed edits (see use-preview.ts). */
  preview?: PreviewController | null;
}) {
  const pages = useEditorStore((s) => s.document?.pages ?? NO_PAGES);
  const engineReady = useEditorStore((s) => s.document?.engine.status === 'ready');
  const documentReason = useEditorStore((s) => {
    const availability = selectEditingAvailability(s);
    return availability.editable ? null : availability.reason;
  });
  const zoom = useEditorStore((s) => s.zoom);
  const fitMode = useEditorStore((s) => s.fitMode);
  const navigation = useEditorStore((s) => s.navigation);
  // State (for the IntersectionObserver root of the pages) and a ref (for scrolling).
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const attachScroll = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);
  const dpr = useDevicePixelRatio();
  useEffect(() => installTestHooks(session), [session]);

  const offsets = useMemo(() => pageOffsets(pages, zoom), [pages, zoom]);
  const heights = useMemo(() => pages.map((p) => cssPageSize(p, zoom).height), [pages, zoom]);
  const layout = useRef({ offsets, heights });
  const anchor = useRef<ScrollAnchor>({ page: 0, fraction: 0, centerX: 0.5 });
  const pendingNavigation = useRef<number | null>(null);
  const renderedZoom = useRef(zoom);
  const frame = useRef(0);

  useLayoutEffect(() => {
    layout.current = { offsets, heights };
  }, [offsets, heights]);

  // Fit width / fit page follow the container size.
  useEffect(() => {
    if (!scrollEl || fitMode === 'none' || pages.length === 0) return;
    const compute = () => {
      const { clientWidth, clientHeight } = scrollEl;
      if (clientWidth === 0 || clientHeight === 0) return;
      const state = editorStore.getState();
      const page = pages[state.currentPage] ?? pages[0];
      if (!page) return;
      state.applyFitZoom(
        fitMode === 'width'
          ? fitWidthZoom(pages, clientWidth)
          : fitPageZoom(page, clientWidth, clientHeight),
      );
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl, fitMode, pages]);

  // Keep the reading position when the zoom changes.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || renderedZoom.current === zoom) return;
    renderedZoom.current = zoom;
    const { page, fraction, centerX } = anchor.current;
    const top = offsets[page] ?? 0;
    el.scrollTop = top + fraction * ((heights[page] ?? 0) + PAGE_GAP);
    el.scrollLeft = centerX * el.scrollWidth - el.clientWidth / 2;
  }, [zoom, offsets, heights]);

  // Scroll to the page requested by goToPage().
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !navigation) return;
    pendingNavigation.current = navigation.pageIndex;
    const top = Math.max(0, (layout.current.offsets[navigation.pageIndex] ?? 0) - PAGE_GAP / 2);
    el.scrollTo({ top, behavior: 'auto' });
  }, [scrollEl, navigation]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const { offsets: o, heights: h } = layout.current;
      const top = el.scrollTop;
      const bottom = top + el.clientHeight;
      const topPage = pageIndexAt(o, top);
      anchor.current = {
        page: topPage,
        fraction: (top - (o[topPage] ?? 0)) / ((h[topPage] ?? 0) + PAGE_GAP || 1),
        centerX: el.scrollWidth > 0 ? (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth : 0.5,
      };
      const target = pendingNavigation.current;
      if (target !== null && isPageVisible(o, h, target, top, bottom)) {
        editorStore.getState().setCurrentPage(target);
        return;
      }
      pendingNavigation.current = null;
      editorStore.getState().setCurrentPage(mostVisiblePage(o, h, top, bottom));
    });
  };

  return (
    <div
      ref={attachScroll}
      onScroll={onScroll}
      data-testid="viewer"
      tabIndex={-1}
      className="h-full overflow-auto bg-neutral-200/70 outline-none"
    >
      <div
        className="flex w-fit min-w-full flex-col items-center"
        style={{ padding: `${PAGE_GAP}px ${WORKSPACE_PADDING}px`, gap: PAGE_GAP }}
      >
        {pages.map((page, index) => (
          <PageView
            key={index}
            session={session}
            pageIndex={index}
            size={page}
            zoom={zoom}
            devicePixelRatio={dpr}
            scrollRoot={scrollEl}
            engineReady={engineReady}
            documentReason={documentReason}
            preview={preview}
          />
        ))}
      </div>
    </div>
  );
}
