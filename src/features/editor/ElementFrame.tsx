import { Move } from 'lucide-react';
import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { Point, Quad } from '@/lib/geometry/matrix';
import { viewportToPdfPoint, type ViewportGeometry } from '@/lib/geometry/viewport';
import type { PageInfo } from '@/lib/pdf/engine/types';
import { editorStore, opSelectionLabel, type SelectedText } from '@/stores/editor-store';
import {
  MIN_BOX_WIDTH_EM,
  boundsOf,
  constrainDelta,
  maxWidthWithinPage,
  pageBox,
  resizedWidth,
} from './edit-geometry';
import { buildReplaceOp, upsertOp, type TextOp } from './edit-ops';
import { unitCssBox } from './text-units';

export interface ElementFrameProps {
  pageIndex: number;
  /** Box of the selected text (PDF user space). */
  quad: Quad;
  angle: number;
  viewport: ViewportGeometry;
  pageInfo: PageInfo;
  /** The overlay element; pointer positions are converted relative to it. */
  layerRef: RefObject<HTMLElement | null>;
  /** The selected text op, or null for original text (which can only be moved). */
  op: TextOp | null;
  /** Original text behind the selection (required to move original text). */
  element: SelectedText | null;
  /** Current width of the text element (start width of a resize). */
  width: number;
  fontSize: number;
}

type Gesture = 'move' | 'resize';

/**
 * Frame around the selected text element with a drag handle (move) and, for edited or
 * added text, a resize handle (box width; the text wraps inside it). Each drag is one
 * history entry; positions stay inside the visible page.
 */
export function ElementFrame({
  pageIndex,
  quad,
  angle,
  viewport,
  pageInfo,
  layerRef,
  op,
  element,
  width,
  fontSize,
}: ElementFrameProps) {
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const box = unitCssBox({ quad }, viewport);
  const canMove = op !== null || (element?.spans?.length ?? 0) > 0;

  const toPdf = (clientX: number, clientY: number): Point | null => {
    const layer = layerRef.current;
    if (!layer) return null;
    const rect = layer.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return viewportToPdfPoint(viewport, {
      x: ((clientX - rect.left) * viewport.width) / rect.width,
      y: ((clientY - rect.top) * viewport.height) / rect.height,
    });
  };

  const start = (kind: Gesture, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startPoint = toPdf(event.clientX, event.clientY);
    const state = editorStore.getState();
    if (!startPoint || state.gesture || state.draft) return;

    // Original text becomes a replace op with the same text when it is first moved.
    let target: TextOp | null = op;
    if (!target) {
      if (!element?.spans || !element.base) return;
      const id = state.nextOpId();
      target = buildReplaceOp(id, pageIndex, element.spans, element.text, {
        origin: element.base.origin,
      });
    }
    const subject: TextOp = target;
    const startOrigin = subject.origin ?? element?.base?.origin ?? null;
    if (!startOrigin) return;
    const page = pageBox(pageInfo);
    const startBounds = boundsOf(quad);
    const startWidth = subject.box?.width ?? width;
    const maxWidth = maxWidthWithinPage(quad, angle, page);
    const minWidth = Math.max(1, fontSize * MIN_BOX_WIDTH_EM);
    const baseOps = state.ops;
    let moved = false;
    state.beginGesture();
    if (!op) {
      // Select the new op right away so the frame follows it during the drag.
      editorStore.getState().updateGesture(upsertOp(baseOps, subject));
      editorStore.getState().selectUnit({
        pageIndex,
        unitId: subject.id,
        granularity: state.granularity,
        label: opSelectionLabel(subject),
        opId: subject.id,
        element: element ?? undefined,
      });
    }

    const onMove = (e: PointerEvent) => {
      const point = toPdf(e.clientX, e.clientY);
      if (!point) return;
      const delta = { x: point.x - startPoint.x, y: point.y - startPoint.y };
      if (Math.hypot(delta.x, delta.y) > 0) moved = true;
      let next: TextOp;
      if (kind === 'move') {
        const d = constrainDelta(startBounds, delta, page);
        next = { ...subject, origin: { x: startOrigin.x + d.x, y: startOrigin.y + d.y } };
      } else {
        const w = resizedWidth(startWidth, delta, angle, { min: minWidth, max: maxWidth });
        next = { ...subject, box: { width: w, wrap: subject.box?.wrap ?? true } };
      }
      editorStore.getState().updateGesture(upsertOp(baseOps, next));
    };
    const stop = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cleanup.current = null;
      const s = editorStore.getState();
      if (commit && moved) s.endGesture();
      else s.cancelGesture();
      // An original unit that was not actually moved stays selected as itself.
      if (!op && !editorStore.getState().ops.some((o) => o.id === subject.id)) {
        editorStore.getState().clearSelection();
      }
    };
    const onUp = () => stop(true);
    const onCancel = () => stop(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    cleanup.current = () => stop(false);
  };

  const swallow = (event: { stopPropagation(): void }) => event.stopPropagation();

  return (
    <div
      data-testid="element-frame"
      data-op-id={op?.id}
      data-pdf-origin={op?.origin ? `${op.origin.x},${op.origin.y}` : undefined}
      data-box-width={op?.box ? String(op.box.width) : undefined}
      data-wrap={op?.box ? String(op.box.wrap) : undefined}
      className="pointer-events-none absolute border border-dashed border-sky-600"
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        transform: box.rotation === 0 ? undefined : `rotate(${box.rotation}deg)`,
        transformOrigin: '0 0',
      }}
    >
      {canMove && (
        <button
          type="button"
          data-testid="drag-handle"
          aria-label="Move text"
          title="Drag to move"
          className="pointer-events-auto absolute -top-6 -left-px flex size-5 cursor-move items-center justify-center rounded-sm bg-sky-600 text-white shadow"
          onPointerDown={(e) => start('move', e)}
          onClick={swallow}
          onDoubleClick={swallow}
        >
          <Move aria-hidden="true" className="size-3.5" />
        </button>
      )}
      {op && (
        <button
          type="button"
          data-testid="resize-handle"
          aria-label="Resize text box"
          title="Drag to change the box width"
          className="pointer-events-auto absolute top-1/2 -right-1.5 h-4 w-3 -translate-y-1/2 cursor-ew-resize rounded-sm border border-sky-700 bg-white shadow"
          onPointerDown={(e) => start('resize', e)}
          onClick={swallow}
          onDoubleClick={swallow}
        />
      )}
    </div>
  );
}
