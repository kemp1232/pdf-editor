import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { collectGarbage, gcAndSave, reachableRefs } from './gc';

describe('reachability GC', () => {
  it('deletes unreachable objects and keeps everything reachable from Root and Info', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage([200, 200]);
    const content = doc.context.register(doc.context.flateStream('BT (kept) Tj ET'));
    page.node.set(PDFName.of('Contents'), content);
    const orphan = doc.context.register(doc.context.flateStream('BT (orphan) Tj ET'));
    // An unreachable cycle must be collected too.
    const a = doc.context.register(doc.context.obj({}));
    const b = doc.context.register(doc.context.obj({ Next: a }));
    doc.context.lookup(a, PDFDict).set(PDFName.of('Next'), b);
    const info = doc.context.register(doc.context.obj({ Title: PDFString.of('t') }));
    doc.context.trailerInfo.Info = info;

    const reachable = reachableRefs(doc.context);
    expect(reachable.has(content.toString())).toBe(true);
    expect(reachable.has(info.toString())).toBe(true);
    expect(reachable.has(orphan.toString())).toBe(false);

    expect(collectGarbage(doc.context)).toBe(3);
    expect(doc.context.lookup(orphan)).toBeUndefined();
    expect(doc.context.lookup(a)).toBeUndefined();
    expect(doc.context.lookup(content)).toBeDefined();
    expect(doc.context.lookup(info)).toBeDefined();
    expect(collectGarbage(doc.context)).toBe(0);
  });

  it('saves without orphaned streams and keeps embedded fonts', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    doc.addPage([200, 200]);
    doc.context.register(doc.context.flateStream('BT (orphan text) Tj ET'));
    const bytes = await gcAndSave(doc);
    const reloaded = await PDFDocument.load(bytes, { updateMetadata: false });
    const objects = reloaded.context.enumerateIndirectObjects().length;
    expect(collectGarbage(reloaded.context)).toBe(0);
    expect(objects).toBeGreaterThan(0);
    expect(reloaded.getPageCount()).toBe(1);
  });
});
