import type { EditorState } from '@/stores/editor-store';

export type EditStatusState = 'none' | 'unsaved' | 'saved' | 'processing' | 'error';

/** The editing status shown in the status bar (pure, for tests). */
export function editStatus(
  state: Pick<EditorState, 'ops' | 'dirty' | 'processing' | 'opIssues' | 'document'>,
  exporting: boolean,
  savedFileName: string | null,
): { state: EditStatusState; text: string } {
  if (exporting) return { state: 'processing', text: 'Exporting…' };
  if (state.processing.status === 'applying') {
    return { state: 'processing', text: 'Updating preview…' };
  }
  if (state.processing.status === 'error') {
    return {
      state: 'error',
      text: state.processing.message ?? 'The preview could not be updated.',
    };
  }
  const invalid = state.ops.filter((op) =>
    (state.opIssues[op.id] ?? []).some((i) => i.severity === 'error'),
  ).length;
  if (invalid > 0) {
    return {
      state: 'error',
      text: `${invalid} ${invalid === 1 ? 'edit cannot' : 'edits cannot'} be applied`,
    };
  }
  const count = state.ops.length;
  if (state.dirty) {
    return { state: 'unsaved', text: `${count} unsaved ${count === 1 ? 'edit' : 'edits'}` };
  }
  if (savedFileName !== null) return { state: 'saved', text: `Saved as ${savedFileName}` };
  if (count > 0) return { state: 'saved', text: 'Saved' };
  return { state: 'none', text: 'No edits' };
}
