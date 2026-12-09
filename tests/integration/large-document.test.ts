/**
 * The engine on the 100-page performance document (generated in memory, about 42 MB):
 * one edit is applied and verified, unedited pages keep byte-identical content, and the
 * time stays well inside the budget. Times are printed for the record.
 */
import { PDFDocument } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { pageContentBytes } from '@/lib/pdf/engine/extract';
import { buildLargeDocument } from '../../scripts/fixtures/build-fixtures';
import { countInFile, errors, openBytes, textBytes } from '../helpers/edit-harness';
import { pdfjsExtract } from '../helpers/pdfjs-node';

let input: Uint8Array;

beforeAll(async () => {
  input = await buildLargeDocument();
});

async function contents(bytes: Uint8Array): Promise<Uint8Array[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((page) => pageContentBytes(doc.context, page));
}

describe('large document', () => {
  it('edits one page of a 100-page, ~42 MB document and leaves the other pages untouched', async () => {
    expect(input.length).toBeGreaterThan(40 * 1024 * 1024);
    let started = performance.now();
    const doc = await openBytes(input);
    const openMs = performance.now() - started;
    expect(doc.info.pageCount).toBe(100);

    const model = await doc.extractPage(49);
    const heading = model.lines.find((l) => l.text === 'Large document page 50');
    if (!heading) throw new Error('heading not found');
    started = performance.now();
    const first = await doc.apply([
      { kind: 'replace', id: 'op-1', pageIndex: 49, target: heading.spans, text: 'Edited page 50' },
    ]);
    const firstMs = performance.now() - started;
    started = performance.now();
    const second = await doc.apply([
      { kind: 'replace', id: 'op-1', pageIndex: 49, target: heading.spans, text: 'Edited page 50' },
    ]);
    const secondMs = performance.now() - started;
    doc.dispose();
    console.log(
      `[perf] engine open ${Math.round(openMs)} ms, apply ${Math.round(firstMs)} ms (first), ${Math.round(secondMs)} ms (repeat)`,
    );
    expect(errors(first.issues)).toEqual([]);
    const bytes = first.bytes;
    if (!bytes) throw new Error('no output');
    expect(second.bytes).toEqual(bytes);
    expect(firstMs).toBeLessThan(10_000);

    const before = await contents(input);
    const after = await contents(bytes);
    expect(after).toHaveLength(100);
    after.forEach((content, i) => {
      if (i === 49) expect(content).not.toEqual(before[i]);
      else expect(content).toEqual(before[i]);
    });
    const pages = await pdfjsExtract(bytes);
    const text = (i: number) => (pages[i]?.items ?? []).map((item) => item.str).join(' ');
    expect(text(49)).toContain('Edited page 50');
    expect(text(49)).not.toContain('Large document page 50');
    expect(text(48)).toContain('Large document page 49');
    expect(countInFile(bytes, textBytes('Large document page 50'))).toBe(0);
    expect(countInFile(bytes, textBytes('Large document page 51'))).toBe(1);
  });
});
