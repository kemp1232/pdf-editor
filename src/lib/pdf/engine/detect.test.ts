import { PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { latin1Bytes } from '@/lib/pdf/content/serialize';
import { findMissingContent, isSigned, looksLikePdf } from './detect';

describe('looksLikePdf', () => {
  it('accepts a header within the first 1024 bytes', () => {
    expect(looksLikePdf(latin1Bytes('%PDF-1.7\n'))).toBe(true);
    expect(looksLikePdf(latin1Bytes(`${' '.repeat(500)}%PDF-1.4`))).toBe(true);
  });

  it('rejects other content', () => {
    expect(looksLikePdf(latin1Bytes('hello'))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
    expect(looksLikePdf(latin1Bytes(`${' '.repeat(1100)}%PDF-1.4`))).toBe(false);
  });
});

describe('findMissingContent', () => {
  it('finds dangling content references', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const page = doc.addPage();
    expect(findMissingContent(doc.context, page.node)).toBeNull();
    const stream = doc.context.register(doc.context.flateStream('q Q'));
    page.node.set(PDFName.of('Contents'), stream);
    expect(findMissingContent(doc.context, page.node)).toBeNull();
    page.node.set(PDFName.of('Contents'), doc.context.obj([stream, PDFRef.of(999)]));
    expect(findMissingContent(doc.context, page.node)).toMatch(/missing/);
    page.node.set(PDFName.of('Contents'), PDFRef.of(998));
    expect(findMissingContent(doc.context, page.node)).toMatch(/missing/);
  });
});

describe('isSigned', () => {
  it('detects signature permissions and nested signed fields', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    expect(isSigned(doc)).toBe(false);
    const sig = doc.context.obj({ Type: 'Sig' });
    const kid = doc.context.register(doc.context.obj({ V: sig }));
    const parent = doc.context.register(doc.context.obj({ FT: 'Sig', Kids: [kid] }));
    doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [parent] }));
    expect(isSigned(doc)).toBe(true);

    const unsigned = await PDFDocument.create({ updateMetadata: false });
    const empty = unsigned.context.register(unsigned.context.obj({ FT: 'Sig' }));
    unsigned.catalog.set(PDFName.of('AcroForm'), unsigned.context.obj({ Fields: [empty] }));
    expect(isSigned(unsigned)).toBe(false);
    unsigned.catalog.set(PDFName.of('Perms'), unsigned.context.obj({ DocMDP: {} }));
    expect(isSigned(unsigned)).toBe(true);
  });
});
