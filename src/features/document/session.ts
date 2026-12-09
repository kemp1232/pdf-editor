/**
 * The live objects behind the open document: the immutable original bytes, the PDF.js
 * document and the engine worker client. They stay out of the Zustand store; the store
 * only carries `document.id`, which identifies the active session.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { EngineDocument, PageTextModel } from '@/lib/pdf/engine/types';
import { useEditorStore } from '@/stores/editor-store';

/** The PDF.js document API the viewer uses (destroyed through its loading task). */
export type PdfDocumentLike = Pick<PDFDocumentProxy, 'numPages' | 'getPage'>;

export class DocumentSession {
  private engineDoc: EngineDocument | null = null;
  private disposed = false;
  private readonly pageModels = new Map<number, Promise<PageTextModel>>();

  constructor(
    readonly id: string,
    readonly fileName: string,
    private readonly original: Uint8Array,
    readonly pdf: PdfDocumentLike,
    private readonly destroyLoadingTask: () => Promise<void>,
  ) {}

  /** A fresh copy of the original file bytes (the session's own copy is never shared). */
  originalBytes(): Uint8Array {
    return this.original.slice();
  }

  /** The engine client, once the worker has opened the document (null if it failed). */
  get engine(): EngineDocument | null {
    return this.engineDoc;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Attaches the engine; returns false (and disposes it) if the session is already closed. */
  attachEngine(engine: EngineDocument): boolean {
    if (this.disposed) {
      engine.dispose();
      return false;
    }
    this.engineDoc = engine;
    return true;
  }

  /**
   * The engine's text model of a page, cached per session. Rejects when the engine is not
   * available. Chunk C builds the selection overlay on it.
   */
  pageModel(pageIndex: number): Promise<PageTextModel> {
    const engine = this.engineDoc;
    if (!engine) return Promise.reject(new Error('The PDF engine is not available.'));
    let model = this.pageModels.get(pageIndex);
    if (!model) {
      model = engine.extractPage(pageIndex);
      model.catch(() => this.pageModels.delete(pageIndex));
      this.pageModels.set(pageIndex, model);
    }
    return model;
  }

  /** Terminates the engine worker and destroys the PDF.js loading task (document + worker). */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.engineDoc?.dispose();
    this.engineDoc = null;
    this.pageModels.clear();
    await this.destroyLoadingTask().catch(() => undefined);
  }
}

let active: DocumentSession | null = null;

export function getActiveSession(): DocumentSession | null {
  return active;
}

/** Makes `next` the active session and disposes the previous one. */
export function replaceActiveSession(next: DocumentSession | null): Promise<void> {
  const previous = active;
  active = next;
  return previous && previous !== next ? previous.dispose() : Promise.resolve();
}

/** The active session for the document shown in the store, or null. */
export function useDocumentSession(): DocumentSession | null {
  const id = useEditorStore((s) => s.document?.id ?? null);
  return id !== null && active?.id === id ? active : null;
}
