import { describe, expect, it } from 'vitest';
import type { FontModel } from '@/lib/pdf/fonts/font-model';
import { interpretPage, type TextShowEvent } from './interpreter';
import {
  adjustmentForDisplacement,
  glyphDisplacement,
  glyphKey,
  removeGlyphs,
  type GlyphKey,
} from './rewrite';
import { latin1Bytes, serializeOperation } from './serialize';
import { parseContent } from './tokenizer';

/** Widths: "i" = 0.25, space = 0.3, everything else 0.5. Two-byte mode for Type0. */
function testFont(twoByte = false): FontModel {
  const width = (b: number) => (b === 0x69 ? 0.25 : b === 32 ? 0.3 : 0.5);
  return {
    resourceName: 'F1',
    baseFont: 'Test',
    kind: twoByte ? 'type0' : 'simple',
    embedded: false,
    unsupported: null,
    ascent: 0.8,
    descent: -0.2,
    standardName: null,
    glyphName: () => undefined,
    decode: (bytes) => {
      if (!twoByte) {
        return Array.from(bytes, (b) => ({
          code: b,
          bytes: Uint8Array.of(b),
          unicode: String.fromCharCode(b),
          width: width(b),
          wordSpace: b === 32,
        }));
      }
      const out = [];
      for (let i = 0; i + 1 < bytes.length; i += 2) {
        const code = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
        out.push({
          code,
          bytes: bytes.slice(i, i + 2),
          unicode: String.fromCharCode(code),
          width: width(code),
          wordSpace: false,
        });
      }
      return out;
    },
  };
}

function interpret(source: string, font: FontModel): TextShowEvent[] {
  const events: TextShowEvent[] = [];
  interpretPage(
    parseContent(latin1Bytes(source)),
    {
      font: () => font,
      xobject: () => null,
      colorSpace: () => null,
      propertiesReplaceText: () => false,
    },
    { onText: (e) => events.push(e), onImage: () => undefined },
  );
  return events;
}

/** Removes glyphs from the show operation at `opIndex` and re-serializes the stream. */
function rewrite(source: string, opIndex: number, removed: GlyphKey[], font: FontModel): string {
  const operations = parseContent(latin1Bytes(source));
  const event = interpret(source, font).find((e) => e.opIndex === opIndex);
  if (!event) throw new Error('no event');
  return operations
    .flatMap((op, index) =>
      index === opIndex
        ? removeGlyphs(op, new Set(removed), font.decode, {
            fontSize: event.fontSize,
            charSpacing: event.charSpacing,
            wordSpacing: event.wordSpacing,
            hScale: event.hScale,
          })
        : [op],
    )
    .map(serializeOperation)
    .join('\n');
}

/** Origins of every glyph (by text) across all show events. */
function origins(source: string, font: FontModel): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const event of interpret(source, font)) {
    for (const glyph of event.glyphs) {
      const key = `${glyph.decoded.unicode}@${glyph.origin.y.toFixed(4)}`;
      out.set(key, [...(out.get(key) ?? []), glyph.origin.x]);
    }
  }
  return out;
}

function expectKeptInPlace(before: string, after: string, font: FontModel, removedChars: string) {
  const a = origins(before, font);
  const b = origins(after, font);
  for (const [key, xs] of b) {
    const original = a.get(key) ?? [];
    for (const x of xs) {
      expect(
        original.some((o) => Math.abs(o - x) < 1e-6),
        `${key} at ${x} not in ${original.join(',')}`,
      ).toBe(true);
    }
  }
  const count = (m: Map<string, number[]>) => [...m.values()].reduce((n, xs) => n + xs.length, 0);
  expect(count(a) - count(b)).toBe(removedChars.length);
}

describe('TJ removal adjustment', () => {
  const state = { fontSize: 10, charSpacing: 0, wordSpacing: 0, hScale: 1 };

  it('computes displacement from width, Tc, Tw (code 32 only) and Tz', () => {
    expect(glyphDisplacement({ width: 0.5, wordSpace: false }, state)).toBe(5);
    expect(
      glyphDisplacement(
        { width: 0.3, wordSpace: true },
        { ...state, charSpacing: 1, wordSpacing: 2 },
      ),
    ).toBeCloseTo(6, 10);
    expect(
      glyphDisplacement(
        { width: 0.3, wordSpace: false },
        { ...state, charSpacing: 1, wordSpacing: 2 },
      ),
    ).toBeCloseTo(4, 10);
    expect(glyphDisplacement({ width: 0.5, wordSpace: false }, { ...state, hScale: 0.5 })).toBe(
      2.5,
    );
  });

  it('converts a displacement into a negative TJ number', () => {
    expect(adjustmentForDisplacement(5, state)).toBe(-500);
    // With Tz 50 the same displacement needs twice the adjustment.
    expect(adjustmentForDisplacement(2.5, { ...state, hScale: 0.5 })).toBe(-500);
    expect(() => adjustmentForDisplacement(1, { ...state, fontSize: 0 })).toThrow();
  });

  it('turns a Tj into a TJ whose numbers replace the removed glyphs', () => {
    const out = removeGlyphs(
      { operator: 'Tj', operands: [{ kind: 'string', bytes: latin1Bytes('abcd'), hex: false }] },
      new Set([glyphKey(0, 1), glyphKey(0, 2)]),
      testFont().decode,
      state,
    );
    expect(out.map(serializeOperation)).toEqual(['[(a) -1000 (d)] TJ']);
  });

  it('merges removals with existing kerning numbers and keeps hex strings hex', () => {
    const out = removeGlyphs(
      {
        operator: 'TJ',
        operands: [
          {
            kind: 'array',
            items: [
              { kind: 'string', bytes: latin1Bytes('ab'), hex: true },
              { kind: 'number', value: 20 },
              { kind: 'string', bytes: latin1Bytes('cd'), hex: false },
            ],
          },
        ],
      },
      new Set([glyphKey(0, 1), glyphKey(2, 0)]),
      testFont().decode,
      state,
    );
    expect(out.map(serializeOperation)).toEqual(['[<61> -980 (d)] TJ']);
  });
});

describe('removeGlyphs keeps every other glyph in place', () => {
  const font = testFont();

  it('handles Tj with Tc, Tw and Tz, removing spaces too', () => {
    const source = 'BT /F1 12 Tf 1.5 Tc 4 Tw 80 Tz 10 20 Td (hi there) Tj (next) Tj ET';
    const after = rewrite(source, 6, [glyphKey(0, 1), glyphKey(0, 2), glyphKey(0, 3)], font);
    expectKeptInPlace(source, after, font, 'i t');
  });

  it('handles kerned TJ arrays, \' and "', () => {
    const tj = 'BT /F1 10 Tf [(He) 120 (llo) -250 (World)] TJ (!) Tj ET';
    expectKeptInPlace(tj, rewrite(tj, 2, [glyphKey(2, 0), glyphKey(4, 0)], font), font, 'lW');

    const quote = "BT /F1 10 Tf 14 TL 0 700 Td (first) Tj (second) ' (x) Tj ET";
    const quoteOut = rewrite(quote, 5, [glyphKey(0, 0), glyphKey(0, 5)], font);
    expect(quoteOut).toContain('T*');
    expectKeptInPlace(quote, quoteOut, font, 'sd');

    const dquote = 'BT /F1 10 Tf 14 TL 0 700 Td (a) Tj 3 1 (b c d) " (e) Tj ET';
    const dquoteOut = rewrite(dquote, 5, [glyphKey(0, 1), glyphKey(0, 2)], font);
    expect(dquoteOut).toContain('3 Tw\n1 Tc\nT*');
    expectKeptInPlace(dquote, dquoteOut, font, ' c');
  });

  it('removes two-byte codes without applying word spacing', () => {
    const type0 = testFont(true);
    const source = 'BT /F1 10 Tf 5 Tw <00410020004200690043> Tj <0044> Tj ET';
    const after = rewrite(source, 3, [glyphKey(0, 1), glyphKey(0, 3)], type0);
    expect(after).toContain('[<0041> -300 <0042> -250 <0043>] TJ');
    expectKeptInPlace(source, after, type0, ' i');
  });

  it('can remove a whole operator while later text keeps its position', () => {
    const source = 'BT /F1 10 Tf (gone) Tj (stay) Tj ET';
    const after = rewrite(
      source,
      2,
      [0, 1, 2, 3].map((i) => glyphKey(0, i)),
      font,
    );
    expect(after).toContain('[-2000] TJ');
    expectKeptInPlace(source, after, font, 'gone');
  });
});
