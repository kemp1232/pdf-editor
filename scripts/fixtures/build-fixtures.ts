/**
 * Builds the synthetic, deterministic PDF fixtures used by the engine tests.
 * Every fixture is generated from code (no external documents). Content streams are
 * written by hand so the tests control the exact operators.
 */
import { createHash } from 'node:crypto';
import fontkit from '@pdf-lib/fontkit';
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  degrees,
  type PDFContext,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib';

export type FixtureSet = Record<string, Uint8Array>;

/** pdf-lib's (unexported) literal dictionary type accepted by `context.obj`. */
type LiteralDict = NonNullable<Parameters<PDFContext['flateStream']>[1]>;

interface PageOptions {
  size?: [number, number];
  mediaBox?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotate?: number;
}

async function newDoc(): Promise<PDFDocument> {
  return PDFDocument.create({ updateMetadata: false });
}

function helvetica(doc: PDFDocument, baseFont = 'Helvetica'): PDFRef {
  return doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: baseFont,
      Encoding: 'WinAnsiEncoding',
    }),
  );
}

function addPage(
  doc: PDFDocument,
  content: string,
  resources: LiteralDict,
  options: PageOptions = {},
): PDFPage {
  const page = doc.addPage(options.size ?? [612, 792]);
  if (options.mediaBox) page.setMediaBox(...options.mediaBox);
  if (options.cropBox) page.setCropBox(...options.cropBox);
  if (options.rotate) page.setRotation(degrees(options.rotate));
  const contentRef = doc.context.register(doc.context.flateStream(content));
  page.node.set(PDFName.of('Contents'), contentRef);
  page.node.set(PDFName.of('Resources'), doc.context.obj(resources));
  return page;
}

async function save(doc: PDFDocument, useObjectStreams = true): Promise<Uint8Array> {
  return doc.save({ useObjectStreams, updateFieldAppearances: false });
}

function grayImageBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      out[i] = (x * 32) % 256;
      out[i + 1] = (y * 32) % 256;
      out[i + 2] = 160;
    }
  }
  return out;
}

function imageXObject(doc: PDFDocument): PDFRef {
  return doc.context.register(
    doc.context.flateStream(grayImageBytes(8, 8), {
      Type: 'XObject',
      Subtype: 'Image',
      Width: 8,
      Height: 8,
      ColorSpace: 'DeviceRGB',
      BitsPerComponent: 8,
    }),
  );
}

async function simple(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const f2 = helvetica(doc, 'Helvetica-Bold');
  addPage(
    doc,
    [
      'BT /F2 20 Tf 72 720 Td (Simple Document) Tj ET',
      'BT /F1 12 Tf 14 TL 72 680 Td',
      '(The quick brown fox jumps over the lazy dog.) Tj',
      'T* (Pack my box with five dozen liquor jugs.) Tj',
      'T* (How vexingly quick daft zebras jump.) Tj',
      'ET',
      'BT /F1 10 Tf 72 100 Td (Footer note) Tj ET',
    ].join('\n'),
    { Font: { F1: f1, F2: f2 } },
  );
  return save(doc);
}

async function multipage(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  for (let n = 1; n <= 3; n++) {
    addPage(
      doc,
      [
        `BT /F1 18 Tf 72 720 Td (Page ${n} of 3) Tj ET`,
        `BT /F1 12 Tf 16 TL 72 680 Td (Section ${n} first line) Tj T* (Section ${n} second line) Tj ET`,
      ].join('\n'),
      { Font: { F1: f1 } },
    );
  }
  return save(doc);
}

async function embeddedFont(fontBytes: Uint8Array, dropToUnicode: boolean): Promise<Uint8Array> {
  const doc = await newDoc();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, {
    subset: true,
    customName: 'EMBDAA+LiberationSans',
  });
  const lines = ['Embedded font sample', 'Héllo wörld Ωμέγα', 'Second line here'];
  const content = [
    'BT /F1 14 Tf 18 TL 72 700 Td',
    ...lines.map((line, i) => `${i > 0 ? 'T* ' : ''}${font.encodeText(line).toString()} Tj`),
    'ET',
  ].join('\n');
  addPage(doc, content, { Font: { F1: font.ref } });
  const bytes = await save(doc);
  if (!dropToUnicode) return bytes;
  const reloaded = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const [, object] of reloaded.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.get(PDFName.of('Subtype')) === PDFName.of('Type0')) {
      object.delete(PDFName.of('ToUnicode'));
    }
  }
  return save(reloaded);
}

async function fragmented(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const times = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Times-Roman',
      Encoding: {
        Type: 'Encoding',
        BaseEncoding: 'WinAnsiEncoding',
        Differences: [128, 'Euro', 'bullet'],
      },
    }),
  );
  addPage(
    doc,
    [
      'BT /F1 14 Tf 72 720 Td [(H) 20 (ello) -278 (W) 30 (orld)] TJ ET',
      'BT /F1 14 Tf 72 690 Td (Par) Tj (ti) Tj (tion) Tj ( done) Tj ET',
      'BT /F1 12 Tf 16 TL 72 660 Td (First quoted) Tj (Second via quote) \' 3 0.5 (Third via dquote) " ET',
      'BT /F1 12 Tf 2 Tc 90 Tz 72 600 Td (Spaced and scaled) Tj ET',
      'BT /F1 12 Tf 5 Ts 72 580 Td (Raised) Tj ET',
      `BT /F2 12 Tf 72 560 Td (${String.fromCharCode(0x80)}100 ${String.fromCharCode(0x81)} item) Tj ET`,
    ].join('\n'),
    { Font: { F1: f1, F2: times } },
  );
  return save(doc);
}

async function duplicates(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  addPage(
    doc,
    [
      'BT /F1 16 Tf 72 720 Td (Invoice) Tj ET',
      'BT /F1 12 Tf 72 650 Td (Total: 100) Tj ET',
      'BT /F1 16 Tf 350 500 Td (Invoice) Tj ET',
      'BT /F1 12 Tf 350 430 Td (Total: 100) Tj ET',
      'BT /F1 16 Tf 72 200 Td (Invoice) Tj ET',
    ].join('\n'),
    { Font: { F1: f1 } },
  );
  addPage(doc, 'BT /F1 16 Tf 72 720 Td (Invoice) Tj ET', { Font: { F1: f1 } });
  return save(doc);
}

async function coloredBackground(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  addPage(
    doc,
    [
      '0.95 0.85 0.2 rg 60 640 400 80 re f',
      '0.2 0.5 0.9 rg 60 520 400 80 re f',
      'BT /F1 18 Tf 0 0 0.6 rg 80 670 Td (Blue text on yellow) Tj ET',
      'BT /F1 18 Tf 1 g 80 550 Td (White text on blue) Tj ET',
      'BT /F1 12 Tf 0 0 0 1 k 80 480 Td (CMYK black text) Tj ET',
    ].join('\n'),
    { Font: { F1: f1 } },
  );
  return save(doc);
}

async function images(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const im = imageXObject(doc);
  const inline = String.fromCharCode(...Array.from({ length: 16 }, (_, i) => i * 16));
  addPage(
    doc,
    [
      'q 200 0 0 200 72 450 cm /Im0 Do Q',
      'q 100 0 0 100 350 550 cm /Im0 Do Q',
      '0.8 0 0 RG 2 w 60 430 480 240 re S 72 420 m 540 420 l S',
      `q 40 0 0 40 450 450 cm BI /W 4 /H 4 /CS /G /BPC 8 ID ${inline} EI Q`,
      'BT /F1 12 Tf 72 400 Td (Caption below the image) Tj ET',
      'BT /F1 12 Tf 350 520 Td (Side note) Tj ET',
    ].join('\n'),
    { Font: { F1: f1 }, XObject: { Im0: im } },
  );
  return save(doc);
}

async function imageOnly(): Promise<Uint8Array> {
  const doc = await newDoc();
  const im = imageXObject(doc);
  addPage(doc, 'q 540 0 0 720 36 36 cm /Im0 Do Q', { XObject: { Im0: im } });
  return save(doc);
}

async function rotated(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  addPage(
    doc,
    [
      'BT /F1 14 Tf 72 700 Td (Rotated page heading) Tj ET',
      'BT /F1 12 Tf 72 670 Td (Body text on a rotated page) Tj ET',
      'BT /F1 12 Tf 0.7071 0.7071 -0.7071 0.7071 200 300 Tm (Diagonal text) Tj ET',
    ].join('\n'),
    { Font: { F1: f1 } },
    { cropBox: [50, 40, 512, 712], rotate: 90 },
  );
  addPage(
    doc,
    'BT /F1 14 Tf 172 800 Td (Offset media box) Tj ET',
    { Font: { F1: f1 } },
    { mediaBox: [100, 100, 612, 792], rotate: 180 },
  );
  return save(doc);
}

async function type3(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const proc = (body: string) =>
    doc.context.register(doc.context.flateStream(`600 0 0 0 500 700 d1\n${body}`));
  const t3 = doc.context.register(
    doc.context.obj({
      Type: 'Font',
      Subtype: 'Type3',
      FontBBox: [0, 0, 500, 700],
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      CharProcs: {
        A: proc('0 0 500 700 re f'),
        B: proc('0 0 500 350 re f 0 350 250 350 re f'),
        C: proc('0 0 100 700 re f 0 0 500 100 re f'),
      },
      Encoding: { Type: 'Encoding', Differences: [65, 'A', 'B', 'C'] },
      FirstChar: 65,
      LastChar: 67,
      Widths: [600, 600, 600],
      Resources: {},
    }),
  );
  addPage(
    doc,
    ['BT /T3 24 Tf 72 700 Td (ABC) Tj ET', 'BT /F1 12 Tf 72 650 Td (Regular text) Tj ET'].join(
      '\n',
    ),
    { Font: { F1: f1, T3: t3 } },
  );
  return save(doc);
}

async function formXObject(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const form = doc.context.register(
    doc.context.flateStream(
      'BT /F1 14 Tf 72 740 Td (Shared header text) Tj ET 0.5 g 72 730 300 1 re f',
      {
        Type: 'XObject',
        Subtype: 'Form',
        BBox: [0, 0, 612, 792],
        Resources: { Font: { F1: f1 } },
      },
    ),
  );
  addPage(doc, 'q /Fm0 Do Q\nBT /F1 12 Tf 72 680 Td (Page one body) Tj ET', {
    Font: { F1: f1 },
    XObject: { Fm0: form },
  });
  addPage(doc, 'q 1 0 0 1 0 -20 cm /Fm0 Do Q\nBT /F1 12 Tf 72 680 Td (Page two body) Tj ET', {
    Font: { F1: f1 },
    XObject: { Fm0: form },
  });
  return save(doc);
}

async function actualText(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  addPage(
    doc,
    [
      '/Span <</ActualText (Replacement)>> BDC BT /F1 12 Tf 72 700 Td (Visible glyphs) Tj ET EMC',
      '/Span /P0 BDC BT /F1 12 Tf 72 670 Td (Alt described) Tj ET EMC',
      '/P <</MCID 0>> BDC BT /F1 12 Tf 72 640 Td (Tagged normal text) Tj ET EMC',
    ].join('\n'),
    { Font: { F1: f1 }, Properties: { P0: { Alt: PDFString.of('Alternate description') } } },
  );
  return save(doc);
}

async function signed(): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  const page = addPage(doc, 'BT /F1 12 Tf 72 700 Td (Signed agreement text) Tj ET', {
    Font: { F1: f1 },
  });
  const sig = doc.context.register(
    doc.context.obj({
      Type: 'Sig',
      Filter: 'Adobe.PPKLite',
      SubFilter: 'adbe.pkcs7.detached',
      ByteRange: [0, 0, 0, 0],
      Contents: PDFHexString.of('00'.repeat(64)),
    }),
  );
  const field = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      FT: 'Sig',
      T: PDFString.of('Signature1'),
      V: sig,
      Rect: [0, 0, 0, 0],
      F: 132,
      P: page.ref,
    }),
  );
  page.node.set(PDFName.of('Annots'), doc.context.obj([field]));
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [field], SigFlags: 3 }));
  return save(doc);
}

// --- RC4 40-bit (Standard security handler, V1 R2) for the encrypted fixture ---

const PASSWORD_PADDING = Uint8Array.from(
  '28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A'.match(/../g) ?? [],
  (h) => parseInt(h, 16),
);

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 0xff;
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let n = 0; n < data.length; n++) {
    i = (i + 1) & 0xff;
    j = (j + (s[i] ?? 0)) & 0xff;
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
    out[n] = (data[n] ?? 0) ^ (s[((s[i] ?? 0) + (s[j] ?? 0)) & 0xff] ?? 0);
  }
  return out;
}

function md5(...parts: Uint8Array[]): Uint8Array {
  const hash = createHash('md5');
  for (const part of parts) hash.update(part);
  return new Uint8Array(hash.digest());
}

function padPassword(password: string): Uint8Array {
  const bytes = new TextEncoder().encode(password).slice(0, 32);
  const out = new Uint8Array(32);
  out.set(bytes);
  out.set(PASSWORD_PADDING.subarray(0, 32 - bytes.length), bytes.length);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function encrypted(): Promise<Uint8Array> {
  const userPassword = 'test';
  const ownerPassword = 'owner';
  const permissions = -4;
  const id = Uint8Array.from({ length: 16 }, (_, i) => i * 7 + 3);
  const o = rc4(md5(padPassword(ownerPassword)).subarray(0, 5), padPassword(userPassword));
  const p = new Uint8Array(new Int32Array([permissions]).buffer);
  const key = md5(padPassword(userPassword), o, p, id).subarray(0, 5);
  const u = rc4(key, PASSWORD_PADDING);

  const doc = await newDoc();
  const f1 = helvetica(doc);
  const page = doc.addPage([612, 792]);
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: f1 } }));
  const content = new TextEncoder().encode('BT /F1 14 Tf 72 700 Td (Secret encrypted text) Tj ET');
  const contentRef = doc.context.nextRef();
  const objectKey = md5(
    key,
    Uint8Array.of(
      contentRef.objectNumber & 0xff,
      (contentRef.objectNumber >> 8) & 0xff,
      (contentRef.objectNumber >> 16) & 0xff,
      contentRef.generationNumber & 0xff,
      (contentRef.generationNumber >> 8) & 0xff,
    ),
  ).subarray(0, 10);
  doc.context.assign(contentRef, PDFRawStream.of(doc.context.obj({}), rc4(objectKey, content)));
  page.node.set(PDFName.of('Contents'), contentRef);

  const encryptRef = doc.context.register(
    doc.context.obj({
      Filter: 'Standard',
      V: 1,
      R: 2,
      Length: 40,
      O: PDFHexString.of(toHex(o)),
      U: PDFHexString.of(toHex(u)),
      P: permissions,
    }),
  );
  doc.context.trailerInfo.Encrypt = encryptRef;
  doc.context.trailerInfo.ID = doc.context.obj([
    PDFHexString.of(toHex(id)),
    PDFHexString.of(toHex(id)),
  ]);
  return save(doc, false);
}

export async function buildFixtures(fontBytes: Uint8Array): Promise<FixtureSet> {
  const multi = await multipage();
  return {
    'simple.pdf': await simple(),
    'multipage.pdf': multi,
    'embedded-font.pdf': await embeddedFont(fontBytes, false),
    'identity-h-no-tounicode.pdf': await embeddedFont(fontBytes, true),
    'fragmented.pdf': await fragmented(),
    'duplicates.pdf': await duplicates(),
    'colored-background.pdf': await coloredBackground(),
    'images.pdf': await images(),
    'image-only.pdf': await imageOnly(),
    'rotated.pdf': await rotated(),
    'type3.pdf': await type3(),
    'form-xobject.pdf': await formXObject(),
    'actualtext.pdf': await actualText(),
    'signed.pdf': await signed(),
    'encrypted.pdf': await encrypted(),
    'corrupt.pdf': multi.slice(0, Math.floor(multi.length * 0.45)),
    'not-a-pdf.pdf': new TextEncoder().encode('This is a plain text file, not a PDF.\n'),
  };
}

/** Deterministic pseudo-random bytes (xorshift32), so generated images do not compress. */
function noiseBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  return out;
}

export interface LargeDocumentOptions {
  /** Number of pages (default 100). */
  pages?: number;
  /** Side of the square, uncompressed RGB noise image drawn on each page (default 384 px). */
  imageSide?: number;
}

/**
 * A large synthetic document for the performance tests (not part of `buildFixtures`, and
 * never written to tests/fixtures): every page has a heading, a few lines of Helvetica text
 * and its own incompressible RGB image. The defaults give 100 pages and about 42 MB, just
 * under the 50 MB upload limit. Page n reads "Large document page n".
 */
export async function buildLargeDocument(options: LargeDocumentOptions = {}): Promise<Uint8Array> {
  const pageCount = options.pages ?? 100;
  const side = options.imageSide ?? 384;
  const doc = await newDoc();
  const f1 = helvetica(doc);
  for (let n = 1; n <= pageCount; n++) {
    const image = doc.context.register(
      doc.context.stream(noiseBytes(side * side * 3, n), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: side,
        Height: side,
        ColorSpace: 'DeviceRGB',
        BitsPerComponent: 8,
      }),
    );
    addPage(
      doc,
      [
        `BT /F1 20 Tf 72 720 Td (Large document page ${n}) Tj ET`,
        'BT /F1 12 Tf 16 TL 72 690 Td',
        `(Body line one of page ${n}.) Tj`,
        'T* (The quick brown fox jumps over the lazy dog.) Tj',
        'T* (Pack my box with five dozen liquor jugs.) Tj',
        'ET',
        'q 360 0 0 360 126 200 cm /Im0 Do Q',
        `BT /F1 10 Tf 72 100 Td (Footer of page ${n}) Tj ET`,
      ].join('\n'),
      { Font: { F1: f1 }, XObject: { Im0: image } },
    );
  }
  return save(doc);
}

/** A small document with `pages` text-only pages (used for the page-limit test). */
export async function buildPageCountDocument(pages: number): Promise<Uint8Array> {
  const doc = await newDoc();
  const f1 = helvetica(doc);
  for (let n = 1; n <= pages; n++) {
    addPage(doc, `BT /F1 18 Tf 72 720 Td (Page ${n} of ${pages}) Tj ET`, { Font: { F1: f1 } });
  }
  return save(doc);
}
