import { afterEach, describe, expect, it } from 'vitest';
import type { DocumentInfo, EngineDocument } from '@/lib/pdf/engine/types';
import { createEditorStore } from '@/stores/editor-store';
import { closeDocument, loadDocument, type LoadDependencies } from './load-document';
import { getActiveSession, type PdfDocumentLike } from './session';

const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n%fake\n');

function pdfFile(name = 'a.pdf', bytes: Uint8Array = PDF_BYTES): File {
  return new File([bytes.slice()], name, { type: 'application/pdf' });
}

function fakePdf(numPages: number) {
  const pdf = {
    numPages,
    getPage: async (n: number) => ({
      rotate: n === 2 ? 90 : 0,
      getViewport: () => (n === 2 ? { width: 792, height: 612 } : { width: 612, height: 792 }),
    }),
  };
  return pdf;
}

const INFO: DocumentInfo = {
  pageCount: 2,
  pages: [],
  encrypted: false,
  signed: false,
  editable: true,
  warnings: [],
};

function fakeEngine(info: DocumentInfo = INFO) {
  const engine = { info, disposed: false, dispose: () => (engine.disposed = true) };
  return engine;
}

interface Harness {
  deps: LoadDependencies;
  handles: { destroyed: boolean }[];
  openPdfCalls: Uint8Array[];
  engineCalls: number;
}

function harness(
  options: {
    pdf?: ReturnType<typeof fakePdf>;
    pdfError?: unknown;
    passwordUsed?: boolean;
    engine?: Promise<ReturnType<typeof fakeEngine>>;
    classify?: 'password-cancelled' | 'invalid' | 'other';
  } = {},
): Harness {
  const h: Harness = {
    handles: [],
    openPdfCalls: [],
    engineCalls: 0,
    deps: {
      openPdf: (bytes) => {
        h.openPdfCalls.push(bytes.slice());
        const handle = { destroyed: false };
        h.handles.push(handle);
        return {
          promise: options.pdfError
            ? Promise.reject(options.pdfError)
            : Promise.resolve((options.pdf ?? fakePdf(2)) as unknown as PdfDocumentLike),
          destroy: async () => {
            handle.destroyed = true;
          },
          passwordUsed: () => options.passwordUsed ?? false,
        };
      },
      openEngine: () => {
        h.engineCalls += 1;
        return (options.engine ??
          Promise.resolve(fakeEngine())) as unknown as Promise<EngineDocument>;
      },
      classifyOpenError: () => options.classify ?? 'other',
      requestPassword: async () => null,
      createId: () => `doc-${h.handles.length}`,
    },
  };
  return h;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(async () => {
  await closeDocument(createEditorStore());
});

describe('loadDocument', () => {
  it('publishes page metadata, then the engine info', async () => {
    const store = createEditorStore();
    const h = harness();
    const session = await loadDocument(pdfFile(), store, h.deps);
    const doc = store.getState().document;
    expect(doc).toMatchObject({ fileName: 'a.pdf', pageCount: 2, passwordProtected: false });
    expect(doc?.pages).toEqual([
      { width: 612, height: 792, rotate: 0 },
      { width: 792, height: 612, rotate: 90 },
    ]);
    await flush();
    expect(store.getState().document?.engine.status).toBe('ready');
    expect(session?.engine).not.toBeNull();
    expect(getActiveSession()).toBe(session);
  });

  it('keeps an immutable copy of the original bytes', async () => {
    const store = createEditorStore();
    const session = await loadDocument(pdfFile(), store, harness().deps);
    if (!session) throw new Error('not loaded');
    const copy = session.originalBytes();
    copy.fill(0);
    expect(session.originalBytes()).toEqual(PDF_BYTES);
  });

  it('rejects files without a PDF header before PDF.js sees them', async () => {
    const store = createEditorStore();
    const h = harness();
    const bytes = new TextEncoder().encode('This is a plain text file, not a PDF.');
    expect(await loadDocument(pdfFile('fake.pdf', bytes), store, h.deps)).toBeNull();
    expect(store.getState()).toMatchObject({ status: 'error', error: { code: 'NOT_A_PDF' } });
    expect(h.openPdfCalls).toHaveLength(0);
  });

  it('enforces the page limit after loading and releases PDF.js', async () => {
    const store = createEditorStore();
    const h = harness({ pdf: fakePdf(101) });
    expect(await loadDocument(pdfFile(), store, h.deps)).toBeNull();
    expect(store.getState().error).toEqual({
      code: 'TOO_MANY_PAGES',
      message: 'This PDF has 101 pages. The maximum is 100 pages.',
    });
    expect(h.handles[0]?.destroyed).toBe(true);
    expect(h.engineCalls).toBe(0);
  });

  it('reports a cancelled password prompt', async () => {
    const store = createEditorStore();
    const h = harness({ pdfError: new Error('cancelled'), classify: 'password-cancelled' });
    await loadDocument(pdfFile('locked.pdf'), store, h.deps);
    expect(store.getState().error?.code).toBe('PASSWORD_REQUIRED');
    expect(h.handles[0]?.destroyed).toBe(true);
  });

  it('reports damaged files', async () => {
    const store = createEditorStore();
    const h = harness({ pdfError: new Error('Invalid PDF'), classify: 'invalid' });
    await loadDocument(pdfFile('broken.pdf'), store, h.deps);
    expect(store.getState().error).toMatchObject({ code: 'CORRUPT' });
    expect(store.getState().error?.message).toContain('broken.pdf');
  });

  it('marks password-protected documents', async () => {
    const store = createEditorStore();
    await loadDocument(pdfFile(), store, harness({ passwordUsed: true }).deps);
    expect(store.getState().document?.passwordProtected).toBe(true);
  });

  it('keeps the document viewable when the engine cannot open it', async () => {
    const store = createEditorStore();
    const h = harness({
      engine: Promise.reject(new Error('The PDF file is damaged and cannot be read.')),
    });
    await loadDocument(pdfFile(), store, h.deps);
    await flush();
    const doc = store.getState().document;
    expect(store.getState().status).toBe('ready');
    expect(doc?.engine).toEqual({
      status: 'failed',
      reason:
        'Editing is disabled because the PDF could not be analysed: The PDF file is damaged and cannot be read.',
    });
  });

  it('disposes the previous session (PDF.js and engine) when a new file is opened', async () => {
    const store = createEditorStore();
    const firstEngine = fakeEngine();
    const first = harness({ pdf: fakePdf(1), engine: Promise.resolve(firstEngine) });
    await loadDocument(pdfFile('one.pdf'), store, first.deps);
    await flush();
    await loadDocument(pdfFile('two.pdf'), store, harness().deps);
    await flush();
    expect(first.handles[0]?.destroyed).toBe(true);
    expect(firstEngine.disposed).toBe(true);
    expect(store.getState().document?.fileName).toBe('two.pdf');
  });

  it('disposes an engine that arrives after the document was closed', async () => {
    const store = createEditorStore();
    let resolveEngine!: (e: ReturnType<typeof fakeEngine>) => void;
    const engine = fakeEngine();
    const h = harness({ engine: new Promise((r) => (resolveEngine = r)) });
    await loadDocument(pdfFile(), store, h.deps);
    await closeDocument(store);
    resolveEngine(engine);
    await flush();
    expect(engine.disposed).toBe(true);
    expect(store.getState().document).toBeNull();
  });

  it('ignores a slower load that was superseded', async () => {
    const store = createEditorStore();
    let resolvePdf!: (pdf: PdfDocumentLike) => void;
    const slow = harness();
    const slowHandle = { destroyed: false };
    slow.deps.openPdf = () => ({
      promise: new Promise((r) => (resolvePdf = r)),
      destroy: async () => {
        slowHandle.destroyed = true;
      },
      passwordUsed: () => false,
    });
    const first = loadDocument(pdfFile('slow.pdf'), store, slow.deps);
    await flush();
    await loadDocument(pdfFile('fast.pdf'), store, harness().deps);
    resolvePdf(fakePdf(1) as unknown as PdfDocumentLike);
    expect(await first).toBeNull();
    expect(slowHandle.destroyed).toBe(true);
    expect(store.getState().document?.fileName).toBe('fast.pdf');
  });
});
