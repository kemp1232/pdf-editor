import { describe, expect, it } from 'vitest';
import { buildDeleteOp } from '@/features/editor/edit-ops';
import { initialEditorState, type EditorState } from '@/stores/editor-store';
import { editStatus } from './edit-status';

const op = (id: string) => buildDeleteOp(id, 0, [{ runId: 'r', start: 0, end: 1 }]);

function state(patch: Partial<EditorState>): EditorState {
  return { ...initialEditorState, ...patch };
}

describe('editStatus', () => {
  it('reports no edits, unsaved edits and saved', () => {
    expect(editStatus(state({}), false, null)).toEqual({ state: 'none', text: 'No edits' });
    expect(editStatus(state({ ops: [op('op-1')], dirty: true }), false, null)).toEqual({
      state: 'unsaved',
      text: '1 unsaved edit',
    });
    expect(editStatus(state({ ops: [op('op-1'), op('op-2')], dirty: true }), false, null)).toEqual({
      state: 'unsaved',
      text: '2 unsaved edits',
    });
    expect(editStatus(state({ ops: [op('op-1')], dirty: false }), false, 'a-edited.pdf')).toEqual({
      state: 'saved',
      text: 'Saved as a-edited.pdf',
    });
  });

  it('processing and errors take precedence', () => {
    const dirty = { ops: [op('op-1')], dirty: true };
    expect(editStatus(state(dirty), true, null).state).toBe('processing');
    expect(
      editStatus(
        state({ ...dirty, processing: { status: 'applying', message: null } }),
        false,
        null,
      ),
    ).toEqual({ state: 'processing', text: 'Updating preview…' });
    expect(
      editStatus(
        state({ ...dirty, processing: { status: 'error', message: 'Broken.' } }),
        false,
        null,
      ),
    ).toEqual({ state: 'error', text: 'Broken.' });
    expect(
      editStatus(
        state({
          ...dirty,
          opIssues: { 'op-1': [{ opId: 'op-1', severity: 'error', code: 'X', message: 'm' }] },
        }),
        false,
        null,
      ),
    ).toEqual({ state: 'error', text: '1 edit cannot be applied' });
  });
});
