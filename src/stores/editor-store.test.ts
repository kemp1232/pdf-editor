import { describe, expect, it } from 'vitest';
import type { DocumentInfo } from '@/lib/pdf/engine/types';
import { createEditorStore, selectEditingAvailability } from './editor-store';

const META = {
  id: 'doc-1',
  fileName: 'a.pdf',
  fileSize: 1000,
  pageCount: 3,
  pages: [
    { width: 612, height: 792, rotate: 0 },
    { width: 612, height: 792, rotate: 0 },
    { width: 792, height: 612, rotate: 90 },
  ],
  passwordProtected: false,
};

const INFO: DocumentInfo = {
  pageCount: 3,
  pages: [],
  encrypted: false,
  signed: true,
  editable: true,
  warnings: ['signed'],
};

function loaded() {
  const store = createEditorStore();
  store.getState().startLoading('a.pdf');
  store.getState().documentLoaded(META);
  return store;
}

describe('editor store: document lifecycle', () => {
  it('goes from loading to ready with a pending engine', () => {
    const store = createEditorStore();
    store.getState().startLoading('a.pdf');
    expect(store.getState()).toMatchObject({ status: 'loading', loadingFileName: 'a.pdf' });
    store.getState().documentLoaded(META);
    const s = store.getState();
    expect(s.status).toBe('ready');
    expect(s.document?.engine).toEqual({ status: 'pending' });
    expect(s.currentPage).toBe(0);
  });

  it('records engine info for the current document only', () => {
    const store = loaded();
    store.getState().engineReady('stale', { ...INFO, signed: false });
    expect(store.getState().document?.engine.status).toBe('pending');
    store.getState().engineReady('doc-1', INFO);
    expect(store.getState().document?.engine).toMatchObject({
      status: 'ready',
      info: { signed: true, warnings: ['signed'] },
    });
  });

  it('records an engine failure without dropping the document', () => {
    const store = loaded();
    store.getState().engineFailed('doc-1', 'The PDF file is damaged.');
    expect(store.getState().status).toBe('ready');
    expect(selectEditingAvailability(store.getState())).toEqual({
      editable: false,
      reason: 'The PDF file is damaged.',
    });
  });

  it('a load failure without a document shows the error state', () => {
    const store = createEditorStore();
    store.getState().startLoading('big.pdf');
    store.getState().loadFailed({ code: 'TOO_MANY_PAGES', message: 'too many' });
    expect(store.getState()).toMatchObject({
      status: 'error',
      document: null,
      loadingFileName: null,
    });
    store.getState().dismissError();
    expect(store.getState()).toMatchObject({ status: 'idle', error: null });
  });

  it('a load failure keeps the document that is already open', () => {
    const store = loaded();
    store.getState().startLoading('bad.pdf');
    store.getState().loadFailed({ code: 'NOT_A_PDF', message: 'not a pdf' });
    expect(store.getState()).toMatchObject({ status: 'ready', error: { code: 'NOT_A_PDF' } });
    expect(store.getState().document?.id).toBe('doc-1');
  });

  it('closeDocument resets document and navigation', () => {
    const store = loaded();
    store.getState().goToPage(2);
    store.getState().closeDocument();
    expect(store.getState()).toMatchObject({
      status: 'idle',
      document: null,
      currentPage: 0,
      navigation: null,
    });
  });
});

describe('editor store: navigation', () => {
  it('clamps pages and bumps the navigation sequence', () => {
    const store = loaded();
    store.getState().goToPage(5);
    expect(store.getState().currentPage).toBe(2);
    expect(store.getState().navigation).toEqual({ pageIndex: 2, seq: 1 });
    store.getState().goToPage(-3);
    expect(store.getState().navigation).toEqual({ pageIndex: 0, seq: 2 });
  });

  it('setCurrentPage tracks scrolling without a navigation request', () => {
    const store = loaded();
    store.getState().setCurrentPage(1);
    expect(store.getState().currentPage).toBe(1);
    expect(store.getState().navigation).toBeNull();
  });
});

describe('editor store: zoom', () => {
  it('steps, clamps and resets', () => {
    const store = loaded();
    store.getState().zoomIn();
    expect(store.getState().zoom).toBe(1.1);
    store.getState().setZoom(100);
    expect(store.getState().zoom).toBe(4);
    store.getState().zoomIn();
    expect(store.getState().zoom).toBe(4);
    store.getState().resetZoom();
    expect(store.getState().zoom).toBe(1);
    store.getState().zoomOut();
    expect(store.getState().zoom).toBe(0.9);
  });

  it('fit modes keep the mode until a manual zoom', () => {
    const store = loaded();
    store.getState().setFitMode('width');
    store.getState().applyFitZoom(1.37);
    expect(store.getState()).toMatchObject({ fitMode: 'width', zoom: 1.37 });
    store.getState().zoomIn();
    expect(store.getState().fitMode).toBe('none');
  });

  it('toggles the sidebar', () => {
    const store = loaded();
    store.getState().toggleSidebar();
    expect(store.getState().sidebarOpen).toBe(false);
  });
});

describe('selectEditingAvailability', () => {
  it('is not editable while the engine is pending, with no reason yet', () => {
    expect(selectEditingAvailability(loaded().getState())).toEqual({
      editable: false,
      reason: null,
    });
  });

  it('is editable when the engine says so', () => {
    const store = loaded();
    store.getState().engineReady('doc-1', INFO);
    expect(selectEditingAvailability(store.getState()).editable).toBe(true);
  });

  it('reports the engine reason for unsupported documents', () => {
    const store = loaded();
    store.getState().engineReady('doc-1', {
      ...INFO,
      editable: { code: 'ENCRYPTED', message: 'Encrypted PDFs cannot be edited.' },
    });
    expect(selectEditingAvailability(store.getState())).toEqual({
      editable: false,
      reason: 'Encrypted PDFs cannot be edited.',
    });
  });

  it('password-protected documents are never editable', () => {
    const store = createEditorStore();
    store.getState().documentLoaded({ ...META, passwordProtected: true });
    store.getState().engineReady('doc-1', INFO);
    expect(selectEditingAvailability(store.getState()).editable).toBe(false);
  });
});

describe('editor store: text selection', () => {
  const LINE = {
    pageIndex: 0,
    unitId: 'p0:c:o9:l0',
    granularity: 'line' as const,
    label: 'Line selected · Helvetica 12pt',
  };
  const OTHER = { ...LINE, unitId: 'p0:c:o11:l0' };

  it('starts in select mode with line granularity and nothing selected', () => {
    const s = loaded().getState();
    expect(s).toMatchObject({
      granularity: 'line',
      mode: 'select',
      selection: null,
      hover: null,
      editingTargetId: null,
      notice: null,
    });
  });

  it('selects a unit, replaces the selection and clears it (Escape)', () => {
    const store = loaded();
    store.getState().selectUnit(LINE);
    expect(store.getState().selection).toEqual(LINE);
    expect(store.getState().mode).toBe('select');
    store.getState().selectUnit(OTHER);
    expect(store.getState().selection?.unitId).toBe(OTHER.unitId);
    store.getState().clearSelection();
    expect(store.getState().selection).toBeNull();
  });

  it('begins an edit on double-click and Escape leaves edit mode and deselects', () => {
    const store = loaded();
    store.getState().selectUnit(LINE);
    store.getState().beginEdit(LINE);
    expect(store.getState()).toMatchObject({
      mode: 'edit',
      editingTargetId: LINE.unitId,
      selection: LINE,
    });
    // Clicking the unit being edited keeps editing; another unit leaves edit mode.
    store.getState().selectUnit(LINE);
    expect(store.getState().mode).toBe('edit');
    store.getState().selectUnit(OTHER);
    expect(store.getState()).toMatchObject({ mode: 'select', editingTargetId: null });
    store.getState().beginEdit(OTHER);
    store.getState().clearSelection();
    expect(store.getState()).toMatchObject({
      mode: 'select',
      editingTargetId: null,
      selection: null,
    });
  });

  it('Escape with nothing selected does not notify subscribers', () => {
    const store = loaded();
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    store.getState().clearSelection();
    unsubscribe();
    expect(calls).toBe(0);
  });

  it('shows a notice for unsupported text instead of selecting it, and Escape hides it', () => {
    const store = loaded();
    store.getState().beginEdit(LINE);
    const notice = { pageIndex: 0, unitId: 'p0:c:o3:l0', message: 'Type3 fonts cannot be edited.' };
    store.getState().showNotice(notice);
    expect(store.getState()).toMatchObject({
      notice,
      selection: null,
      mode: 'select',
      editingTargetId: null,
    });
    store.getState().selectUnit(LINE);
    expect(store.getState().notice).toBeNull();
    store.getState().showNotice(notice);
    store.getState().clearSelection();
    expect(store.getState().notice).toBeNull();
  });

  it('updates hover only when the target changes', () => {
    const store = loaded();
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    const hover = { pageIndex: 0, unitId: LINE.unitId, editable: true };
    store.getState().setHover(hover);
    store.getState().setHover({ ...hover });
    expect(calls).toBe(1);
    store.getState().setHover({ ...hover, editable: false });
    store.getState().setHover(null);
    store.getState().setHover(null);
    unsubscribe();
    expect(calls).toBe(3);
    expect(store.getState().hover).toBeNull();
  });

  it('changing the granularity clears the selection, hover, notice and edit intent', () => {
    const store = loaded();
    store.getState().beginEdit(LINE);
    store.getState().setHover({ pageIndex: 0, unitId: LINE.unitId, editable: true });
    store.getState().setGranularity('word');
    expect(store.getState()).toMatchObject({
      granularity: 'word',
      selection: null,
      hover: null,
      mode: 'select',
      editingTargetId: null,
    });
  });

  it('clears the selection on document change and close, keeping the granularity', () => {
    const store = loaded();
    store.getState().setGranularity('block');
    store.getState().beginEdit({ ...LINE, granularity: 'block' });
    store.getState().documentLoaded({ ...META, id: 'doc-2' });
    expect(store.getState()).toMatchObject({
      granularity: 'block',
      selection: null,
      mode: 'select',
      editingTargetId: null,
    });
    store.getState().selectUnit(LINE);
    store.getState().showNotice({ pageIndex: 1, unitId: null, message: 'x' });
    store.getState().closeDocument();
    expect(store.getState()).toMatchObject({ selection: null, notice: null, hover: null });
  });
});
