import { describe, expect, it } from 'vitest';
import { EngineClient, EngineDisposedError } from '@/lib/pdf/engine/client';
import {
  EngineError,
  type DocumentInfo,
  type EngineDocument,
  type PageTextModel,
} from '@/lib/pdf/engine/types';
import { FakeEngineWorker } from '../helpers/fake-engine-worker';

const INFO: DocumentInfo = {
  pageCount: 2,
  pages: [],
  encrypted: false,
  signed: false,
  editable: true,
  warnings: [],
};

function fakeDocument(overrides: Partial<EngineDocument> = {}): EngineDocument & {
  disposed: boolean;
  seenBytes: Uint8Array | null;
} {
  const doc = {
    info: INFO,
    disposed: false,
    seenBytes: null as Uint8Array | null,
    extractPage: async (pageIndex: number): Promise<PageTextModel> => {
      if (pageIndex >= 2) throw new EngineError('PAGE_OUT_OF_RANGE', `No page ${pageIndex + 1}.`);
      return {
        pageIndex,
        runs: [],
        words: [],
        lines: [],
        blocks: [],
        imageOnly: pageIndex === 1,
        editable: true,
      };
    },
    planFont: async () => ({ source: 'original' as const, fontLabel: 'Helvetica', fontKey: 'k' }),
    measure: async (text: string) => ({ width: text.length * 5, ascent: 7, descent: -2 }),
    validate: async () => [],
    apply: async () => ({ bytes: new Uint8Array([1, 2, 3]), issues: [] }),
    dispose() {
      doc.disposed = true;
    },
    ...overrides,
  };
  return doc;
}

function setup(doc = fakeDocument()) {
  const worker = new FakeEngineWorker(async (bytes) => {
    doc.seenBytes = bytes;
    return doc;
  });
  return {
    worker,
    doc,
    open: (bytes: Uint8Array) =>
      EngineClient.open(bytes, { createWorker: () => worker, fontBaseUrl: '/app/' }),
  };
}

describe('EngineClient', () => {
  it('opens a document and returns its info without detaching the caller bytes', async () => {
    const { worker, doc, open } = setup();
    const bytes = new Uint8Array([37, 80, 68, 70, 45]);
    const client = await open(bytes);
    expect(client.info).toEqual(INFO);
    expect(bytes.byteLength).toBe(5);
    expect(Array.from(doc.seenBytes ?? [])).toEqual([37, 80, 68, 70, 45]);
    expect(worker.requests[0]).toMatchObject({ method: 'open', fontBaseUrl: '/app/' });
  });

  it('forwards extractPage and returns the page model', async () => {
    const { worker, open } = setup();
    const client = await open(new Uint8Array([1]));
    const page = await client.extractPage(1);
    expect(page.pageIndex).toBe(1);
    expect(page.imageOnly).toBe(true);
    expect(worker.requests.at(-1)).toMatchObject({ method: 'extractPage', pageIndex: 1 });
  });

  it('exposes planFont, measure, validate and apply', async () => {
    const { worker, open } = setup();
    const client = await open(new Uint8Array([1]));
    const style = {
      family: 'sans' as const,
      bold: false,
      italic: false,
      size: 12,
      color: { r: 0, g: 0, b: 0 },
    };
    const plan = await client.planFont(0, null, 'Hi', style);
    expect(plan.fontLabel).toBe('Helvetica');
    expect(await client.measure('Hi', style, plan)).toEqual({ width: 10, ascent: 7, descent: -2 });
    const target = { pageIndex: 0, spans: [{ runId: 'p0:c:o3', start: 0, end: 2 }] };
    await client.measure('Hi', style, plan, target);
    expect(worker.requests.at(-1)).toMatchObject({ method: 'measure', target });
    expect(await client.validate([])).toEqual([]);
    const result = await client.apply([]);
    expect(Array.from(result.bytes ?? [])).toEqual([1, 2, 3]);
  });

  it('rebuilds EngineError with its code', async () => {
    const { open } = setup();
    const client = await open(new Uint8Array([1]));
    const error = await client.extractPage(5).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe('PAGE_OUT_OF_RANGE');
  });

  it('matches responses to requests by id when they complete out of order', async () => {
    const { worker, open } = setup();
    const client = await open(new Uint8Array([1]));
    worker.holdMethod = 'extractPage';
    const slow = client.extractPage(0);
    worker.holdMethod = null;
    const fast = client.measure(
      'abc',
      { family: 'sans', bold: false, italic: false, size: 1, color: { r: 0, g: 0, b: 0 } },
      { source: 'original', fontLabel: '', fontKey: '' },
    );
    expect((await fast).width).toBe(15);
    await worker.release();
    expect((await slow).pageIndex).toBe(0);
  });

  it('dispose terminates the worker and rejects pending and later calls', async () => {
    const { worker, open } = setup();
    const client = await open(new Uint8Array([1]));
    worker.holdMethod = 'extractPage';
    const pending = client.extractPage(0);
    client.dispose();
    await expect(pending).rejects.toBeInstanceOf(EngineDisposedError);
    await expect(client.extractPage(0)).rejects.toBeInstanceOf(EngineDisposedError);
    expect(worker.terminated).toBe(true);
    expect(client.isDisposed).toBe(true);
  });

  it('rejects pending calls when the worker reports an error', async () => {
    const { worker, open } = setup();
    const client = await open(new Uint8Array([1]));
    worker.holdMethod = 'validate';
    const pending = client.validate([]);
    worker.emitError();
    await expect(pending).rejects.toThrow('could not be started');
    expect(worker.terminated).toBe(true);
  });

  it('terminates the worker when opening fails', async () => {
    const worker = new FakeEngineWorker(async () => {
      throw new EngineError('NOT_A_PDF', 'The file is not a PDF document.');
    });
    const error = await EngineClient.open(new Uint8Array([1]), {
      createWorker: () => worker,
    }).catch((e: unknown) => e);
    expect((error as EngineError).code).toBe('NOT_A_PDF');
    expect(worker.terminated).toBe(true);
  });
});
