import { describe, expect, it, vi } from 'vitest';
import { buildAddOp, buildDeleteOp, buildReplaceOp } from '@/features/editor/edit-ops';
import type { ApplyResult, DocumentInfo, EditOperation, OpIssue } from '@/lib/pdf/engine/types';
import { createEditorStore } from '@/stores/editor-store';
import {
  EDITS_DURING_EXPORT_WARNING,
  createExportController,
  type ExportControllerDeps,
} from './export-controller';
import { buildExport, describeOp, type ExportEngine } from './export-pipeline';

const ORIGINAL = Uint8Array.from([37, 80, 68, 70, 45, 1, 2, 3]);
const EDITED = Uint8Array.from([37, 80, 68, 70, 45, 9, 9]);
const STYLE = {
  family: 'sans' as const,
  bold: false,
  italic: false,
  size: 12,
  color: { r: 0, g: 0, b: 0 },
};

function info(signed = false): DocumentInfo {
  return {
    pageCount: 2,
    pages: [],
    encrypted: false,
    signed,
    editable: true,
    warnings: [],
  };
}

function fakeEngine(overrides: Partial<ExportEngine> = {}) {
  return {
    validate: vi.fn<(ops: EditOperation[]) => Promise<OpIssue[]>>(async () => []),
    apply: vi.fn<(ops: EditOperation[]) => Promise<ApplyResult>>(async () => ({
      bytes: EDITED.slice(),
      issues: [],
    })),
    ...overrides,
  };
}

function setup({
  engine = fakeEngine() as ExportEngine | null,
  signed = false,
  pageCount = 2,
  countPages = vi.fn(async () => pageCount),
  renderImages,
}: {
  engine?: ExportEngine | null;
  signed?: boolean;
  pageCount?: number;
  countPages?: ExportControllerDeps['countPages'];
  renderImages?: ExportControllerDeps['renderImages'];
} = {}) {
  const editor = createEditorStore();
  editor.getState().documentLoaded({
    id: 'doc-1',
    fileName: 'Quarterly Report.PDF',
    fileSize: ORIGINAL.length,
    pageCount: 2,
    pages: [
      { width: 612, height: 792, rotate: 0 },
      { width: 612, height: 792, rotate: 0 },
    ],
    passwordProtected: false,
  });
  editor.getState().engineReady('doc-1', info(signed));
  const originalBytes = vi.fn(() => ORIGINAL.slice());
  const download = vi.fn<(bytes: Uint8Array, name: string, mimeType?: string) => void>();
  const focusOp = vi.fn<(opId: string) => void>();
  const controller = createExportController({
    editor,
    session: () => ({ id: 'doc-1', engine, originalBytes }),
    countPages,
    download,
    focusOp,
    renderImages,
  });
  return { editor, controller, download, focusOp, originalBytes, countPages };
}

const replace = buildReplaceOp('op-1', 0, [{ runId: 'p0:c:o1', start: 0, end: 3 }], 'New text');
const added = buildAddOp('op-2', 1, 'Note', STYLE, { x: 10, y: 10 });

describe('export controller', () => {
  it('without edits downloads the original bytes unchanged (no engine call)', async () => {
    const engine = fakeEngine();
    const { controller, download, countPages } = setup({ engine });
    await controller.start();
    const step = controller.store.getState().step;
    expect(step).toMatchObject({ kind: 'ready', unchanged: true });
    expect(engine.validate).not.toHaveBeenCalled();
    expect(engine.apply).not.toHaveBeenCalled();
    expect(countPages).not.toHaveBeenCalled();
    expect(controller.download('')).toBe('Quarterly Report-edited.pdf');
    const [bytes, name] = download.mock.calls[0] ?? [];
    expect(name).toBe('Quarterly Report-edited.pdf');
    expect(Array.from(bytes ?? [])).toEqual(Array.from(ORIGINAL));
  });

  it('validates, applies and re-checks the page count, then downloads under a custom name', async () => {
    const engine = fakeEngine();
    const { editor, controller, download, countPages } = setup({ engine });
    editor.getState().commitOps([replace, added]);
    expect(editor.getState().dirty).toBe(true);
    await controller.start();
    expect(engine.validate).toHaveBeenCalledWith([replace, added]);
    expect(engine.apply).toHaveBeenCalledWith([replace, added]);
    expect(countPages).toHaveBeenCalledTimes(1);
    expect(controller.store.getState().step).toMatchObject({
      kind: 'ready',
      unchanged: false,
      defaultFileName: 'Quarterly Report-edited.pdf',
    });

    expect(controller.download('../final/version?.pdf')).toBe('_final_version_.pdf');
    expect(download).toHaveBeenCalledTimes(1);
    expect(Array.from(download.mock.calls[0]?.[0] ?? [])).toEqual(Array.from(EDITED));
    expect(editor.getState().dirty).toBe(false);
    expect(controller.store.getState()).toMatchObject({
      step: { kind: 'idle' },
      toast: { kind: 'success' },
      saved: { documentId: 'doc-1' },
    });
  });

  it('validation errors block the export with one reason per operation and focus the first', async () => {
    const engine = fakeEngine({
      validate: vi.fn(async () => [
        { opId: 'op-2', severity: 'error' as const, code: 'NO_GLYPH', message: 'No font has 漢.' },
        { opId: 'op-1', severity: 'warning' as const, code: 'OVERLAP', message: 'Overlaps.' },
      ]),
    });
    const { editor, controller, download, focusOp } = setup({ engine });
    editor.getState().commitOps([replace, added]);
    await controller.start();
    const step = controller.store.getState().step;
    expect(step.kind).toBe('blocked');
    if (step.kind !== 'blocked') return;
    expect(step.problems).toEqual([
      {
        opId: 'op-2',
        subject: 'Added text “Note” (page 2)',
        code: 'NO_GLYPH',
        message: 'No font has 漢.',
        pageIndex: 1,
      },
    ]);
    expect(engine.apply).not.toHaveBeenCalled();
    expect(focusOp).toHaveBeenCalledWith('op-2');
    expect(download).not.toHaveBeenCalled();
    expect(editor.getState().dirty).toBe(true);
    // Closing the dialog returns to idle; a new export can start.
    controller.cancel();
    expect(controller.store.getState().step.kind).toBe('idle');
  });

  it('null bytes from the engine are an error (document-level issue listed)', async () => {
    const engine = fakeEngine({
      apply: vi.fn(async () => ({
        bytes: null,
        issues: [
          {
            opId: 'document',
            severity: 'error' as const,
            code: 'VERIFICATION_FAILED',
            message: 'The edited PDF failed verification.',
          },
        ],
      })),
    });
    const { editor, controller, download } = setup({ engine });
    editor.getState().commitOps([replace]);
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({
      kind: 'blocked',
      problems: [{ opId: 'document', subject: 'Document', code: 'VERIFICATION_FAILED' }],
    });
    expect(download).not.toHaveBeenCalled();
  });

  it('null bytes without an issue fail the export', async () => {
    const engine = fakeEngine({ apply: vi.fn(async () => ({ bytes: null, issues: [] })) });
    const { editor, controller } = setup({ engine });
    editor.getState().commitOps([replace]);
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({
      kind: 'failed',
      message: 'The engine did not produce a PDF file.',
    });
  });

  it('a page-count mismatch in the independent re-check blocks the download', async () => {
    const { editor, controller, download } = setup({ pageCount: 1 });
    editor.getState().commitOps([replace]);
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({
      kind: 'failed',
      message: 'The exported file has 1 pages instead of 2, so it was not saved.',
    });
    expect(controller.download('x')).toBeNull();
    expect(download).not.toHaveBeenCalled();
  });

  it('an output the independent parser cannot open blocks the download', async () => {
    const { editor, controller } = setup({
      countPages: vi.fn(async () => {
        throw new Error('InvalidPDFException');
      }),
    });
    editor.getState().commitOps([replace]);
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({ kind: 'failed' });
  });

  it('engine failures (worker gone) and a missing engine are reported', async () => {
    const broken = fakeEngine({
      validate: vi.fn(async () => {
        throw new Error('The PDF engine was closed.');
      }),
    });
    const first = setup({ engine: broken });
    first.editor.getState().commitOps([replace]);
    await first.controller.start();
    expect(first.controller.store.getState().step).toMatchObject({
      kind: 'failed',
      message: 'The edits could not be applied: The PDF engine was closed..',
    });

    const second = setup({ engine: null });
    second.editor.getState().commitOps([replace]);
    await second.controller.start();
    expect(second.controller.store.getState().step).toMatchObject({ kind: 'failed' });
  });

  it('a signed document asks for confirmation first; cancel exports nothing', async () => {
    const engine = fakeEngine();
    const { editor, controller, download } = setup({ engine, signed: true });
    editor.getState().commitOps([replace]);
    await controller.start();
    expect(controller.store.getState().step.kind).toBe('confirm-signed');
    expect(engine.apply).not.toHaveBeenCalled();
    controller.cancel();
    expect(controller.store.getState().step.kind).toBe('idle');

    await controller.start();
    await controller.confirmSigned();
    expect(engine.apply).toHaveBeenCalledTimes(1);
    expect(controller.download('signed copy')).toBe('signed copy.pdf');
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('a signed document without edits is saved unchanged without the warning', async () => {
    const { controller } = setup({ signed: true });
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({ kind: 'ready', unchanged: true });
  });

  it('commits an open inline editor first; a blocked editor stops the export', async () => {
    const { editor, controller } = setup();
    editor.getState().openDraft({
      pageIndex: 1,
      op: added,
      committed: null,
      originalText: null,
      base: null,
    });
    await controller.start();
    expect(editor.getState().draft).toBeNull();
    expect(editor.getState().ops).toEqual([added]);
    expect(controller.store.getState().step.kind).toBe('ready');
    controller.cancel();

    editor.getState().openDraft({
      pageIndex: 1,
      op: { ...added, text: 'Bad 漢' },
      committed: added,
      originalText: null,
      base: null,
    });
    editor.getState().setDraftStatus({ error: 'No font has 漢.', notice: null });
    await controller.start();
    expect(controller.store.getState().step).toMatchObject({ kind: 'failed' });
    expect(editor.getState().draft).not.toBeNull();
  });

  it('edits made after the export stay unsaved (dirty)', async () => {
    const { editor, controller } = setup();
    editor.getState().commitOps([replace]);
    await controller.start();
    editor.getState().commitOps([replace, added]);
    controller.download('a');
    expect(editor.getState().dirty).toBe(true);
    editor.getState().undo();
    expect(editor.getState().dirty).toBe(false);
  });

  it('warns in the ready dialog when edits were committed while the export ran', async () => {
    let release: (count: number) => void = () => undefined;
    const countPages = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          release = resolve;
        }),
    );
    const engine = fakeEngine();
    const { editor, controller, download } = setup({ engine, countPages });
    editor.getState().commitOps([replace]);
    const running = controller.start();
    await vi.waitFor(() => expect(countPages).toHaveBeenCalled());
    editor.getState().commitOps([replace, added]);
    release(2);
    await running;
    const step = controller.store.getState().step;
    expect(step).toMatchObject({ kind: 'ready', ops: [replace] });
    expect(step.kind === 'ready' && step.warnings).toEqual([EDITS_DURING_EXPORT_WARNING]);
    controller.download('a');
    expect(download).toHaveBeenCalledTimes(1);
    expect(editor.getState().dirty).toBe(true);
  });

  it('shows no such warning when nothing changed during the export', async () => {
    const { editor, controller } = setup();
    editor.getState().commitOps([replace]);
    await controller.start();
    const step = controller.store.getState().step;
    expect(step.kind === 'ready' && step.warnings).toEqual([]);
  });

  it('ignores a second start while running and drops results for a closed document', async () => {
    let release: (count: number) => void = () => undefined;
    const countPages = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          release = resolve;
        }),
    );
    const engine = fakeEngine();
    const { editor, controller } = setup({ engine, countPages });
    editor.getState().commitOps([replace]);
    const running = controller.start();
    await vi.waitFor(() => expect(countPages).toHaveBeenCalled());
    expect(controller.store.getState().step.kind).toBe('running');
    await controller.start();
    expect(engine.apply).toHaveBeenCalledTimes(1);
    editor.getState().closeDocument();
    release(2);
    await running;
    expect(controller.store.getState().step.kind).toBe('idle');
  });
});

describe('download as image', () => {
  const fakeRenderer = () =>
    vi.fn<NonNullable<ExportControllerDeps['renderImages']>>(async (_bytes, pages, options) =>
      pages.map((pageIndex) => ({
        pageIndex,
        data: Uint8Array.from([137, 80, 78, 71, pageIndex]),
        dpi: options.dpi,
      })),
    );

  it('renders the current page of the exported bytes and leaves the edits unsaved', async () => {
    const renderImages = fakeRenderer();
    const { editor, controller, download } = setup({ renderImages });
    editor.getState().commitOps([replace]);
    editor.getState().goToPage(1);
    await controller.start();
    const name = await controller.downloadImages('Quarterly Report-edited.pdf', {
      format: 'png',
      pages: 'current',
      dpi: 150,
    });
    expect(name).toBe('Quarterly Report-edited.png');
    expect(renderImages).toHaveBeenCalledWith(EDITED, [1], {
      format: 'png',
      pages: 'current',
      dpi: 150,
    });
    expect(download).toHaveBeenCalledWith(
      Uint8Array.from([137, 80, 78, 71, 1]),
      'Quarterly Report-edited.png',
      'image/png',
    );
    // An image is not an editable PDF: the edits stay unsaved.
    expect(editor.getState().dirty).toBe(true);
    expect(controller.store.getState()).toMatchObject({
      step: { kind: 'idle' },
      toast: { kind: 'success', message: 'Saved Quarterly Report-edited.png' },
      saved: null,
    });
  });

  it('saves every page as a ZIP and says when the resolution had to be lowered', async () => {
    const renderImages = vi.fn<NonNullable<ExportControllerDeps['renderImages']>>(
      async (_bytes, pages) =>
        pages.map((pageIndex) => ({ pageIndex, data: Uint8Array.from([1]), dpi: 200 })),
    );
    const { controller, download } = setup({ renderImages });
    await controller.start();
    const name = await controller.downloadImages('scan', {
      format: 'jpeg',
      pages: 'all',
      dpi: 300,
    });
    expect(name).toBe('scan.zip');
    expect(renderImages.mock.calls[0]?.[1]).toEqual([0, 1]);
    expect(download.mock.calls[0]?.[2]).toBe('application/zip');
    expect(controller.store.getState().toast?.message).toBe(
      'Saved scan.zip (2 pages) at 200 dpi (the page is too large for more)',
    );
  });

  it('shows an error when rendering fails and downloads nothing', async () => {
    const renderImages = vi.fn(async () => {
      throw new Error('Out of memory.');
    });
    const { controller, download } = setup({ renderImages });
    await controller.start();
    expect(
      await controller.downloadImages('x', { format: 'png', pages: 'all', dpi: 72 }),
    ).toBeNull();
    expect(download).not.toHaveBeenCalled();
    expect(controller.store.getState().step).toEqual({
      kind: 'failed',
      message: 'The pages could not be saved as images. Out of memory.',
    });
  });

  it('marks the dialog busy while rendering and drops the result when it is cancelled', async () => {
    let finish: () => void = () => undefined;
    const renderImages = vi.fn(
      () =>
        new Promise<{ pageIndex: number; data: Uint8Array; dpi: number }[]>((resolve) => {
          finish = () => resolve([{ pageIndex: 0, data: Uint8Array.from([1]), dpi: 72 }]);
        }),
    );
    const { controller, download } = setup({ renderImages });
    await controller.start();
    const pending = controller.downloadImages('x', { format: 'png', pages: 'current', dpi: 72 });
    expect(controller.store.getState().step).toMatchObject({ kind: 'ready', imageBusy: true });
    // A second request while busy is ignored.
    expect(
      await controller.downloadImages('y', { format: 'png', pages: 'current', dpi: 72 }),
    ).toBeNull();
    controller.cancel();
    finish();
    expect(await pending).toBeNull();
    expect(download).not.toHaveBeenCalled();
    expect(renderImages).toHaveBeenCalledTimes(1);
  });

  it('does nothing without a renderer or a ready export', async () => {
    const { controller } = setup();
    expect(
      await controller.downloadImages('x', { format: 'png', pages: 'current', dpi: 72 }),
    ).toBeNull();
    await controller.start();
    expect(
      await controller.downloadImages('x', { format: 'png', pages: 'current', dpi: 72 }),
    ).toBeNull();
  });
});

describe('export pipeline', () => {
  it('describes operations for error lists', () => {
    expect(describeOp(replace)).toBe('Edited text “New text” (page 1)');
    expect(describeOp(buildDeleteOp('op-3', 2, []))).toBe('Deleted text (page 3)');
    expect(describeOp({ ...added, text: 'x'.repeat(60) })).toBe(
      `Added text “${'x'.repeat(40)}…” (page 2)`,
    );
  });

  it('returns the engine warnings with the bytes', async () => {
    const engine = fakeEngine({
      apply: vi.fn(async () => ({
        bytes: EDITED.slice(),
        issues: [
          { opId: 'op-1', severity: 'warning' as const, code: 'FONT_FALLBACK', message: 'Sans.' },
        ],
      })),
    });
    const outcome = await buildExport({
      ops: [replace],
      engine,
      originalBytes: () => ORIGINAL.slice(),
      expectedPageCount: 1,
      countPages: async () => 1,
    });
    expect(outcome).toMatchObject({ status: 'ok', warnings: [{ code: 'FONT_FALLBACK' }] });
  });
});
