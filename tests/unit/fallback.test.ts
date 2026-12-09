import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  FallbackFonts,
  candidateFaces,
  createFetchFontLoader,
  describeFontName,
  faceFile,
  faceLabel,
  type FontLoader,
} from '@/lib/pdf/fonts/fallback';

const FONTS = join(import.meta.dirname, '../../public/fonts');
const loads: string[] = [];
const diskLoader: FontLoader = async (file) => {
  loads.push(file);
  return new Uint8Array(readFileSync(join(FONTS, file)));
};

describe('fallback face selection', () => {
  it.each([
    ['Helvetica', { family: 'sans', bold: false, italic: false }],
    ['ABCDEF+Arial-BoldMT', { family: 'sans', bold: true, italic: false }],
    ['Times-BoldItalic', { family: 'serif', bold: true, italic: true }],
    ['TimesNewRomanPS-ItalicMT', { family: 'serif', bold: false, italic: true }],
    ['Courier-Oblique', { family: 'mono', bold: false, italic: true }],
    ['XYZABC+DejaVuSansMono', { family: 'mono', bold: false, italic: false }],
    ['NotoSerif-SemiBold', { family: 'serif', bold: true, italic: false }],
    ['OpenSans-Regular', { family: 'sans', bold: false, italic: false }],
  ])('%s -> %o', (name, face) => {
    expect(describeFontName(name)).toEqual(face);
  });

  it('maps faces to the real Liberation files and labels', () => {
    expect(faceFile({ family: 'serif', bold: true, italic: true })).toBe(
      'LiberationSerif-BoldItalic.ttf',
    );
    expect(faceFile({ family: 'mono', bold: false, italic: false })).toBe(
      'LiberationMono-Regular.ttf',
    );
    expect(faceLabel({ family: 'sans', bold: true, italic: false })).toBe('Liberation Sans Bold');
    expect(
      candidateFaces({ family: 'mono', bold: true, italic: false }).map((f) => f.family),
    ).toEqual(['mono', 'sans', 'serif']);
  });

  it('chooses the preferred face when it covers the text, and reports missing glyphs', async () => {
    const fonts = new FallbackFonts(diskLoader);
    expect(
      await fonts.choose({ family: 'serif', bold: false, italic: true }, 'Grüße Ωμέγα'),
    ).toEqual({
      face: { family: 'serif', bold: false, italic: true },
    });
    const none = await fonts.choose({ family: 'sans', bold: false, italic: false }, 'ok \u{1F600}');
    expect(none).toEqual({ face: null, missing: ['\u{1F600}'] });
    expect(await fonts.missing({ family: 'sans', bold: false, italic: false }, 'a\nb')).toEqual([]);
  });

  it('loads each file once and measures like pdf-lib', async () => {
    loads.length = 0;
    const fonts = new FallbackFonts(diskLoader);
    const face = { family: 'sans' as const, bold: true, italic: false };
    const m = await fonts.measure(face, 'Width test', 12);
    await fonts.measure(face, 'again', 12);
    expect(loads).toEqual(['LiberationSans-Bold.ttf']);
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    const embedded = await doc.embedFont(await diskLoader('LiberationSans-Bold.ttf'), {
      subset: true,
    });
    expect(m.width).toBeCloseTo(embedded.widthOfTextAtSize('Width test', 12), 6);
    expect(m.ascent).toBeGreaterThan(0);
    expect(m.descent).toBeLessThan(0);
  });

  it('fetches fonts from the same origin in the browser', async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(url);
      return new Response(new Uint8Array([1, 2, 3]));
    }) as typeof fetch;
    try {
      const bytes = await createFetchFontLoader('/app/')('LiberationSans-Regular.ttf');
      expect(Array.from(bytes)).toEqual([1, 2, 3]);
      expect(calls).toEqual(['/app/fonts/LiberationSans-Regular.ttf']);
    } finally {
      globalThis.fetch = original;
    }
  });
});
