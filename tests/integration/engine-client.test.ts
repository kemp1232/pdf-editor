import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDF_TO_CSS_UNITS, pageViewport } from '@/lib/geometry/viewport';
import { EngineClient } from '@/lib/pdf/engine/client';
import { openPdfLibDocument } from '@/lib/pdf/engine/pdflib-engine';
import { EngineError } from '@/lib/pdf/engine/types';
import { diskFontLoader } from '../helpers/edit-harness';
import { FakeEngineWorker } from '../helpers/fake-engine-worker';
import { readFixture } from '../helpers/pdfjs-node';

function openClient(name: string): Promise<EngineClient> {
  const worker = new FakeEngineWorker((bytes) =>
    openPdfLibDocument(bytes, { fontLoader: diskFontLoader }),
  );
  return EngineClient.open(readFixture(name), { createWorker: () => worker });
}

describe('engine client over the worker protocol (real engine)', () => {
  it('extracts multipage.pdf pages exactly like the in-process engine', async () => {
    const client = await openClient('multipage.pdf');
    const direct = await openPdfLibDocument(readFixture('multipage.pdf'));
    expect(client.info).toEqual(direct.info);
    for (let i = 0; i < client.info.pageCount; i++) {
      const remote = await client.extractPage(i);
      const local = await direct.extractPage(i);
      expect(remote).toEqual(local);
      expect(remote.runs.length).toBeGreaterThan(0);
      expect(remote.imageOnly).toBe(false);
    }
    client.dispose();
    direct.dispose();
  });

  it('flags image-only pages', async () => {
    const client = await openClient('image-only.pdf');
    const page = await client.extractPage(0);
    expect(page.imageOnly).toBe(true);
    expect(page.runs).toEqual([]);
    client.dispose();
  });

  it('reports encrypted documents as not editable', async () => {
    const client = await openClient('encrypted.pdf');
    expect(client.info.encrypted).toBe(true);
    expect(client.info.editable).toMatchObject({ code: 'ENCRYPTED' });
    client.dispose();
  });

  it('reports signed documents with a warning', async () => {
    const client = await openClient('signed.pdf');
    expect(client.info.signed).toBe(true);
    expect(client.info.warnings.join(' ')).toMatch(/signed/i);
    client.dispose();
  });

  it('rejects non-PDF input with NOT_A_PDF', async () => {
    const error = await openClient('not-a-pdf.pdf').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).code).toBe('NOT_A_PDF');
  });

  it('apply([]) transfers back the original bytes unchanged', async () => {
    const client = await openClient('simple.pdf');
    const result = await client.apply([]);
    expect(result.bytes).toEqual(readFixture('simple.pdf'));
    client.dispose();
  });
});

describe('viewport geometry matches PDF.js', () => {
  it.each(['rotated.pdf', 'multipage.pdf', 'simple.pdf'])(
    'pageViewport(engine PageInfo) equals PDFPageProxy.getViewport for %s',
    async (name) => {
      const bytes = readFixture(name);
      const engine = await openPdfLibDocument(bytes);
      const task = getDocument({ data: bytes.slice(), verbosity: 0 });
      const pdf = await task.promise;
      try {
        for (let i = 0; i < pdf.numPages; i++) {
          const page = await pdf.getPage(i + 1);
          for (const zoom of [0.5, 1, 1.75]) {
            const expected = page.getViewport({ scale: zoom * PDF_TO_CSS_UNITS });
            const info = engine.info.pages[i];
            if (!info) throw new Error(`missing page info ${i}`);
            const actual = pageViewport(info, zoom);
            expect(actual.width).toBeCloseTo(expected.width, 6);
            expect(actual.height).toBeCloseTo(expected.height, 6);
            actual.transform.forEach((v, k) =>
              expect(v).toBeCloseTo(expected.transform[k] ?? NaN, 6),
            );
          }
        }
      } finally {
        await task.destroy();
        engine.dispose();
      }
    },
  );
});
