import { memo, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react';
import { pageViewport, viewportToPdfPoint, type ViewportGeometry } from '@/lib/geometry/viewport';
import type { EngineDocument, PageInfo, PageTextModel } from '@/lib/pdf/engine/types';
import { cn } from '@/lib/utils';
import {
  editorStore,
  opSelectionLabel,
  useEditorStore,
  type EditDraft,
  type SelectedText,
  type TextSelection,
} from '@/stores/editor-store';
import { openEditorForSelection, startAddText } from './edit-commands';
import { approximateMetrics, boundsOf, elementQuad } from './edit-geometry';
import { claimedSpans, effectiveStyle, spansOverlap, textBaseOf } from './edit-ops';
import { ElementFrame } from './ElementFrame';
import { InlineEditor } from './InlineEditor';
import {
  blockedReason,
  buildOverlayUnits,
  hitTest,
  selectionLabel,
  unitCssBox,
  unitsOf,
  type OverlayUnit,
} from './text-units';
import type { OpElement } from './use-op-elements';

export interface TextOverlayProps {
  pageIndex: number;
  /** The engine's text model (null while loading or when the engine is unavailable). */
  model: PageTextModel | null;
  /** Page geometry from the engine (null when the engine is unavailable). */
  pageInfo: PageInfo | null;
  zoom: number;
  /** Why the whole document cannot be edited (password, engine failure), or null. */
  documentReason: string | null;
  /** Edited and added text on this page (selectable, editable, movable). */
  elements?: OpElement[];
  /** Engine for the editor's font checks (null: no checks). */
  engine?: EngineDocument | null;
}

const NO_UNITS: OverlayUnit[] = [];
const NO_ELEMENTS: OpElement[] = [];

/** Hit-testable item: an original unit or an edited / added text element. */
type OverlayItem = OverlayUnit & { element?: OpElement };

/**
 * Interaction layer above the page canvas. It draws only the hover and selection boxes;
 * all pointer input goes through one handler that hit-tests the units of the current
 * granularity in PDF user space. Wheel events are not handled, so scrolling is unaffected.
 */
export const TextOverlay = memo(function TextOverlay({
  pageIndex,
  model,
  pageInfo,
  zoom,
  documentReason,
  elements = NO_ELEMENTS,
  engine = null,
}: TextOverlayProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const granularity = useEditorStore((s) => s.granularity);
  const ops = useEditorStore((s) => s.ops);
  const tool = useEditorStore((s) => s.tool);
  const draft = useEditorStore((s) => (s.draft?.pageIndex === pageIndex ? s.draft : null));
  const selection = useEditorStore((s) =>
    s.selection?.pageIndex === pageIndex ? s.selection : null,
  );
  const hover = useEditorStore((s) => (s.hover?.pageIndex === pageIndex ? s.hover : null));
  const notice = useEditorStore((s) => (s.notice?.pageIndex === pageIndex ? s.notice : null));
  const editing = useEditorStore((s) => s.mode === 'edit');

  const viewport = useMemo(
    () => (pageInfo ? pageViewport(pageInfo, zoom) : null),
    [pageInfo, zoom],
  );
  const allUnits = useMemo(
    () => (model ? buildOverlayUnits(model, granularity) : NO_UNITS),
    [model, granularity],
  );
  // Original units whose glyphs are replaced or deleted by an op are not selectable any
  // more; the op's own element is selected instead.
  const units = useMemo(() => {
    const claimed = claimedSpans(ops, pageIndex);
    if (!model || claimed.length === 0) return allUnits;
    const hidden = new Set(
      unitsOf(model, granularity)
        .filter((u) => spansOverlap(u.spans, claimed))
        .map((u) => u.id),
    );
    return allUnits.filter((u) => !hidden.has(u.id));
  }, [allUnits, ops, pageIndex, model, granularity]);
  const items = useMemo<OverlayItem[]>(() => {
    const extra = elements.map((element, i): OverlayItem => {
      const [a, b, , d] = element.quad;
      return {
        id: element.op.id,
        kind: granularity,
        text: element.op.text,
        bbox: boundsOf(element.quad),
        quad: element.quad,
        angle: element.angle,
        area: Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(d.x - a.x, d.y - a.y),
        order: allUnits.length + i,
        editable: true,
        fontLabel: '',
        element,
      };
    });
    return extra.length === 0 ? units : [...units, ...extra];
  }, [units, elements, allUnits.length, granularity]);
  const byId = useMemo(() => new Map(items.map((u) => [u.id, u])), [items]);
  const pageEditable = model?.editable ?? true;

  const reasonFor = (unit: OverlayUnit | null) => blockedReason(unit, pageEditable, documentReason);

  /** The pointer position in PDF user space (inverse viewport transform). */
  const pointOf = (event: PointerEvent | MouseEvent) => {
    if (!viewport) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return viewportToPdfPoint(viewport, {
      x: ((event.clientX - rect.left) * viewport.width) / rect.width,
      y: ((event.clientY - rect.top) * viewport.height) / rect.height,
    });
  };

  /** The unit or element under the pointer. */
  const locate = (event: PointerEvent | MouseEvent): OverlayItem | null => {
    if (items.length === 0) return null;
    const point = pointOf(event);
    return point ? hitTest(items, point) : null;
  };

  const selectionOf = (item: OverlayItem): TextSelection => {
    const element = item.element;
    if (element) {
      const info: SelectedText = {
        text: element.op.text,
        spans: element.op.kind === 'replace' ? element.op.target : null,
        base: element.base,
      };
      return {
        pageIndex,
        unitId: item.id,
        granularity,
        label: opSelectionLabel(element.op),
        opId: element.op.id,
        element: info,
      };
    }
    const unit = model ? unitsOf(model, granularity).find((u) => u.id === item.id) : undefined;
    return {
      pageIndex,
      unitId: item.id,
      granularity,
      label: selectionLabel(item),
      element: unit
        ? { text: unit.text, spans: unit.spans, base: model ? textBaseOf(model, unit.spans) : null }
        : undefined,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = editorStore.getState();
    if (state.tool === 'add' || state.draft || state.gesture) {
      if (state.hover) state.setHover(null);
      return;
    }
    const unit = locate(event);
    editorStore
      .getState()
      .setHover(unit ? { pageIndex, unitId: unit.id, editable: reasonFor(unit) === null } : null);
  };

  const onPointerLeave = () => {
    const state = editorStore.getState();
    if (state.hover?.pageIndex === pageIndex) state.setHover(null);
  };

  const onClick = (event: MouseEvent<HTMLDivElement>, edit: boolean) => {
    const state = editorStore.getState();
    // While the editor is open (e.g. a commit was blocked) page clicks do nothing.
    if (state.draft || state.gesture) return;
    if (event.target !== event.currentTarget && !(event.target instanceof HTMLDivElement)) return;
    if (state.tool === 'add') {
      if (edit) return;
      const reason = blockedReason(null, pageEditable, documentReason);
      const point = pointOf(event);
      if (reason) state.showNotice({ pageIndex, unitId: null, message: reason });
      else if (point && pageInfo) startAddText(editorStore, pageIndex, point, pageInfo.rotate);
      return;
    }
    const unit = locate(event);
    const reason = unit?.element ? null : reasonFor(unit);
    if (!unit) {
      if (reason) state.showNotice({ pageIndex, unitId: null, message: reason });
      else state.clearSelection();
      return;
    }
    if (reason) state.showNotice({ pageIndex, unitId: unit.id, message: reason });
    else if (edit || state.tool === 'edit') openEditorForSelection(editorStore, selectionOf(unit));
    else state.selectUnit(selectionOf(unit));
  };

  const hoverUnit = hover ? byId.get(hover.unitId) : undefined;
  const selectedUnit = selection ? byId.get(selection.unitId) : undefined;
  const noticeUnit = notice?.unitId ? byId.get(notice.unitId) : undefined;
  const selectedOp = selectedUnit?.element?.op ?? null;
  const showFrame =
    viewport !== null &&
    pageInfo !== null &&
    selectedUnit !== undefined &&
    selection !== null &&
    !draft &&
    tool !== 'add' &&
    documentReason === null;

  return (
    <div
      ref={layerRef}
      data-testid="text-overlay"
      data-page-index={pageIndex}
      data-unit-count={units.length}
      data-element-count={elements.length}
      data-granularity={granularity}
      data-tool={tool}
      className={cn(
        'absolute inset-0 select-none',
        tool === 'add'
          ? 'cursor-crosshair'
          : hover && (hover.editable ? 'cursor-text' : 'cursor-not-allowed'),
      )}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      onClick={(event) => onClick(event, false)}
      onDoubleClick={(event) => onClick(event, true)}
    >
      {viewport && hoverUnit && hoverUnit.id !== selectedUnit?.id && (
        <UnitBox
          testId="hover-box"
          unit={hoverUnit}
          viewport={viewport}
          variant={hover?.editable ? 'hover' : 'blocked'}
        />
      )}
      {viewport && selectedUnit && (
        <UnitBox
          testId="selection-box"
          unit={selectedUnit}
          viewport={viewport}
          variant={editing ? 'editing' : 'selected'}
          opId={selectedOp?.id}
        />
      )}
      {showFrame && selectedUnit && (
        <ElementFrame
          pageIndex={pageIndex}
          quad={selectedUnit.quad}
          angle={selectedUnit.angle}
          viewport={viewport}
          pageInfo={pageInfo}
          layerRef={layerRef}
          op={selectedOp}
          element={selection.element ?? null}
          width={selectedUnit.element?.metrics.width ?? selectedUnit.bbox.width}
          fontSize={selectedUnit.element?.style.size ?? selection.element?.base?.style.size ?? 12}
        />
      )}
      {viewport && draft && (
        <InlineEditor
          key={draft.op.id}
          draft={draft}
          quad={editorQuad(
            draft,
            byId.get(draft.committed?.id ?? '') ?? selectedUnit,
            pageInfo?.rotate ?? 0,
          )}
          viewport={viewport}
          zoom={zoom}
          engine={engine}
        />
      )}
      {notice && (
        <NoticePopover
          message={notice.message}
          anchor={viewport && noticeUnit ? unitCssBox(noticeUnit, viewport).bounds : null}
          pageWidth={viewport?.width ?? 0}
          pageHeight={viewport?.height ?? 0}
        />
      )}
    </div>
  );
});

const VARIANT_CLASS = {
  hover: 'bg-sky-400/15 ring-1 ring-sky-500/70',
  blocked:
    'ring-1 ring-neutral-500/70 bg-[repeating-linear-gradient(135deg,rgb(115_115_115/0.28)_0_3px,transparent_3px_7px)]',
  selected: 'bg-sky-400/20 ring-2 ring-sky-600',
  editing: 'bg-amber-300/15 ring-2 ring-amber-500',
} as const;

/** Where the editor opens: the edited element, the original unit, or the new text box. */
function editorQuad(draft: EditDraft, anchor: OverlayItem | undefined, pageRotate: number) {
  if (anchor && (anchor.element || draft.op.kind === 'replace')) return anchor.quad;
  const style = effectiveStyle(draft.op, draft.base?.style ?? null);
  const origin = draft.op.kind === 'add' ? draft.op.origin : (draft.base?.origin ?? { x: 0, y: 0 });
  const angle = draft.op.kind === 'add' ? pageRotate : (draft.base?.angle ?? 0);
  return elementQuad(origin, angle, approximateMetrics(draft.op.text, style.size));
}

function UnitBox({
  testId,
  unit,
  viewport,
  variant,
  opId,
}: {
  testId: string;
  unit: OverlayUnit;
  viewport: ViewportGeometry;
  variant: keyof typeof VARIANT_CLASS;
  opId?: string | undefined;
}) {
  const box = unitCssBox(unit, viewport);
  const { bbox } = unit;
  return (
    <div
      data-testid={testId}
      data-unit-id={unit.id}
      data-op-id={opId}
      data-kind={unit.kind}
      data-editable={variant === 'blocked' ? 'false' : 'true'}
      data-editing={variant === 'editing' ? 'true' : undefined}
      data-pdf-bbox={[bbox.x, bbox.y, bbox.width, bbox.height].join(',')}
      aria-hidden="true"
      className={cn('pointer-events-none absolute rounded-[1px]', VARIANT_CLASS[variant])}
      style={{
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        transform: box.rotation === 0 ? undefined : `rotate(${box.rotation}deg)`,
        transformOrigin: '0 0',
      }}
    />
  );
}

const POPOVER_WIDTH = 288;
const POPOVER_GAP = 6;

function NoticePopover({
  message,
  anchor,
  pageWidth,
  pageHeight,
}: {
  message: string;
  anchor: { x: number; y: number; width: number; height: number } | null;
  pageWidth: number;
  pageHeight: number;
}) {
  // Page-level notices (no unit) are shown in the status bar only.
  if (!anchor) return null;
  const left = Math.max(0, Math.min(anchor.x, pageWidth - POPOVER_WIDTH));
  const below = anchor.y + anchor.height + POPOVER_GAP;
  const placeAbove = below + 72 > pageHeight && anchor.y > 72;
  return (
    <div
      data-testid="unsupported-popover"
      className="pointer-events-none absolute z-10 rounded-md border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-800 shadow-lg"
      style={{
        left,
        width: POPOVER_WIDTH,
        ...(placeAbove
          ? { bottom: pageHeight - anchor.y + POPOVER_GAP }
          : { top: Math.min(below, pageHeight) }),
      }}
    >
      <p className="font-semibold">This text can’t be edited</p>
      <p className="mt-0.5 text-neutral-600">{message}</p>
    </div>
  );
}
