import { describe, expect, it } from 'vitest';
import type { FontModel } from '@/lib/pdf/fonts/font-model';
import {
  interpretPage,
  type ContentResources,
  type TextShowEvent,
  type XObjectInfo,
} from './interpreter';
import { latin1Bytes } from './serialize';
import { parseContent } from './tokenizer';

/** Every byte is a glyph of width 0.5 (500/1000) whose Unicode is the byte itself. */
const testFont: FontModel = {
  resourceName: 'F1',
  baseFont: 'Test',
  kind: 'simple',
  embedded: false,
  unsupported: null,
  ascent: 0.8,
  descent: -0.2,
  standardName: null,
  glyphName: () => undefined,
  decode: (bytes) =>
    Array.from(bytes, (b) => ({
      code: b,
      bytes: Uint8Array.of(b),
      unicode: String.fromCharCode(b),
      width: 0.5,
      wordSpace: b === 32,
    })),
};

function run(source: string, xobjects: Record<string, XObjectInfo> = {}, replaceProps = false) {
  const events: TextShowEvent[] = [];
  let images = 0;
  const resources: ContentResources = {
    font: (name) => (name === 'F1' ? testFont : null),
    xobject: (name) => xobjects[name] ?? null,
    colorSpace: (name) => (name === 'CS0' ? 'rgb' : null),
    propertiesReplaceText: () => replaceProps,
  };
  interpretPage(parseContent(latin1Bytes(source)), resources, {
    onText: (e) => events.push(e),
    onImage: () => {
      images += 1;
    },
  });
  return { events, images };
}

const origins = (e: TextShowEvent | undefined) =>
  e?.glyphs.map((g) => [
    Math.round(g.origin.x * 1000) / 1000,
    Math.round(g.origin.y * 1000) / 1000,
  ]);

describe('interpretPage', () => {
  it('positions glyphs with Tf, Td and widths', () => {
    const { events } = run('BT /F1 10 Tf 100 200 Td (ab) Tj ET');
    expect(origins(events[0])).toEqual([
      [100, 200],
      [105, 200],
    ]);
    const quad = events[0]?.glyphs[0]?.quad;
    expect(quad?.[0]).toEqual({ x: 100, y: 198 });
    expect(quad?.[2]).toEqual({ x: 105, y: 208 });
    expect(events[0]?.glyphs.map((g) => g.advance)).toEqual([5, 5]);
  });

  it('applies Tc, Tw (only to code 32), Tz and Ts', () => {
    const { events } = run('BT /F1 10 Tf 1 Tc 3 Tw 50 Tz 2 Ts 0 0 Td (a b) Tj ET');
    // advance = (0.5*10 + 1 [+3 for space]) * 0.5
    expect(events[0]?.glyphs.map((g) => g.advance)).toEqual([3, 4.5, 3]);
    expect(origins(events[0])).toEqual([
      [0, 2],
      [3, 2],
      [7.5, 2],
    ]);
  });

  it('applies TJ adjustments and records operand indexes', () => {
    const { events } = run('BT /F1 10 Tf [(a) -500 (b) 250 (c)] TJ ET');
    expect(origins(events[0])).toEqual([
      [0, 0],
      [10, 0],
      [12.5, 0],
    ]);
    expect(events[0]?.glyphs.map((g) => [g.operandIndex, g.glyphIndex])).toEqual([
      [0, 0],
      [2, 0],
      [4, 0],
    ]);
  });

  it('handles TL, T*, TD, quote and double quote', () => {
    const { events } = run(
      'BT /F1 10 Tf 12 TL 0 100 Td (a) Tj T* (b) Tj 5 -20 TD (c) Tj (d) \' 2 1 (e f) " ET',
    );
    expect(events.map((e) => origins(e)?.[0])).toEqual([
      [0, 100],
      [0, 88],
      [5, 68],
      [5, 48],
      [5, 28],
    ]);
    const last = events[4];
    expect(last?.glyphs.map((g) => g.advance)).toEqual([6, 8, 6]);
    expect(events.map((e) => e.operator)).toEqual(['Tj', 'Tj', 'Tj', "'", '"']);
  });

  it('combines Tm with the CTM and restores state with Q', () => {
    const { events } = run(
      'q 2 0 0 2 10 10 cm BT /F1 5 Tf 1 0 0 1 3 4 Tm (a) Tj ET Q BT /F1 5 Tf 1 0 0 1 3 4 Tm (b) Tj ET',
    );
    expect(origins(events[0])).toEqual([[16, 18]]);
    expect(events[0]?.ctm).toEqual([2, 0, 0, 2, 10, 10]);
    expect(origins(events[1])).toEqual([[3, 4]]);
    expect(events[1]?.ctm).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('tracks fill colours across spaces', () => {
    const { events } = run(
      'BT /F1 10 Tf 0.5 g (a) Tj 1 0 0 rg (b) Tj 0 0 0 1 k (c) Tj /CS0 cs 0 1 0 sc (d) Tj /Pattern cs /P1 scn (e) Tj ET',
    );
    expect(events.map((e) => e.fill)).toEqual([
      { r: 0.5, g: 0.5, b: 0.5 },
      { r: 1, g: 0, b: 0 },
      { r: 0, g: 0, b: 0 },
      { r: 0, g: 1, b: 0 },
      null,
    ]);
  });

  it('reports a missing font as unmapped text', () => {
    const { events } = run('BT /Nope 10 Tf (a) Tj ET');
    expect(events[0]?.font.unsupported?.code).toBe('UNMAPPED_ENCODING');
    expect(events[0]?.glyphs[0]?.decoded.unicode).toBeNull();
  });

  it('flags text inside ActualText/Alt marked content', () => {
    const inline = run(
      '/Span <</ActualText (x)>> BDC BT /F1 10 Tf (a) Tj ET EMC BT /F1 10 Tf (b) Tj ET',
    );
    expect(inline.events.map((e) => e.inReplacementText)).toEqual([true, false]);
    const named = run('/Span /P0 BDC BT /F1 10 Tf (a) Tj ET EMC', {}, true);
    expect(named.events[0]?.inReplacementText).toBe(true);
    const mcid = run('/P <</MCID 3>> BDC BT /F1 10 Tf (a) Tj ET EMC');
    expect(mcid.events[0]?.inReplacementText).toBe(false);
  });

  it('runs Form XObjects with their matrix, counts images and stops recursion', () => {
    const form = (content: string): XObjectInfo => ({
      kind: 'form',
      key: 'x5.0',
      matrix: [1, 0, 0, 1, 0, 50],
      content: latin1Bytes(content),
      resources: {
        font: () => testFont,
        xobject: (name) => (name === 'Self' ? self : name === 'Im' ? { kind: 'image' } : null),
        colorSpace: () => null,
        propertiesReplaceText: () => false,
      },
    });
    const self: XObjectInfo = form('BT /F1 10 Tf (f) Tj ET /Self Do /Im Do');
    const { events, images } = run(
      'q 1 0 0 1 10 0 cm /Fm Do Q /Fm Do /Im Do BI /W 1 /H 1 ID x EI',
      {
        Fm: self,
        Im: { kind: 'image' },
      },
    );
    expect(events.map((e) => [e.streamKey, e.invocation, e.inForm])).toEqual([
      ['x5.0', 1, true],
      ['x5.0', 2, true],
    ]);
    expect(events.map((e) => origins(e)?.[0])).toEqual([
      [10, 50],
      [0, 50],
    ]);
    expect(images).toBe(4);
  });

  it('reports text state and the operators that restore the fill colour', () => {
    const { events } = run(
      'BT /F1 10 Tf 2 Tc 3 Tw 80 Tz (a) Tj 0 0 0 1 k (b) Tj /CS0 cs 0.1 0.2 0.3 scn (c) Tj ET',
    );
    expect(events[0]).toMatchObject({ charSpacing: 2, wordSpacing: 3, hScale: 0.8 });
    expect(events.map((e) => e.fillColorOps)).toEqual([
      '0 g',
      '0 0 0 1 k',
      '/CS0 cs 0.1 0.2 0.3 scn',
    ]);
  });
});
