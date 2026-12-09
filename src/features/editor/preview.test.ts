import { describe, expect, it } from 'vitest';
import type { PdfDocumentLike } from '@/features/document/session';
import type { ApplyResult, EditOperation, EngineDocument } from '@/lib/pdf/engine/types';
import { createEditorStore } from '@/stores/editor-store';
import { buildAddOp, buildDeleteOp, buildReplaceOp } from './edit-ops';
import { PreviewController, pagePreviewKey } from './preview';

const STYLE = {
  family: 'sans' as const,
  bold: false,
  italic: false,
  size: 12,
  color: { r: 0, g: 0, b: 0 },
};

function setup(apply: (ops: EditOperation[]) => ApplyResult) {
  const store = createEditorStore();
  store.getState().documentLoaded({
    id: 'doc',
    fileName: 'a.pdf',
    fileSize: 1,
    pageCount: 2,
    pages: [
      { width: 612, height: 792, rotate: 0 },
      { width: 612, height: 792, rotate: 0 },
    ],
    passwordProtected: false,
  });
  const calls: EditOperation[][] = [];
  const engine = {
    apply: async (ops: EditOperation[]) => {
      calls.push(ops);
      return apply(ops);
    },
  } as unknown as EngineDocument;
  const opened: Uint8Array[] = [];
  const destroyed: number[] = [];
  const controller = new PreviewController(
    () => engine,
    store,
    (bytes) => {
      opened.push(bytes);
      const index = opened.length;
      return {
        promise: Promise.resolve({ numPages: 2, id: index } as unknown as PdfDocumentLike),
        destroy: async () => {
          destroyed.push(index);
        },
      };
    },
    0,
  );
  controller.start();
  return { store, controller, calls, opened, destroyed };
}

const ok = (): ApplyResult => ({ bytes: new Uint8Array([1, 2, 3]), issues: [] });
const replace = buildReplaceOp('op-1', 0, [{ runId: 'r', start: 0, end: 3 }], 'New');
const del = buildDeleteOp('op-2', 0, [{ runId: 'r', start: 4, end: 6 }]);
const add = buildAddOp('op-3', 1, 'Added', STYLE, { x: 10, y: 10 });

describe('PreviewController', () => {
  it('applies the ops and renders only the edited pages from the result', async () => {
    const { store, controller, calls } = setup(ok);
    const changes: number[] = [];
    controller.subscribe(() => changes.push(1));
    store.getState().commitOps([replace]);
    await controller.settled();
    expect(calls).toEqual([[replace]]);
    expect(controller.source(0)?.key).toBe(pagePreviewKey([replace], 0));
    expect(controller.source(1)).toBeNull();
    expect(store.getState().processing.status).toBe('idle');
    expect(changes.length).toBeGreaterThan(0);

    // A change on page 2 keeps page 1's cache key (no re-render there).
    const key = controller.source(0)?.key;
    store.getState().commitOps([replace, add]);
    await controller.settled();
    expect(controller.source(0)?.key).toBe(key);
    expect(controller.source(1)).not.toBeNull();

    // Undo back to no ops: every page renders the original again.
    store.getState().undo();
    store.getState().undo();
    await controller.settled();
    expect(controller.source(0)).toBeNull();
    expect(controller.source(1)).toBeNull();
    controller.dispose();
  });

  it('marks a rejected op invalid, previews the others and retries it once changed', async () => {
    const { store, controller, calls } = setup((ops) =>
      ops.some((o) => o.id === 'op-1' && o.kind === 'replace' && o.text === 'New')
        ? {
            bytes: null,
            issues: [{ opId: 'op-1', severity: 'error', code: 'NO_GLYPH', message: 'No glyph' }],
          }
        : ok(),
    );
    store.getState().commitOps([replace, del]);
    await controller.settled();
    expect(calls).toEqual([[replace, del], [del]]);
    expect(store.getState().opIssues['op-1']?.[0]?.code).toBe('NO_GLYPH');
    expect(controller.source(0)?.key).toBe(pagePreviewKey([del], 0));

    const fixed = { ...replace, text: 'Fixed' };
    store.getState().commitOps([fixed, del]);
    await controller.settled();
    expect(calls.at(-1)).toEqual([fixed, del]);
    expect(store.getState().opIssues['op-1']).toBeUndefined();
    controller.dispose();
  });

  it('keeps the last good preview when the document fails to verify', async () => {
    let fail = false;
    const { store, controller } = setup(() =>
      fail
        ? {
            bytes: null,
            issues: [
              {
                opId: 'document',
                severity: 'error',
                code: 'VERIFICATION_FAILED',
                message: 'Verification failed',
              },
            ],
          }
        : ok(),
    );
    store.getState().commitOps([replace]);
    await controller.settled();
    const good = controller.source(0);
    fail = true;
    store.getState().commitOps([replace, del]);
    await controller.settled();
    expect(controller.source(0)).toBe(good);
    expect(store.getState().processing).toEqual({
      status: 'error',
      message: 'Verification failed',
    });
    controller.dispose();
  });

  it('waits for the end of a drag gesture before applying', async () => {
    const { store, controller, calls } = setup(ok);
    store.getState().commitOps([add]);
    await controller.settled();
    store.getState().beginGesture();
    store.getState().updateGesture([{ ...add, origin: { x: 20, y: 10 } }]);
    store.getState().updateGesture([{ ...add, origin: { x: 30, y: 10 } }]);
    await controller.settled();
    expect(calls).toHaveLength(1);
    store.getState().endGesture();
    await controller.settled();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[0]).toMatchObject({ origin: { x: 30, y: 10 } });
    controller.dispose();
  });

  it('keeps at most two preview documents alive and destroys them on dispose', async () => {
    const { store, controller, opened, destroyed } = setup(ok);
    for (const text of ['a', 'b', 'c']) {
      store.getState().commitOps([{ ...replace, text }]);
      await controller.settled();
    }
    expect(opened).toHaveLength(3);
    expect(destroyed).toEqual([1]);
    controller.dispose();
    expect(destroyed.sort()).toEqual([1, 2, 3]);
  });
});
