// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildReplaceOp } from '@/features/editor/edit-ops';
import { editorStore, initialEditorState } from '@/stores/editor-store';
import { EditIssues, EditToolbar } from './EditToolbar';

function loadEditable() {
  editorStore.getState().documentLoaded({
    id: 'doc',
    fileName: 'a.pdf',
    fileSize: 1,
    pageCount: 1,
    pages: [{ width: 612, height: 792, rotate: 0 }],
    passwordProtected: false,
  });
  editorStore.getState().engineReady('doc', {
    pageCount: 1,
    pages: [],
    encrypted: false,
    signed: false,
    editable: true,
    warnings: [],
  });
}

beforeEach(() => editorStore.setState(initialEditorState));
afterEach(cleanup);

describe('EditToolbar', () => {
  it('with nothing selected, formatting sets the style for new text', () => {
    loadEditable();
    render(<EditToolbar session={null} />);
    fireEvent.click(screen.getByTestId('bold'));
    fireEvent.click(screen.getByTestId('font-size-increase'));
    fireEvent.click(screen.getByTestId('family-serif'));
    expect(editorStore.getState().textStyle).toMatchObject({
      bold: true,
      size: 13,
      family: 'serif',
    });
    expect(editorStore.getState().ops).toEqual([]);
    expect((screen.getByTestId('family-original') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('delete-selection') as HTMLButtonElement).disabled).toBe(true);
  });

  it('formatting the selected edit is one undoable entry', () => {
    loadEditable();
    const op = buildReplaceOp('op-1', 0, [{ runId: 'r', start: 0, end: 2 }], 'ab');
    editorStore.getState().commitOps([op]);
    editorStore.getState().selectUnit({
      pageIndex: 0,
      unitId: 'op-1',
      opId: 'op-1',
      granularity: 'line',
      label: 'Edited text',
    });
    render(<EditToolbar session={null} />);
    fireEvent.click(screen.getByTestId('italic'));
    expect(editorStore.getState().ops[0]).toMatchObject({ style: { italic: true } });
    // Undo / redo live in the top bar now; one undo step restores the op.
    editorStore.getState().undo();
    expect(editorStore.getState().ops[0]).toEqual(op);
  });

  it('controls are disabled when the document cannot be edited', () => {
    editorStore.getState().documentLoaded({
      id: 'doc',
      fileName: 'a.pdf',
      fileSize: 1,
      pageCount: 1,
      pages: [{ width: 612, height: 792, rotate: 0 }],
      passwordProtected: true,
    });
    render(<EditToolbar session={null} />);
    expect((screen.getByTestId('bold') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('tool-add') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('EditIssues', () => {
  it('shows the engine warnings and errors of the selected edit', () => {
    loadEditable();
    editorStore.getState().setOpIssues([
      {
        opId: 'op-1',
        severity: 'warning',
        code: 'OVERLAP',
        message: 'The new text overlaps other text.',
      },
      { opId: 'op-1', severity: 'error', code: 'NO_GLYPH', message: 'No font has "漢".' },
      { opId: 'op-2', severity: 'warning', code: 'OVERFLOW', message: 'Other op.' },
    ]);
    const { rerender } = render(<EditIssues />);
    expect(screen.queryByTestId('op-issues')).toBeNull();
    editorStore.getState().selectUnit({
      pageIndex: 0,
      unitId: 'op-1',
      opId: 'op-1',
      granularity: 'line',
      label: 'Edited text',
    });
    rerender(<EditIssues />);
    const items = screen.getAllByTestId('op-issue');
    expect(items.map((i) => i.dataset['code'])).toEqual(['OVERLAP', 'NO_GLYPH']);
    expect(items[1]?.textContent).toContain('This edit cannot be applied');
  });
});
