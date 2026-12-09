/**
 * Editing commands shared by the overlay, the toolbar and the keyboard shortcuts. They
 * work on the store only: the selection carries the unit's text, glyph spans and base
 * style, so no engine round trip is needed to build an operation.
 */
import type { StoreApi } from 'zustand/vanilla';
import type { Point } from '@/lib/geometry/matrix';
import type { TextStyle } from '@/lib/pdf/engine/types';
import { opSelectionLabel, type EditorStore, type TextSelection } from '@/stores/editor-store';
import { originForClick } from './edit-geometry';
import {
  buildAddOp,
  buildReplaceOp,
  effectiveStyle,
  isTextOp,
  upsertOp,
  type TextBox,
  type TextOp,
} from './edit-ops';

type Store = StoreApi<EditorStore>;

/** The committed text op behind the selection, if the selection is an op. */
export function selectedTextOp(state: EditorStore): TextOp | null {
  const id = state.selection?.opId;
  if (!id) return null;
  const op = state.ops.find((o) => o.id === id);
  return op && isTextOp(op) ? op : null;
}

/**
 * Opens the inline editor on the selection (double-click, Edit tool click, Enter).
 * Returns false when the selection cannot be edited.
 */
export function openEditorForSelection(store: Store, selection?: TextSelection): boolean {
  const state = store.getState();
  const sel = selection ?? state.selection;
  if (!sel || state.gesture) return false;
  if (sel.opId) {
    const op = state.ops.find((o) => o.id === sel.opId);
    if (!op || !isTextOp(op)) return false;
    state.beginEdit(sel);
    store.getState().openDraft({
      pageIndex: sel.pageIndex,
      op,
      committed: op,
      originalText: null,
      base: sel.element?.base ?? null,
    });
    return true;
  }
  const element = sel.element;
  if (!element?.spans || element.spans.length === 0) return false;
  state.beginEdit(sel);
  const id = store.getState().nextOpId();
  store.getState().openDraft({
    pageIndex: sel.pageIndex,
    op: buildReplaceOp(id, sel.pageIndex, element.spans, element.text),
    committed: null,
    originalText: element.text,
    base: element.base,
  });
  return true;
}

/**
 * Add-text tool: opens the editor for a new text box whose top-left corner is `point`
 * (PDF user space); `angle` is the page /Rotate so the text reads upright.
 */
export function startAddText(store: Store, pageIndex: number, point: Point, angle: number): void {
  const state = store.getState();
  if (state.gesture) return;
  const style = state.textStyle;
  const id = state.nextOpId();
  store.setState({ selection: null, hover: null, notice: null });
  store.getState().openDraft({
    pageIndex,
    op: buildAddOp(id, pageIndex, '', style, originForClick(point, angle, style.size)),
    committed: null,
    originalText: null,
    base: null,
  });
}

/** The style the formatting controls show (editor, selected element, or new-text style). */
export function currentStyle(state: EditorStore): {
  style: TextStyle;
  /** True when "Original" is a valid family (the text replaces original text). */
  hasOriginal: boolean;
  target: 'draft' | 'op' | 'unit' | 'default';
} {
  if (state.draft) {
    const base = state.draft.base?.style ?? null;
    return {
      style: effectiveStyle(state.draft.op, base),
      hasOriginal: state.draft.op.kind === 'replace',
      target: 'draft',
    };
  }
  const op = selectedTextOp(state);
  if (op) {
    return {
      style: effectiveStyle(op, state.selection?.element?.base?.style ?? null),
      hasOriginal: op.kind === 'replace',
      target: 'op',
    };
  }
  const base = state.selection?.element?.base;
  if (state.selection && !state.selection.opId && base) {
    return { style: base.style, hasOriginal: true, target: 'unit' };
  }
  return { style: state.textStyle, hasOriginal: false, target: 'default' };
}

/**
 * Formatting change: the open editor's draft (part of its session), the selected text op
 * (one history entry), the selected original text (a replace op with the same text, one
 * entry), or the style for new text.
 */
export function applyFormatting(store: Store, patch: Partial<TextStyle>): void {
  const state = store.getState();
  if (state.draft) {
    state.updateDraft({ style: patch });
    return;
  }
  const op = selectedTextOp(state);
  if (op) {
    state.applyStyleToOp(op.id, patch);
    return;
  }
  const sel = state.selection;
  if (sel && !sel.opId && sel.element?.spans && sel.element.spans.length > 0) {
    const id = state.nextOpId();
    const next = buildReplaceOp(id, sel.pageIndex, sel.element.spans, sel.element.text, {
      style: patch,
    });
    store.getState().commitOps(upsertOp(store.getState().ops, next));
    store.getState().selectUnit({
      ...sel,
      unitId: id,
      opId: id,
      label: opSelectionLabel(next),
    });
    return;
  }
  state.setTextStyle(patch);
}

/** Wrap toggle: the editor draft or the selected text op (one history entry). */
export function setWrap(store: Store, wrap: boolean, currentWidth: number): void {
  const state = store.getState();
  const target = state.draft?.op ?? selectedTextOp(state);
  if (!target) return;
  const box: TextBox = { width: target.box?.width ?? Math.max(1, currentWidth), wrap };
  if (state.draft) {
    state.updateDraft({ box });
    return;
  }
  state.commitOps(upsertOp(state.ops, { ...target, box }));
}
