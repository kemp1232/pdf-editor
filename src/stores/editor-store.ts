/**
 * App state. Holds document metadata and view state only: no PDF bytes, no PDF.js or
 * engine objects (those live in the document session, features/document/session.ts).
 * Chunk C added text selection (granularity, hover, selection, edit intent, notices);
 * chunk D added the edit operations, the inline-editor draft and the undo/redo history.
 *
 * History: `past` / `future` hold snapshots of the operation list (structured
 * EditOperation objects, shared immutably between snapshots), never PDF bytes. One
 * committed editor session is one entry (`commitDraft`); a drag or resize is one entry
 * (`beginGesture` / `updateGesture` / `endGesture`); any new entry clears the redo stack.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import type {
  DocumentInfo,
  Editability,
  EditOperation,
  GlyphSpan,
  OpIssue,
  TextStyle,
} from '@/lib/pdf/engine/types';
import type { DocumentError } from '@/features/document/validate-file';
import {
  clampZoom,
  nextZoomStep,
  previousZoomStep,
  type FitMode,
  type PageSize,
} from '@/features/viewer/zoom';
import type { Granularity } from '@/features/editor/text-units';
import {
  DEFAULT_TEXT_STYLE,
  deletedVersion,
  normalizeText,
  removeOp,
  sameOp,
  upsertOp,
  withStyle,
  type TextBase,
  type TextOp,
} from '@/features/editor/edit-ops';

export type { Granularity };

export type DocumentStatus = 'idle' | 'loading' | 'ready' | 'error';

export type EngineState =
  | { status: 'pending' }
  | { status: 'ready'; info: Pick<DocumentInfo, 'encrypted' | 'signed' | 'editable' | 'warnings'> }
  | { status: 'failed'; reason: string };

export interface PageMeta extends PageSize {
  /** Effective /Rotate of the page as reported by PDF.js. */
  rotate: number;
}

export interface DocumentMeta {
  /** Session id; async results for another id are ignored. */
  id: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  pages: PageMeta[];
  /** True when PDF.js needed a password to open the file. */
  passwordProtected: boolean;
  engine: EngineState;
}

export interface NavigationRequest {
  pageIndex: number;
  seq: number;
}

/** 'select': pick text units; 'edit': the selected unit is being edited (chunk D UI). */
export type InteractionMode = 'select' | 'edit';

export interface TextSelection {
  pageIndex: number;
  /** TextUnit id from the engine's page model, or the op id for edited / added text. */
  unitId: string;
  granularity: Granularity;
  /** Status bar description, e.g. "Line selected · Helvetica 12pt". */
  label: string;
  /** Set when the selection is an edited or added text element (an operation). */
  opId?: string;
  /** Text and original glyphs of the selection (chunk D editing commands). */
  element?: SelectedText;
}

export interface SelectedText {
  text: string;
  /** The original glyphs (unit spans or the op's target); null for added text. */
  spans: GlyphSpan[] | null;
  /** Original position and look (null for added text). */
  base: TextBase | null;
}

/** 'select': click selects; 'edit': click opens the editor; 'add': click adds text. */
export type Tool = 'select' | 'edit' | 'add';

/** The inline editor's working copy; not part of the history until it is committed. */
export interface EditDraft {
  pageIndex: number;
  op: TextOp;
  /** The committed operation being edited, or null for a new edit. */
  committed: TextOp | null;
  /** Text of the original unit for a new replace edit (unchanged text => no op). */
  originalText: string | null;
  base: TextBase | null;
  /** Blocks committing (e.g. characters no font can draw). */
  error: string | null;
  /** Font substitution notice for the current text and style. */
  notice: string | null;
}

export interface EditHistory {
  past: EditOperation[][];
  future: EditOperation[][];
}

export type ProcessingStatus = 'idle' | 'applying' | 'error';

export interface HoverTarget {
  pageIndex: number;
  unitId: string;
  /** False for units that cannot be edited (shown with the unsupported style). */
  editable: boolean;
}

/** Explanation shown after clicking text that cannot be edited. */
export interface SelectionNotice {
  pageIndex: number;
  /** The unit that was clicked, or null for a click on a page that is not editable. */
  unitId: string | null;
  message: string;
}

export interface EditorState {
  status: DocumentStatus;
  /** File name being loaded (status "loading"). */
  loadingFileName: string | null;
  error: DocumentError | null;
  document: DocumentMeta | null;
  /** Zero-based index of the page in view. */
  currentPage: number;
  /** 1 = 100%. */
  zoom: number;
  fitMode: FitMode;
  /** Set by goToPage; the viewer scrolls when `seq` changes. */
  navigation: NavigationRequest | null;
  sidebarOpen: boolean;
  /** Unit size picked by hover and click (default 'line'). */
  granularity: Granularity;
  mode: InteractionMode;
  selection: TextSelection | null;
  hover: HoverTarget | null;
  /** Unit or op the editor is opened on (mode 'edit'). */
  editingTargetId: string | null;
  notice: SelectionNotice | null;
  tool: Tool;
  /** Style for newly added text. */
  textStyle: TextStyle;
  /** Pending edit operations, in order; op ids are stable across edits and history. */
  ops: EditOperation[];
  history: EditHistory;
  /** The op list at the last save (chunk E); `dirty` compares against it. */
  savedOps: EditOperation[];
  dirty: boolean;
  /** Ops list before the current drag / resize gesture (null when no gesture). */
  gesture: { base: EditOperation[] } | null;
  draft: EditDraft | null;
  /** Engine issues of the latest preview, by op id. */
  opIssues: Record<string, OpIssue[]>;
  processing: { status: ProcessingStatus; message: string | null };
  opSeq: number;
}

export interface EditorActions {
  startLoading(fileName: string): void;
  documentLoaded(meta: Omit<DocumentMeta, 'engine'>): void;
  engineReady(id: string, info: DocumentInfo): void;
  engineFailed(id: string, reason: string): void;
  /** Shows `error`; a document that is already open stays open. */
  loadFailed(error: DocumentError): void;
  dismissError(): void;
  closeDocument(): void;
  setCurrentPage(pageIndex: number): void;
  goToPage(pageIndex: number): void;
  setZoom(zoom: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  setFitMode(mode: FitMode): void;
  /** Zoom computed by the viewer for the active fit mode (keeps the mode). */
  applyFitZoom(zoom: number): void;
  toggleSidebar(): void;
  /** Changes the granularity; clears the selection, hover, notice and edit intent. */
  setGranularity(granularity: Granularity): void;
  setHover(hover: HoverTarget | null): void;
  /** Selects an editable unit (leaves edit mode unless it is the unit being edited). */
  selectUnit(selection: TextSelection): void;
  /** Selects the unit and records the intent to edit it (mode 'edit'). */
  beginEdit(selection: TextSelection): void;
  /** Explains why the clicked text cannot be edited; clears the selection. */
  showNotice(notice: SelectionNotice): void;
  /** Escape: clears the selection, the edit intent and any notice. */
  clearSelection(): void;
  setTool(tool: Tool): void;
  setTextStyle(patch: Partial<TextStyle>): void;
  /** A new stable op id ("op-1", "op-2", ...). */
  nextOpId(): string;
  /** Opens the inline editor on a draft (mode 'edit'). */
  openDraft(draft: Omit<EditDraft, 'error' | 'notice'>): void;
  updateDraft(patch: {
    text?: string;
    style?: Partial<TextStyle>;
    box?: TextOp['box'] | null;
  }): void;
  setDraftStatus(status: { error: string | null; notice: string | null }): void;
  /** Closes the editor without changes (the selection stays). */
  cancelDraft(): void;
  /**
   * Commits the editor session as one history entry. Unchanged text gives no entry, an
   * emptied replacement becomes a delete and emptied added text is removed. Returns false
   * when the draft is blocked by an error.
   */
  commitDraft(): boolean;
  /** Replaces the op list as one history entry (no entry when nothing changed). */
  commitOps(next: EditOperation[]): void;
  /** Deletes the selection: a delete op for original text, or the op's text. */
  deleteSelection(): void;
  /** Formatting change on a committed text op (one history entry). */
  applyStyleToOp(opId: string, patch: Partial<TextStyle>): void;
  beginGesture(): void;
  /** Live op list during a gesture (no history entry). */
  updateGesture(next: EditOperation[]): void;
  /** Ends the gesture: one history entry if anything changed. */
  endGesture(): void;
  /** Restores the op list from before the gesture. */
  cancelGesture(): void;
  undo(): void;
  redo(): void;
  setOpIssues(issues: OpIssue[]): void;
  setProcessing(status: ProcessingStatus, message?: string | null): void;
  /**
   * Records `ops` (default: the current ops) as saved by an export; `dirty` stays true
   * when the op list changed since those ops were exported.
   */
  markSaved(ops?: EditOperation[]): void;
}

export type EditorStore = EditorState & EditorActions;

export const initialEditorState: EditorState = {
  status: 'idle',
  loadingFileName: null,
  error: null,
  document: null,
  currentPage: 0,
  zoom: 1,
  fitMode: 'none',
  navigation: null,
  sidebarOpen: true,
  granularity: 'line',
  mode: 'select',
  selection: null,
  hover: null,
  editingTargetId: null,
  notice: null,
  tool: 'select',
  textStyle: DEFAULT_TEXT_STYLE,
  ops: [],
  history: { past: [], future: [] },
  savedOps: [],
  dirty: false,
  gesture: null,
  draft: null,
  opIssues: {},
  processing: { status: 'idle', message: null },
  opSeq: 0,
};

/** Selection state reset on document change (the granularity is a user preference). */
const NO_SELECTION = {
  mode: 'select',
  selection: null,
  hover: null,
  editingTargetId: null,
  notice: null,
  draft: null,
} as const satisfies Partial<EditorState>;

/** Edit state of a newly opened (or closed) document. */
const NO_EDITS = {
  tool: 'select',
  ops: [],
  history: { past: [], future: [] },
  savedOps: [],
  dirty: false,
  gesture: null,
  opIssues: {},
  processing: { status: 'idle', message: null },
} as const satisfies Partial<EditorState>;

function sameOps(a: readonly EditOperation[], b: readonly EditOperation[]): boolean {
  return a === b || (a.length === b.length && a.every((op, i) => sameOp(op, b[i] ?? null)));
}

/** Selection label of an edited / added text element. */
export function opSelectionLabel(op: TextOp): string {
  return op.kind === 'add' ? 'Added text' : 'Edited text';
}

function sameHover(a: HoverTarget | null, b: HoverTarget | null): boolean {
  if (a === null || b === null) return a === b;
  return a.pageIndex === b.pageIndex && a.unitId === b.unitId && a.editable === b.editable;
}

function clampPage(state: EditorState, pageIndex: number): number {
  const count = state.document?.pageCount ?? 0;
  if (count === 0 || !Number.isFinite(pageIndex)) return 0;
  return Math.min(count - 1, Math.max(0, Math.trunc(pageIndex)));
}

export function createEditorStore(initial: Partial<EditorState> = {}): StoreApi<EditorStore> {
  return createStore<EditorStore>()((set, get) => ({
    ...initialEditorState,
    ...initial,

    startLoading: (fileName) => set({ status: 'loading', loadingFileName: fileName, error: null }),

    documentLoaded: (meta) =>
      set({
        status: 'ready',
        loadingFileName: null,
        error: null,
        document: { ...meta, engine: { status: 'pending' } },
        currentPage: 0,
        navigation: null,
        ...NO_SELECTION,
        ...NO_EDITS,
      }),

    engineReady: (id, info) => {
      const doc = get().document;
      if (!doc || doc.id !== id) return;
      const { encrypted, signed, editable, warnings } = info;
      set({
        document: {
          ...doc,
          engine: {
            status: 'ready',
            info: { encrypted, signed, editable, warnings: [...warnings] },
          },
        },
      });
    },

    engineFailed: (id, reason) => {
      const doc = get().document;
      if (!doc || doc.id !== id) return;
      set({ document: { ...doc, engine: { status: 'failed', reason } } });
    },

    // A failed upload keeps the document that is already open (if any).
    loadFailed: (error) =>
      set({ status: get().document ? 'ready' : 'error', loadingFileName: null, error }),

    dismissError: () => {
      const { status, document } = get();
      set({ error: null, status: status === 'error' ? (document ? 'ready' : 'idle') : status });
    },

    closeDocument: () =>
      set({
        status: 'idle',
        loadingFileName: null,
        error: null,
        document: null,
        currentPage: 0,
        navigation: null,
        ...NO_SELECTION,
        ...NO_EDITS,
      }),

    setCurrentPage: (pageIndex) => {
      const next = clampPage(get(), pageIndex);
      if (next !== get().currentPage) set({ currentPage: next });
    },

    goToPage: (pageIndex) => {
      const state = get();
      const next = clampPage(state, pageIndex);
      set({
        currentPage: next,
        navigation: { pageIndex: next, seq: (state.navigation?.seq ?? 0) + 1 },
      });
    },

    setZoom: (zoom) => set({ zoom: clampZoom(zoom), fitMode: 'none' }),
    zoomIn: () => set({ zoom: nextZoomStep(get().zoom), fitMode: 'none' }),
    zoomOut: () => set({ zoom: previousZoomStep(get().zoom), fitMode: 'none' }),
    resetZoom: () => set({ zoom: 1, fitMode: 'none' }),
    setFitMode: (mode) => set({ fitMode: mode }),
    applyFitZoom: (zoom) => set({ zoom: clampZoom(zoom) }),
    toggleSidebar: () => set({ sidebarOpen: !get().sidebarOpen }),

    setGranularity: (granularity) => {
      if (granularity === get().granularity) return;
      set({ granularity, ...NO_SELECTION });
    },

    setHover: (hover) => {
      if (!sameHover(get().hover, hover)) set({ hover });
    },

    selectUnit: (selection) => {
      const { mode, editingTargetId } = get();
      const keepEditing =
        mode === 'edit' && editingTargetId === selection.unitId && get().selection !== null;
      set({
        selection: { ...selection },
        notice: null,
        mode: keepEditing ? 'edit' : 'select',
        editingTargetId: keepEditing ? editingTargetId : null,
        ...(keepEditing ? {} : { draft: null }),
      });
    },

    beginEdit: (selection) =>
      set({
        selection: { ...selection },
        notice: null,
        mode: 'edit',
        editingTargetId: selection.unitId,
        draft: null,
      }),

    showNotice: (notice) =>
      set({
        notice: { ...notice },
        selection: null,
        mode: 'select',
        editingTargetId: null,
        draft: null,
      }),

    clearSelection: () => {
      const { selection, notice, mode, draft } = get();
      if (selection === null && notice === null && mode === 'select' && draft === null) return;
      set({ selection: null, notice: null, mode: 'select', editingTargetId: null, draft: null });
    },

    setTool: (tool) => {
      if (tool === get().tool) return;
      set({ tool, ...(tool === 'add' ? { hover: null } : {}) });
    },

    setTextStyle: (patch) => set({ textStyle: { ...get().textStyle, ...patch } }),

    nextOpId: () => {
      const opSeq = get().opSeq + 1;
      set({ opSeq });
      return `op-${opSeq}`;
    },

    openDraft: (draft) =>
      set({
        draft: { ...draft, error: null, notice: null },
        mode: 'edit',
        editingTargetId: draft.committed?.id ?? get().selection?.unitId ?? draft.op.id,
        notice: null,
        hover: null,
      }),

    updateDraft: (patch) => {
      const draft = get().draft;
      if (!draft) return;
      let op: TextOp = draft.op;
      if (patch.text !== undefined) op = { ...op, text: patch.text };
      if (patch.style) op = withStyle(op, patch.style);
      if (patch.box !== undefined) {
        const { box: _drop, ...rest } = op;
        void _drop;
        op = (patch.box ? { ...rest, box: { ...patch.box } } : rest) as TextOp;
      }
      set({ draft: { ...draft, op } });
    },

    setDraftStatus: ({ error, notice }) => {
      const draft = get().draft;
      if (!draft || (draft.error === error && draft.notice === notice)) return;
      set({ draft: { ...draft, error, notice } });
    },

    cancelDraft: () => {
      const { draft, selection } = get();
      if (!draft) return;
      // A new text box that was never committed has nothing left to select.
      const keepSelection = selection !== null && !(draft.op.kind === 'add' && !draft.committed);
      set({
        draft: null,
        mode: 'select',
        editingTargetId: null,
        selection: keepSelection ? selection : null,
      });
    },

    commitDraft: () => {
      const state = get();
      const draft = state.draft;
      if (!draft) return true;
      if (draft.error) return false;
      const op: TextOp = { ...draft.op, text: normalizeText(draft.op.text) };
      const close = { draft: null, mode: 'select', editingTargetId: null } as const;
      const empty = op.text.replace(/\s/g, '') === '';
      let next: EditOperation[] | null = null;
      let selected: TextOp | null = null;

      if (op.kind === 'add') {
        if (empty) {
          next = draft.committed ? removeOp(state.ops, draft.committed.id) : null;
        } else if (!sameOp(op, draft.committed)) {
          next = upsertOp(state.ops, op);
          selected = op;
        } else {
          selected = op;
        }
      } else if (op.text === '') {
        const deletion = deletedVersion(op);
        next = deletion ? upsertOp(state.ops, deletion) : null;
      } else {
        const untouched =
          draft.committed === null &&
          op.text === draft.originalText &&
          !op.style &&
          !op.origin &&
          !op.box;
        if (!untouched && !sameOp(op, draft.committed)) {
          next = upsertOp(state.ops, op);
          selected = op;
        } else if (draft.committed) {
          selected = draft.committed;
        }
      }

      const selection: TextSelection | null = selected
        ? {
            pageIndex: draft.pageIndex,
            unitId: selected.id,
            granularity: state.granularity,
            label: opSelectionLabel(selected),
            opId: selected.id,
            element: {
              text: selected.text,
              spans: selected.kind === 'replace' ? selected.target : null,
              base: draft.base,
            },
          }
        : next
          ? null
          : state.selection;
      if (next && !sameOps(next, state.ops)) {
        set({ ...close, selection, ...pushHistory(state, next) });
      } else {
        set({ ...close, selection });
      }
      return true;
    },

    commitOps: (next) => {
      const state = get();
      if (state.gesture || sameOps(next, state.ops)) return;
      set(pushHistory(state, next));
    },

    deleteSelection: () => {
      const state = get();
      const selection = state.selection;
      if (!selection || state.draft || state.gesture) return;
      let next: EditOperation[] | null = null;
      if (selection.opId) {
        const op = state.ops.find((o) => o.id === selection.opId);
        if (!op) return;
        const deletion = deletedVersion(op);
        next = deletion ? upsertOp(state.ops, deletion) : removeOp(state.ops, op.id);
      } else if (selection.element?.spans && selection.element.spans.length > 0) {
        const opSeq = state.opSeq + 1;
        next = [
          ...state.ops,
          {
            kind: 'delete',
            id: `op-${opSeq}`,
            pageIndex: selection.pageIndex,
            target: selection.element.spans.map((s) => ({ ...s })),
          },
        ];
        set({ opSeq });
      }
      if (!next) return;
      set({
        ...pushHistory(get(), next),
        selection: null,
        hover: null,
        mode: 'select',
        editingTargetId: null,
      });
    },

    applyStyleToOp: (opId, patch) => {
      const state = get();
      const op = state.ops.find((o) => o.id === opId);
      if (!op || (op.kind !== 'replace' && op.kind !== 'add')) return;
      state.commitOps(upsertOp(state.ops, withStyle(op, patch)));
    },

    beginGesture: () => {
      const state = get();
      if (state.gesture || state.draft) return;
      set({ gesture: { base: state.ops } });
    },

    updateGesture: (next) => {
      if (!get().gesture) return;
      set({ ops: next });
    },

    endGesture: () => {
      const state = get();
      if (!state.gesture) return;
      const base = state.gesture.base;
      if (sameOps(base, state.ops)) {
        set({ gesture: null, ops: base });
        return;
      }
      set({ gesture: null, ...pushHistory({ ...state, ops: base }, state.ops) });
    },

    cancelGesture: () => {
      const gesture = get().gesture;
      if (gesture) set({ gesture: null, ops: gesture.base });
    },

    undo: () => {
      const state = get();
      const previous = state.history.past[state.history.past.length - 1];
      if (!previous || state.gesture) return;
      set({
        ops: previous,
        history: {
          past: state.history.past.slice(0, -1),
          future: [...state.history.future, state.ops],
        },
        dirty: !sameOps(previous, state.savedOps),
        ...AFTER_HISTORY_MOVE,
      });
    },

    redo: () => {
      const state = get();
      const next = state.history.future[state.history.future.length - 1];
      if (!next || state.gesture) return;
      set({
        ops: next,
        history: {
          past: [...state.history.past, state.ops],
          future: state.history.future.slice(0, -1),
        },
        dirty: !sameOps(next, state.savedOps),
        ...AFTER_HISTORY_MOVE,
      });
    },

    setOpIssues: (issues) => {
      const byOp: Record<string, OpIssue[]> = {};
      for (const issue of issues) (byOp[issue.opId] ??= []).push({ ...issue });
      set({ opIssues: byOp });
    },

    setProcessing: (status, message = null) => {
      const current = get().processing;
      if (current.status === status && current.message === message) return;
      set({ processing: { status, message } });
    },

    markSaved: (ops = get().ops) => set({ savedOps: ops, dirty: !sameOps(get().ops, ops) }),
  }));
}

/** Undo / redo close the editor and drop the selection (it may no longer exist). */
const AFTER_HISTORY_MOVE = {
  draft: null,
  mode: 'select',
  editingTargetId: null,
  selection: null,
  hover: null,
} as const satisfies Partial<EditorState>;

/** State update that makes `next` the op list and records the current one in history. */
function pushHistory(
  state: Pick<EditorState, 'ops' | 'history' | 'savedOps'>,
  next: EditOperation[],
): Pick<EditorState, 'ops' | 'history' | 'dirty'> {
  return {
    ops: next,
    history: { past: [...state.history.past, state.ops], future: [] },
    dirty: !sameOps(next, state.savedOps),
  };
}

/** Whether undo / redo are available. */
export function selectCanUndo(state: Pick<EditorState, 'history' | 'gesture'>): boolean {
  return state.history.past.length > 0 && state.gesture === null;
}

export function selectCanRedo(state: Pick<EditorState, 'history' | 'gesture'>): boolean {
  return state.history.future.length > 0 && state.gesture === null;
}

/** Error issues of an op from the latest preview (the op is invalid and not shown). */
export function opErrors(state: Pick<EditorState, 'opIssues'>, opId: string): OpIssue[] {
  return (state.opIssues[opId] ?? []).filter((i) => i.severity === 'error');
}

export const editorStore = createEditorStore();

export function useEditorStore<T>(selector: (state: EditorStore) => T): T {
  return useStore(editorStore, selector);
}

export interface EditingAvailability {
  editable: boolean;
  /** Why editing is unavailable (null while the engine is still analysing). */
  reason: string | null;
}

/** Whether chunk C/D may enable editing, and the user-facing reason when not. */
export function selectEditingAvailability(
  state: Pick<EditorState, 'document'>,
): EditingAvailability {
  const doc = state.document;
  if (!doc) return { editable: false, reason: null };
  if (doc.passwordProtected) {
    return {
      editable: false,
      reason: 'This PDF is password protected. It can be viewed but not edited.',
    };
  }
  switch (doc.engine.status) {
    case 'pending':
      return { editable: false, reason: null };
    case 'failed':
      return { editable: false, reason: doc.engine.reason };
    case 'ready': {
      const editable: Editability = doc.engine.info.editable;
      return editable === true
        ? { editable: true, reason: null }
        : { editable: false, reason: editable.message };
    }
  }
}
