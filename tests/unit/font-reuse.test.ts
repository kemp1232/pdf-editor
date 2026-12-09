import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName, type PDFContext } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildFontModel } from '@/lib/pdf/fonts/font-model';
import { buildReuseEncoder, codeHex } from '@/lib/pdf/fonts/font-reuse';

type LiteralDict = NonNullable<Parameters<PDFContext['flateStream']>[1]>;

let context: PDFContext;

beforeAll(async () => {
  context = (await PDFDocument.create({ updateMetadata: false })).context;
});

function encoderFor(entries: LiteralDict, used: string[] = []) {
  const dict = context.obj(entries);
  const model = buildFontModel(context, dict, 'F1');
  return buildReuseEncoder(context, dict, model, new Set(used));
}

describe('font reuse decision', () => {
  it('reuses a non-embedded Standard-14 font for WinAnsi characters it has', () => {
    const encoder = encoderFor({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
      Encoding: 'WinAnsiEncoding',
    });
    const result = encoder.encode('Héllo €');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.glyphs.map((g) => codeHex(g.bytes))).toEqual([
      '48',
      'e9',
      '6c',
      '6c',
      '6f',
      '20',
      '80',
    ]);
    expect(result.glyphs[0]?.width).toBeCloseTo(0.722, 3);
    expect(result.glyphs[5]?.wordSpace).toBe(true);
    expect(encoder.proofFor('H')).toBe('standard-14');
  });

  it('refuses characters the encoding cannot represent', () => {
    const encoder = encoderFor({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
      Encoding: 'WinAnsiEncoding',
    });
    const result = encoder.encode('Ωx');
    expect(result).toMatchObject({ ok: false, missing: ['Ω'] });
  });

  it('accepts only codes already used for a non-embedded, non-standard font', () => {
    const entries: LiteralDict = {
      Type: 'Font',
      Subtype: 'TrueType',
      BaseFont: 'SomeCorporateFont',
      Encoding: 'WinAnsiEncoding',
      FirstChar: 32,
      Widths: Array.from({ length: 95 }, () => 500),
    };
    const encoder = encoderFor(entries, [
      codeHex(Uint8Array.of(0x61)),
      codeHex(Uint8Array.of(0x62)),
    ]);
    expect(encoder.encode('abba')).toMatchObject({ ok: true });
    expect(encoder.encode('abc')).toMatchObject({ ok: false, missing: ['c'] });
    expect(encoder.proofFor('a')).toBe('used');
  });

  it('never reuses Type3 fonts', () => {
    const encoder = encoderFor({
      Type: 'Font',
      Subtype: 'Type3',
      FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
      FontBBox: [0, 0, 500, 700],
      CharProcs: {},
      Encoding: { Differences: [65, 'A'] },
      FirstChar: 65,
      Widths: [600],
    });
    expect(encoder.reusable).toBe(false);
    expect(encoder.encode('A')).toMatchObject({ ok: false });
  });

  it('proves glyphs of an embedded Identity-H subset with fontkit', async () => {
    const bytes = readFileSync(join(import.meta.dirname, '../fixtures/embedded-font.pdf'));
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    let type0: PDFDict | undefined;
    for (const [, object] of doc.context.enumerateIndirectObjects()) {
      if (object instanceof PDFDict && object.get(PDFName.of('Subtype')) === PDFName.of('Type0'))
        type0 = object;
    }
    if (!type0) throw new Error('no Type0 font');
    const model = buildFontModel(doc.context, type0, 'F1');
    const encoder = buildReuseEncoder(doc.context, type0, model, new Set());
    expect(encoder.proofFor('E')).toBe('font-program');
    const ok = encoder.encode('Ωmen');
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.glyphs.every((g) => g.bytes.length === 2)).toBe(true);
    // "Q", "u" and "z" are not part of the subset: the font must not be reused for them.
    expect(encoder.encode('Quiz')).toMatchObject({ ok: false, missing: ['Q', 'u', 'z'] });
  });

  it('refuses a Type0 font without ToUnicode', () => {
    const encoder = encoderFor({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'NoMap',
      Encoding: 'Identity-H',
      DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'NoMap' }],
    });
    expect(encoder.reusable).toBe(false);
    expect(encoder.reason).toMatch(/ToUnicode/);
  });
});
