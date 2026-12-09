/**
 * The export flow behind "Download PDF" and Ctrl+S, as a small state machine in its own
 * store (the exported bytes never enter the editor store or its history):
 *
 *   idle → [signed document: confirm-signed] → running → ready (file name, optional
 *   preview) → download → idle (+ success toast, ops marked saved)
 *                                             ↘ blocked (op → reason) | failed (message)
 *
 * Browser specifics (PDF.js page count, Blob download, selecting an op) are injected.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { EditOperation } from '@/lib/pdf/engine/types';
import type { EditorStore } from '@/stores/editor-store';
import { buildExport, type ExportEngine, type ExportProblem } from './export-pipeline';
import { defaultExportFileName, sanitizeFileName } from './filename';
import {
  packageImages,
  pagesToExport,
  type ImageExportOptions,
  type ImageRenderer,
} from './image-export';

export interface ReadyExport {
  bytes: Uint8Array;
  /** The op list that was exported (marked saved after the download). */
  ops: EditOperation[];
  documentId: string;
  defaultFileName: string;
  /** True when there were no edits: the bytes are the original file. */
  unchanged: boolean;
  /** Engine warnings, e.g. a substituted font (the signature warning is shown separately). */
  warnings: string[];
  /** Whether the read-only preview of the exported file is open. */
  previewOpen: boolean;
  /** True while page images are being rendered for "Download as image". */
  imageBusy: boolean;
}

export type ExportStep =
  | { kind: 'idle' }
  | { kind: 'confirm-signed' }
  | { kind: 'running' }
  | { kind: 'blocked'; problems: ExportProblem[] }
  | { kind: 'failed'; message: string }
  | ({ kind: 'ready' } & ReadyExport);

export interface ExportToast {
  id: number;
  kind: 'success' | 'error';
  message: string;
}

export interface ExportState {
  step: ExportStep;
  toast: ExportToast | null;
  /** The last successful download, for the status bar ("Saved"). */
  saved: { documentId: string; fileName: string } | null;
}

export interface ExportSessionLike {
  id: string;
  engine: ExportEngine | null;
  originalBytes(): Uint8Array;
}

export interface ExportControllerDeps {
  editor: StoreApi<EditorStore>;
  /** The active document session (its id is the store's `document.id`). */
  session: () => ExportSessionLike | null;
  /** Opens the bytes independently of the engine (PDF.js) and returns the page count. */
  countPages: (bytes: Uint8Array) => Promise<number>;
  /** Saves the file (Blob + object URL + `<a download>` in the browser); PDF by default. */
  download: (bytes: Uint8Array, fileName: string, mimeType?: string) => void;
  /** Renders pages of the exported bytes to images (PDF.js + canvas in the browser). */
  renderImages?: ImageRenderer;
  /** Shows the operation an error refers to (navigate + select). */
  focusOp?: (opId: string) => void;
}

export interface ExportController {
  readonly store: StoreApi<ExportState>;
  /** "Download PDF" / Ctrl+S. Resolves when the flow waits for the user or is done. */
  start(): Promise<void>;
  /** The user accepted that editing invalidates the digital signatures. */
  confirmSigned(): Promise<void>;
  /** Closes the current dialog (cancel, or dismiss an error). */
  cancel(): void;
  setPreviewOpen(open: boolean): void;
  /** Downloads the ready export under `fileName` (sanitised). Returns the name used. */
  download(fileName: string): string | null;
  /**
   * Renders the ready export's pages to PNG/JPEG and downloads them (one image, or a ZIP
   * for several pages). The edits are not marked saved: an image is not an editable PDF.
   * Resolves to the file name used, or null when nothing was downloaded.
   */
  downloadImages(fileName: string, options: ImageExportOptions): Promise<string | null>;
  dismissToast(): void;
}

/** Shown in the ready dialog when ops changed while the export was being built. */
export const EDITS_DURING_EXPORT_WARNING =
  'Edits made while the export was running are not included in this file. Export again to include them.';

export const initialExportState: ExportState = { step: { kind: 'idle' }, toast: null, saved: null };

export function createExportController(deps: ExportControllerDeps): ExportController {
  const store = createStore<ExportState>(() => initialExportState);
  let toastSeq = 0;

  const setStep = (step: ExportStep) => store.setState({ step });
  const toast = (kind: ExportToast['kind'], message: string) =>
    store.setState({ toast: { id: ++toastSeq, kind, message } });

  /** The document and its session, when they belong together. */
  const current = () => {
    const editor = deps.editor.getState();
    const session = deps.session();
    const document = editor.document;
    if (!document || !session || session.id !== document.id) return null;
    return { editor, session, document };
  };

  const run = async () => {
    const context = current();
    if (!context) {
      setStep({ kind: 'idle' });
      return;
    }
    const { editor, session, document } = context;
    const ops = editor.ops;
    setStep({ kind: 'running' });
    const outcome = await buildExport({
      ops,
      engine: session.engine,
      originalBytes: () => session.originalBytes(),
      expectedPageCount: document.pageCount,
      countPages: deps.countPages,
    }).catch((error: unknown) => ({
      status: 'failed' as const,
      message: error instanceof Error ? error.message : 'The export failed.',
    }));
    // The document was closed or replaced meanwhile: drop the result.
    if (current()?.document.id !== document.id) {
      setStep({ kind: 'idle' });
      return;
    }
    switch (outcome.status) {
      case 'blocked': {
        setStep({ kind: 'blocked', problems: outcome.problems });
        const first = outcome.problems.find((p) => p.pageIndex !== null);
        if (first) deps.focusOp?.(first.opId);
        return;
      }
      case 'failed':
        setStep({ kind: 'failed', message: outcome.message });
        return;
      case 'ok': {
        // Edits committed while the export ran are not in these bytes: say so.
        const changed = deps.editor.getState().ops !== ops;
        setStep({
          kind: 'ready',
          bytes: outcome.bytes,
          ops,
          documentId: document.id,
          defaultFileName: defaultExportFileName(document.fileName),
          unchanged: outcome.unchanged,
          warnings: [
            ...new Set(outcome.warnings.filter((w) => w.code !== 'SIGNED').map((w) => w.message)),
            ...(changed ? [EDITS_DURING_EXPORT_WARNING] : []),
          ],
          previewOpen: false,
          imageBusy: false,
        });
      }
    }
  };

  return {
    store,

    async start() {
      const { kind } = store.getState().step;
      if (kind === 'running' || kind === 'confirm-signed' || kind === 'ready') return;
      const context = current();
      if (!context) return;
      const { editor, document } = context;
      if (editor.gesture) return;
      // An open inline editor is committed first, like clicking outside it.
      if (editor.draft && !deps.editor.getState().commitDraft()) {
        const reason = deps.editor.getState().draft?.error;
        setStep({
          kind: 'failed',
          message: `The text being edited cannot be saved${reason ? `: ${reason}` : ''}. Fix or cancel it first.`,
        });
        return;
      }
      // Saving the original unchanged keeps the signatures valid: no confirmation then.
      const edited = deps.editor.getState().ops.length > 0;
      if (edited && document.engine.status === 'ready' && document.engine.info.signed) {
        setStep({ kind: 'confirm-signed' });
        return;
      }
      await run();
    },

    async confirmSigned() {
      if (store.getState().step.kind !== 'confirm-signed') return;
      await run();
    },

    cancel() {
      if (store.getState().step.kind === 'running') return;
      setStep({ kind: 'idle' });
    },

    setPreviewOpen(open) {
      const step = store.getState().step;
      if (step.kind === 'ready') setStep({ ...step, previewOpen: open });
    },

    download(requested) {
      const step = store.getState().step;
      if (step.kind !== 'ready') return null;
      const fileName = sanitizeFileName(requested, step.defaultFileName);
      try {
        deps.download(step.bytes, fileName);
      } catch {
        setStep({ kind: 'failed', message: 'The browser could not save the file.' });
        return null;
      }
      const editor = deps.editor.getState();
      if (editor.document?.id === step.documentId) editor.markSaved(step.ops);
      store.setState({ saved: { documentId: step.documentId, fileName } });
      setStep({ kind: 'idle' });
      toast('success', `Saved ${fileName}`);
      return fileName;
    },

    async downloadImages(requested, options) {
      const step = store.getState().step;
      if (step.kind !== 'ready' || step.imageBusy || !deps.renderImages) return null;
      const editor = deps.editor.getState();
      if (editor.document?.id !== step.documentId) return null;
      const pageCount = editor.document.pageCount;
      const pages = pagesToExport(options.pages, editor.currentPage, pageCount);
      setStep({ ...step, imageBusy: true });
      // The dialog may be cancelled (or the document closed) while pages render.
      const stillReady = () => {
        const latest = store.getState().step;
        return latest.kind === 'ready' && latest.bytes === step.bytes;
      };
      let file;
      try {
        const images = await deps.renderImages(step.bytes, pages, options);
        file = packageImages(images, requested, options, pageCount, step.defaultFileName);
      } catch (error) {
        if (stillReady()) {
          const reason = error instanceof Error && error.message ? ` ${error.message}` : '';
          setStep({ kind: 'failed', message: `The pages could not be saved as images.${reason}` });
        }
        return null;
      }
      if (!stillReady()) return null;
      try {
        deps.download(file.bytes, file.fileName, file.mimeType);
      } catch {
        setStep({ kind: 'failed', message: 'The browser could not save the file.' });
        return null;
      }
      setStep({ kind: 'idle' });
      const count = file.count > 1 ? ` (${file.count} pages)` : '';
      const reduced =
        file.reducedDpi !== null
          ? ` at ${file.reducedDpi} dpi (the page is too large for more)`
          : '';
      toast('success', `Saved ${file.fileName}${count}${reduced}`);
      return file.fileName;
    },

    dismissToast() {
      store.setState({ toast: null });
    },
  };
}
