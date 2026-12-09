/**
 * End-to-end test hook, installed only when the page URL has an `e2e` query parameter:
 * `window.__pdfEditorTest.exportBytes()` applies the pending ops with the engine and
 * returns the bytes as a number array (the editing tests inspect the engine output
 * without a download; the export tests use the real "Download PDF" flow); `ops()` returns
 * the pending operations; `commitOps(ops)` replaces them as one history entry (used to
 * inject an operation the UI cannot build, e.g. one the engine rejects).
 */
import type { DocumentSession } from '@/features/document/session';
import type { EditOperation } from '@/lib/pdf/engine/types';
import { editorStore } from '@/stores/editor-store';

export interface PdfEditorTestHooks {
  exportBytes(): Promise<number[] | null>;
  ops(): EditOperation[];
  commitOps(ops: EditOperation[]): void;
}

declare global {
  interface Window {
    __pdfEditorTest?: PdfEditorTestHooks;
  }
}

export function installTestHooks(session: DocumentSession): () => void {
  if (typeof window === 'undefined' || !new URLSearchParams(window.location.search).has('e2e')) {
    return () => undefined;
  }
  const hooks: PdfEditorTestHooks = {
    async exportBytes() {
      const engine = session.engine;
      if (!engine) return null;
      const result = await engine.apply(editorStore.getState().ops);
      return result.bytes ? Array.from(result.bytes) : null;
    },
    ops: () => structuredClone(editorStore.getState().ops),
    commitOps: (ops) => editorStore.getState().commitOps(structuredClone(ops)),
  };
  window.__pdfEditorTest = hooks;
  return () => {
    if (window.__pdfEditorTest === hooks) delete window.__pdfEditorTest;
  };
}
