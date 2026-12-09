import { PDFDocument, PDFHexString, type PDFContext, type PDFDict } from 'pdf-lib';

type LiteralDict = NonNullable<Parameters<PDFContext['flateStream']>[1]>;
import { beforeAll, describe, expect, it } from 'vitest';
import { latin1Bytes } from '@/lib/pdf/content/serialize';
import { buildFontModel, standardFontName, stripSubsetTag } from './font-model';

let context: PDFContext;

beforeAll(async () => {
  context = (await PDFDocument.create({ updateMetadata: false })).context;
});

function font(entries: LiteralDict): PDFDict {
  return context.obj(entries);
}

const toUnicode = (body: string) =>
  context.register(context.flateStream(`begincmap\n${body}\nendcmap`));

describe('simple fonts', () => {
  it('uses Standard-14 metrics and WinAnsi for Helvetica', () => {
    const model = buildFontModel(
      context,
      font({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }),
      'F1',
    );
    const glyphs = model.decode(latin1Bytes('A \x80'));
    expect(glyphs.map((g) => g.unicode)).toEqual(['A', ' ', '€']);
    expect(glyphs.map((g) => g.width)).toEqual([0.667, 0.278, 0.556]);
    expect(glyphs.map((g) => g.wordSpace)).toEqual([false, true, false]);
    expect(model).toMatchObject({
      kind: 'simple',
      embedded: false,
      unsupported: null,
      ascent: 0.718,
      descent: -0.207,
    });
  });

  it('applies Differences, Widths/FirstChar and MissingWidth', () => {
    const model = buildFontModel(
      context,
      font({
        Subtype: 'TrueType',
        BaseFont: 'Custom',
        FirstChar: 65,
        Widths: [500, 600],
        Encoding: { BaseEncoding: 'WinAnsiEncoding', Differences: [66, 'Omega', 'bullet'] },
        FontDescriptor: { MissingWidth: 250, Ascent: 900, Descent: -100 },
      }),
      'F2',
    );
    const glyphs = model.decode(latin1Bytes('ABCD'));
    expect(glyphs.map((g) => g.unicode)).toEqual(['A', 'Ω', '•', 'D']);
    expect(glyphs.map((g) => g.width)).toEqual([0.5, 0.6, 0.25, 0.25]);
    expect(model.ascent).toBe(0.9);
    expect(model.descent).toBe(-0.1);
  });

  it('prefers ToUnicode over the encoding', () => {
    const model = buildFontModel(
      context,
      font({
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        ToUnicode: toUnicode('1 beginbfchar\n<41> <0058>\nendbfchar'),
      }),
      'F3',
    );
    expect(model.decode(latin1Bytes('AB')).map((g) => g.unicode)).toEqual(['X', 'B']);
  });

  it('marks Type3 fonts unsupported and scales widths with FontMatrix', () => {
    const model = buildFontModel(
      context,
      font({
        Subtype: 'Type3',
        FontMatrix: [0.002, 0, 0, 0.002, 0, 0],
        FontBBox: [0, -50, 500, 400],
        FirstChar: 65,
        Widths: [300],
        Encoding: { Differences: [65, 'A'] },
      }),
      'T3',
    );
    expect(model.unsupported?.code).toBe('TYPE3_FONT');
    const [glyph] = model.decode(latin1Bytes('A'));
    expect(glyph).toMatchObject({ unicode: 'A', width: 0.6 });
    expect(model.ascent).toBeCloseTo(0.8);
    expect(model.descent).toBeCloseTo(-0.1);
  });

  it('returns null Unicode for symbolic fonts without a mapping', () => {
    const model = buildFontModel(
      context,
      font({ Subtype: 'TrueType', BaseFont: 'Symbolic', FontDescriptor: { Flags: 4 } }),
      'F4',
    );
    expect(model.decode(latin1Bytes('A'))[0]?.unicode).toBeNull();
  });
});

describe('Type0 fonts', () => {
  const descendant = (w: unknown[]) => ({
    Subtype: 'CIDFontType2',
    DW: 1000,
    W: w,
    FontDescriptor: { Ascent: 905, Descent: -212 },
  });

  it('decodes Identity-H two-byte codes with W widths and ToUnicode', () => {
    const model = buildFontModel(
      context,
      font({
        Subtype: 'Type0',
        BaseFont: 'ABCDEF+Sans',
        Encoding: 'Identity-H',
        DescendantFonts: [descendant([1, [500, 600], 10, 12, 700])],
        ToUnicode: toUnicode('2 beginbfchar\n<0001> <0048>\n<000B> <0069>\nendbfchar'),
      }),
      'F5',
    );
    const glyphs = model.decode(PDFHexString.of('00010002000B0020').asBytes());
    expect(glyphs.map((g) => g.code)).toEqual([1, 2, 11, 32]);
    expect(glyphs.map((g) => g.unicode)).toEqual(['H', null, 'i', null]);
    expect(glyphs.map((g) => g.width)).toEqual([0.5, 0.6, 0.7, 1]);
    expect(glyphs.some((g) => g.wordSpace)).toBe(false);
    expect(model).toMatchObject({
      kind: 'type0',
      unsupported: null,
      ascent: 0.905,
      descent: -0.212,
    });
  });

  it('rejects vertical and non-identity CMaps', () => {
    const vertical = buildFontModel(
      context,
      font({ Subtype: 'Type0', Encoding: 'Identity-V', DescendantFonts: [descendant([])] }),
      'V',
    );
    expect(vertical.unsupported?.code).toBe('VERTICAL');
    const cjk = buildFontModel(
      context,
      font({ Subtype: 'Type0', Encoding: 'UniJIS-UCS2-H', DescendantFonts: [descendant([])] }),
      'J',
    );
    expect(cjk.unsupported?.code).toBe('CID_CMAP');
  });
});

describe('font names', () => {
  it('strips subset tags and resolves standard aliases', () => {
    expect(stripSubsetTag('ABCDEF+Helvetica')).toBe('Helvetica');
    expect(stripSubsetTag('Abcdef+Helvetica')).toBe('Abcdef+Helvetica');
    expect(standardFontName('ArialMT')).toBe('Helvetica');
    expect(standardFontName('Times-Bold')).toBe('Times-Bold');
    expect(standardFontName('LiberationSans')).toBeNull();
  });
});
