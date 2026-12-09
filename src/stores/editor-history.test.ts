import { describe, expect, it } from 'vitest';
import { buildAddOp, buildReplaceOp, upsertOp, type TextBase } from '@/features/editor/edit-ops';
import type { EditOperation, GlyphSpan, TextStyle } from '@/lib/pdf/engine/types';
import {
  createEditorStore,
  selectCanRedo,
  selectCanUndo,
  type TextSelection,
} from './editor-store';

const META = {
  id: 'doc-1',
  fileName: 'a.pdf',
  fileSize: 1000,
  pageCount: 1,
  pages: [{ width: 612, height: 792, rotate: 0 }],
  passwordProtected: false,
};

const STYLE: TextStyle = {
  family: 'original',
  bold: false,
  italic: false,
  size: 12,
  color: { r: 0, g: 0, b: 0 },
};
const BASE: TextBase = { origin: { x: 72, y: 700 }, angle: 0, style: STYLE, fontName: 'Helvetica' };
const SPANS: GlyphSpan[] = [{ runId: 'p0:c:o9', start: 0, end: 13 }];

const UNIT: TextSelection = {
  pageIndex: 0,
  unitId: 'p0:c:o9:l0',
  granularity: 'line',
  label: 'Line selected · Helvetica 12pt',
  element: { text: 'Editable line', spans: SPANS, base: BASE },
};

function loaded() {
  const store = createEditorStore();
  store.getState().documentLoaded(META);
  return store;
}

/** Opens the editor on the original unit like a double-click does. */
function openOnUnit(store: ReturnType<typeof loaded>) {
  store.getState().beginEdit(UNIT);
  const id = store.getState().nextOpId();
  store.getState().openDraft({
    pageIndex: 0,
    op: buildReplaceOp(id, 0, SPANS, 'Editable line'),
    committed: null,
    originalText: 'Editable line',
    base: BASE,
  });
  return id;
}

/** True when any value reachable from `value` is binary data (PDF bytes). */
function containsBytes(value: unknown, seen = new Set<unknown>()): boolean {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return true;
  if (typeof value !== 'object' || value === null || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((v) => containsBytes(v, seen));
}

describe('editor store: edit sessions', () => {
  it('one editor session (typing and formatting) is one history entry', () => {
    const store = loaded();
    const id = openOnUnit(store);
    const s = () => store.getState();
    s().updateDraft({ text: 'Edit' });
    s().updateDraft({ text: 'Edited' });
    s().updateDraft({ style: { bold: true } });
    s().updateDraft({ style: { size: 14 } });
    expect(s().ops).toEqual([]);
    expect(s().history.past).toHaveLength(0);

    expect(s().commitDraft()).toBe(true);
    expect(s().ops).toEqual([
      {
        kind: 'replace',
        id,
        pageIndex: 0,
        target: SPANS,
        text: 'Edited',
        style: { bold: true, size: 14 },
      },
    ]);
    expect(s().history.past).toEqual([[]]);
    expect(s()).toMatchObject({ mode: 'select', draft: null, dirty: true });
    expect(s().selection).toMatchObject({ opId: id, unitId: id, label: 'Edited text' });

    s().undo();
    expect(s().ops).toEqual([]);
    expect(s().dirty).toBe(false);
  });

  it('unchanged text gives no op; cancel discards the draft and keeps the selection', () => {
    const store = loaded();
    openOnUnit(store);
    store.getState().commitDraft();
    expect(store.getState().ops).toEqual([]);
    expect(selectCanUndo(store.getState())).toBe(false);

    openOnUnit(store);
    store.getState().updateDraft({ text: 'Changed' });
    store.getState().cancelDraft();
    expect(store.getState()).toMatchObject({ ops: [], draft: null, mode: 'select' });
    expect(store.getState().selection?.unitId).toBe(UNIT.unitId);
  });

  it('editing a committed op modifies it in place (same id), not a second op', () => {
    const store = loaded();
    const id = openOnUnit(store);
    store.getState().updateDraft({ text: 'First' });
    store.getState().commitDraft();
    const committed = store.getState().ops[0];
    if (committed?.kind !== 'replace') throw new Error('expected a replace op');
    store.getState().openDraft({
      pageIndex: 0,
      op: committed,
      committed,
      originalText: null,
      base: BASE,
    });
    store.getState().updateDraft({ text: 'Second' });
    store.getState().commitDraft();
    expect(store.getState().ops).toHaveLength(1);
    expect(store.getState().ops[0]).toMatchObject({ id, text: 'Second' });
    expect(store.getState().history.past).toHaveLength(2);
  });

  it('an emptied replacement becomes a delete op; emptied added text is removed', () => {
    const store = loaded();
    const id = openOnUnit(store);
    store.getState().updateDraft({ text: '' });
    store.getState().commitDraft();
    expect(store.getState().ops).toEqual([{ kind: 'delete', id, pageIndex: 0, target: SPANS }]);

    const add = buildAddOp('op-9', 0, 'Note', STYLE, { x: 10, y: 10 });
    store.getState().commitOps([...store.getState().ops, add]);
    store
      .getState()
      .openDraft({ pageIndex: 0, op: add, committed: add, originalText: null, base: null });
    store.getState().updateDraft({ text: '  ' });
    store.getState().commitDraft();
    expect(store.getState().ops.map((o) => o.id)).toEqual([id]);
  });

  it('new empty added text adds nothing', () => {
    const store = loaded();
    const add = buildAddOp(store.getState().nextOpId(), 0, '', STYLE, { x: 10, y: 10 });
    store
      .getState()
      .openDraft({ pageIndex: 0, op: add, committed: null, originalText: null, base: null });
    store.getState().commitDraft();
    expect(store.getState().ops).toEqual([]);
    expect(store.getState().selection).toBeNull();
  });

  it('a draft with an error is not committed', () => {
    const store = loaded();
    openOnUnit(store);
    store.getState().updateDraft({ text: 'X 漢' });
    store.getState().setDraftStatus({ error: 'No font', notice: null });
    expect(store.getState().commitDraft()).toBe(false);
    expect(store.getState().draft).not.toBeNull();
    expect(store.getState().ops).toEqual([]);
  });
});

describe('editor store: undo / redo for every kind of change', () => {
  const replace = buildReplaceOp('op-1', 0, SPANS, 'New');
  const add = buildAddOp('op-2', 0, 'Added', STYLE, { x: 100, y: 100 });

  it('replace, delete, add, formatting, reposition and resize each undo and redo', () => {
    const store = loaded();
    const s = () => store.getState();
    const steps: EditOperation[][] = [];
    const commit = (ops: EditOperation[]) => {
      s().commitOps(ops);
      steps.push(s().ops);
    };
    commit([replace]); // replace
    commit([{ kind: 'delete', id: 'op-1', pageIndex: 0, target: SPANS }]); // delete
    commit([...s().ops, add]); // add
    s().selectUnit({ ...UNIT, unitId: 'op-2', opId: 'op-2' });
    s().applyStyleToOp('op-2', { bold: true, color: { r: 1, g: 0, b: 0 } }); // formatting
    steps.push(s().ops);
    s().beginGesture(); // reposition (one gesture, many moves)
    for (let i = 1; i <= 5; i++)
      s().updateGesture(
        upsertOp(s().ops, {
          ...add,
          style: { ...add.style, bold: true, color: { r: 1, g: 0, b: 0 } },
          origin: { x: 100 + i, y: 100 },
        }),
      );
    s().endGesture();
    steps.push(s().ops);
    s().beginGesture(); // resize
    const moved = s().ops[1];
    if (moved?.kind !== 'add') throw new Error('expected the add op');
    s().updateGesture(upsertOp(s().ops, { ...moved, box: { width: 50, wrap: true } }));
    s().updateGesture(upsertOp(s().ops, { ...moved, box: { width: 40, wrap: true } }));
    s().endGesture();
    steps.push(s().ops);

    expect(s().history.past).toHaveLength(6);
    expect(s().ops[1]).toMatchObject({
      origin: { x: 105, y: 100 },
      box: { width: 40, wrap: true },
      style: { bold: true, color: { r: 1, g: 0, b: 0 } },
    });

    // Undo walks back through every step, redo walks forward again.
    for (let i = steps.length - 2; i >= 0; i--) {
      s().undo();
      expect(s().ops).toBe(steps[i]);
    }
    s().undo();
    expect(s().ops).toEqual([]);
    expect(selectCanUndo(s())).toBe(false);
    for (const step of steps) {
      s().redo();
      expect(s().ops).toBe(step);
    }
    expect(selectCanRedo(s())).toBe(false);
  });

  it('a new action clears the redo stack', () => {
    const store = loaded();
    store.getState().commitOps([replace]);
    store.getState().commitOps([replace, add]);
    store.getState().undo();
    expect(selectCanRedo(store.getState())).toBe(true);
    store.getState().commitOps([replace, { ...add, id: 'op-3' }]);
    expect(selectCanRedo(store.getState())).toBe(false);
    expect(store.getState().history.future).toEqual([]);
  });

  it('a gesture without a change adds no entry; cancel restores the ops', () => {
    const store = loaded();
    store.getState().commitOps([add]);
    store.getState().beginGesture();
    store.getState().updateGesture([{ ...add, origin: { x: 1, y: 1 } }]);
    store.getState().updateGesture([add]);
    store.getState().endGesture();
    expect(store.getState().history.past).toHaveLength(1);

    store.getState().beginGesture();
    store.getState().updateGesture([{ ...add, origin: { x: 1, y: 1 } }]);
    expect(selectCanUndo(store.getState())).toBe(false); // no undo mid-gesture
    store.getState().cancelGesture();
    expect(store.getState().ops).toEqual([add]);
    expect(store.getState().gesture).toBeNull();
  });

  it('deleteSelection: original text -> delete op, edited text -> delete op, added text -> removed', () => {
    const store = loaded();
    store.getState().selectUnit(UNIT);
    store.getState().deleteSelection();
    expect(store.getState().ops).toEqual([
      { kind: 'delete', id: 'op-1', pageIndex: 0, target: SPANS },
    ]);
    expect(store.getState().selection).toBeNull();

    store.getState().commitOps([replace, add]);
    store.getState().selectUnit({ ...UNIT, unitId: 'op-1', opId: 'op-1' });
    store.getState().deleteSelection();
    expect(store.getState().ops[0]).toEqual({
      kind: 'delete',
      id: 'op-1',
      pageIndex: 0,
      target: SPANS,
    });
    store.getState().selectUnit({ ...UNIT, unitId: 'op-2', opId: 'op-2' });
    store.getState().deleteSelection();
    expect(store.getState().ops.map((o) => o.id)).toEqual(['op-1']);
    expect(store.getState().history.past).toHaveLength(4);
  });
});

describe('editor store: dirty flag and history contents', () => {
  it('dirty follows the ops relative to the last save, and resets on a new document', () => {
    const store = loaded();
    const op = buildReplaceOp('op-1', 0, SPANS, 'x');
    expect(store.getState().dirty).toBe(false);
    store.getState().commitOps([op]);
    expect(store.getState().dirty).toBe(true);
    store.getState().markSaved();
    expect(store.getState().dirty).toBe(false);
    store.getState().undo();
    expect(store.getState().dirty).toBe(true);
    store.getState().redo();
    expect(store.getState().dirty).toBe(false);
    store.getState().documentLoaded({ ...META, id: 'doc-2' });
    expect(store.getState()).toMatchObject({
      ops: [],
      dirty: false,
      history: { past: [], future: [] },
    });
  });

  it('history holds op lists only, never PDF bytes', () => {
    const store = loaded();
    const id = openOnUnit(store);
    store.getState().updateDraft({ text: 'Changed' });
    store.getState().commitDraft();
    store
      .getState()
      .commitOps([...store.getState().ops, buildAddOp('op-5', 0, 'A', STYLE, { x: 1, y: 1 })]);
    store.getState().undo();
    const { history } = store.getState();
    expect(history.past.length + history.future.length).toBe(2);
    expect(containsBytes(history)).toBe(false);
    expect(containsBytes(store.getState())).toBe(false);
    for (const snapshot of [...history.past, ...history.future]) {
      expect(Array.isArray(snapshot)).toBe(true);
      for (const op of snapshot) expect(['replace', 'delete', 'add']).toContain(op.kind);
    }
    expect(history.future[0]?.[0]?.id).toBe(id);
  });

  it('records engine issues by op and the processing status', () => {
    const store = loaded();
    store.getState().setOpIssues([
      { opId: 'op-1', severity: 'warning', code: 'OVERLAP', message: 'overlaps' },
      { opId: 'op-1', severity: 'error', code: 'NO_GLYPH', message: 'no glyph' },
    ]);
    expect(store.getState().opIssues['op-1']).toHaveLength(2);
    store.getState().setProcessing('applying');
    expect(store.getState().processing).toEqual({ status: 'applying', message: null });
  });
});
