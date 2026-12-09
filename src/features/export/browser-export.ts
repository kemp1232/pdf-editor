/**
 * The app's export controller, wired to the browser: the active document session, PDF.js
 * for the independent page-count check, a Blob download, and selecting the operation an
 * error refers to.
 */
import { useStore } from 'zustand';
import { getActiveSession } from '@/features/document/session';
import { isTextOp, textBaseOf } from '@/features/editor/edit-ops';
import { openPdfjsDocument } from '@/lib/pdf/viewer/pdfjs';
import { editorStore, opSelectionLabel, type SelectedText } from '@/stores/editor-store';
import { downloadFile } from './download';
import { createExportController, type ExportState } from './export-controller';
import { renderPagesToImages } from './render-images';

/** Page count of `bytes` according to PDF.js (opened from a copy, then destroyed). */
export async function countPagesWithPdfjs(bytes: Uint8Array): Promise<number> {
  const handle = openPdfjsDocument(bytes, () => Promise.resolve(null));
  try {
    const pdf = await handle.promise;
    return pdf.numPages;
  } finally {
    await handle.destroy();
  }
}

/** Navigates to the operation's page and selects its element (text edits and additions). */
function focusOp(opId: string): void {
  const state = editorStore.getState();
  const op = state.ops.find((o) => o.id === opId);
  if (!op) return;
  state.goToPage(op.pageIndex);
  if (!isTextOp(op)) return;
  const select = (element: SelectedText) => {
    const latest = editorStore.getState();
    if (!latest.ops.some((o) => o.id === op.id) || latest.draft) return;
    latest.selectUnit({
      pageIndex: op.pageIndex,
      unitId: op.id,
      granularity: latest.granularity,
      label: opSelectionLabel(op),
      opId: op.id,
      element,
    });
  };
  if (op.kind === 'add') {
    select({ text: op.text, spans: null, base: null });
    return;
  }
  const session = getActiveSession();
  if (!session) return;
  session.pageModel(op.pageIndex).then(
    (model) => select({ text: op.text, spans: op.target, base: textBaseOf(model, op.target) }),
    () => undefined,
  );
}

export const exportController = createExportController({
  editor: editorStore,
  session: getActiveSession,
  countPages: countPagesWithPdfjs,
  download: (bytes, fileName, mimeType = 'application/pdf') =>
    downloadFile(bytes, fileName, mimeType),
  renderImages: renderPagesToImages,
  focusOp,
});

export function useExportState<T>(selector: (state: ExportState) => T): T {
  return useStore(exportController.store, selector);
}
