/**
 * Opening a file: validate, read the bytes once (the session keeps them immutable), open
 * the view with PDF.js (password prompt when needed), enforce the page limit, publish the
 * document, then open the engine worker in the background to learn whether editing is
 * possible. A document whose engine open fails stays viewable with editing disabled.
 *
 * Dependencies are injected so the flow is testable without PDF.js or a worker.
 */
import type { StoreApi } from 'zustand/vanilla';
import type { EngineDocument } from '@/lib/pdf/engine/types';
import type { PasswordRequester } from '@/lib/pdf/viewer/pdfjs';
import type { EditorStore, PageMeta } from '@/stores/editor-store';
import { DocumentSession, replaceActiveSession, type PdfDocumentLike } from './session';
import { pageLimitError, validateFile, type DocumentError, type FileLike } from './validate-file';

export interface PdfOpenHandle {
  promise: Promise<PdfDocumentLike>;
  destroy(): Promise<void>;
  passwordUsed(): boolean;
}

export interface LoadDependencies {
  /** Must copy `bytes` before handing them to a consumer that detaches buffers. */
  openPdf(bytes: Uint8Array, requestPassword: PasswordRequester): PdfOpenHandle;
  /** Must not detach `bytes`. */
  openEngine(bytes: Uint8Array): Promise<EngineDocument>;
  classifyOpenError(error: unknown): 'password-cancelled' | 'invalid' | 'other';
  requestPassword: PasswordRequester;
  createId?: () => string;
}

export interface UploadFile extends FileLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

let loadSequence = 0;
let idCounter = 0;

function defaultId(): string {
  idCounter += 1;
  return `doc-${Date.now().toString(36)}-${idCounter}`;
}

function openError(
  kind: 'password-cancelled' | 'invalid' | 'other',
  fileName: string,
): DocumentError {
  if (kind === 'password-cancelled') {
    return {
      code: 'PASSWORD_REQUIRED',
      message: `"${fileName}" is password protected. Enter its password to open it.`,
    };
  }
  return {
    code: 'CORRUPT',
    message: `"${fileName}" is damaged or is not a valid PDF and cannot be opened.`,
  };
}

/** Page sizes for the layout; the page requests run concurrently (one worker round trip each). */
async function readPageMeta(pdf: PdfDocumentLike): Promise<PageMeta[]> {
  const numbers = Array.from({ length: pdf.numPages }, (_, i) => i + 1);
  return Promise.all(
    numbers.map(async (n) => {
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      return { width: viewport.width, height: viewport.height, rotate: page.rotate };
    }),
  );
}

function engineFailureReason(error: unknown): string {
  const detail = error instanceof Error && error.message ? error.message : 'unknown error';
  return `Editing is disabled because the PDF could not be analysed: ${detail}`;
}

/**
 * Loads `file` into `store`. Returns the new session, or null when the load failed or a
 * newer load superseded it.
 */
export async function loadDocument(
  file: UploadFile,
  store: StoreApi<EditorStore>,
  deps: LoadDependencies,
): Promise<DocumentSession | null> {
  const seq = ++loadSequence;
  const isCurrent = () => seq === loadSequence;
  const fail = (error: DocumentError) => {
    if (isCurrent()) store.getState().loadFailed(error);
    return null;
  };

  store.getState().startLoading(file.name);
  const invalid = await validateFile(file);
  if (invalid) return fail(invalid);

  let original: Uint8Array;
  try {
    original = new Uint8Array(await file.arrayBuffer());
  } catch {
    return fail({ code: 'READ_FAILED', message: `"${file.name}" could not be read.` });
  }
  if (!isCurrent()) return null;

  const handle = deps.openPdf(original, deps.requestPassword);
  let pdf: PdfDocumentLike;
  let pages: PageMeta[];
  try {
    pdf = await handle.promise;
  } catch (error) {
    await handle.destroy();
    return fail(openError(deps.classifyOpenError(error), file.name));
  }
  try {
    const limitError = pageLimitError(pdf.numPages);
    if (limitError) {
      await handle.destroy();
      return fail(limitError);
    }
    pages = await readPageMeta(pdf);
  } catch {
    await handle.destroy();
    return fail(openError('invalid', file.name));
  }
  if (!isCurrent()) {
    await handle.destroy();
    return null;
  }

  const id = (deps.createId ?? defaultId)();
  const session = new DocumentSession(id, file.name, original, pdf, () => handle.destroy());
  void replaceActiveSession(session);
  store.getState().documentLoaded({
    id,
    fileName: file.name,
    fileSize: file.size,
    pageCount: pdf.numPages,
    pages,
    passwordProtected: handle.passwordUsed(),
  });

  void deps.openEngine(original).then(
    (engine) => {
      if (session.attachEngine(engine)) store.getState().engineReady(id, engine.info);
    },
    (error: unknown) => {
      if (!session.isDisposed) store.getState().engineFailed(id, engineFailureReason(error));
    },
  );
  return session;
}

/** Closes the open document and releases PDF.js and the engine worker. */
export async function closeDocument(store: StoreApi<EditorStore>): Promise<void> {
  loadSequence += 1;
  store.getState().closeDocument();
  await replaceActiveSession(null);
}
