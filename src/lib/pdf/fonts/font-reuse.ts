/**
 * Decides whether replacement text can be drawn with the original PDF font.
 *
 * Reuse requires, for every character, a code that the font maps back to that
 * character AND proof that the font really has a glyph for it:
 *  - the code is already shown with this font somewhere in the document, or
 *  - fontkit parses the embedded FontFile2/FontFile3 program and finds the glyph, or
 *  - the font is a non-embedded Standard-14 font whose metrics contain the glyph.
 * Glyphs are never synthesised.
 */
import fontkit from '@pdf-lib/fontkit';
import type { Font as FontkitFont } from '@pdf-lib/fontkit';
import { Font as StandardFont, type IFontNames } from '@pdf-lib/standard-fonts';
import { PDFDict, PDFName, PDFStream, type PDFContext } from 'pdf-lib';
import {
  get,
  getArray,
  getDict,
  getStream,
  resolve,
  streamBytes,
} from '@/lib/pdf/engine/pdf-objects';
import { parseToUnicode } from './cmap';
import type { DecodedGlyph, FontModel } from './font-model';

export interface EncodedGlyph {
  char: string;
  bytes: Uint8Array;
  /** Glyph width in text space units per unit font size (w0). */
  width: number;
  wordSpace: boolean;
}

export type ReuseResult =
  { ok: true; glyphs: EncodedGlyph[] } | { ok: false; missing: string[]; reason: string };

export type GlyphProof = 'used' | 'font-program' | 'standard-14';

interface CodeCandidate {
  glyph: DecodedGlyph;
  proof: GlyphProof;
}

/** Key of a glyph code: lowercase hex of its bytes. */
export function codeHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ReuseEncoder {
  readonly reusable: boolean;
  /** Why the font can never be reused (when `reusable` is false). */
  readonly reason: string | null;
  /** How the glyph for a character was proven, or null when it was not. */
  proofFor(char: string): GlyphProof | null;
  encode(text: string): ReuseResult;
}

const standardCache = new Map<string, StandardFont>();

function standardHasGlyph(name: string, glyphName: string): boolean {
  let font = standardCache.get(name);
  if (!font) {
    font = StandardFont.load(name as IFontNames);
    standardCache.set(name, font);
  }
  const width = font.getWidthOfGlyph(glyphName) as number | undefined;
  return width !== undefined;
}

function fontProgram(context: PDFContext, descriptor: PDFDict | undefined): FontkitFont | null {
  if (!descriptor) return null;
  const stream =
    getStream(context, descriptor, 'FontFile2') ?? getStream(context, descriptor, 'FontFile3');
  if (!stream) return null;
  try {
    const font = fontkit.create(streamBytes(stream));
    return font.numGlyphs > 0 ? font : null;
  } catch {
    return null;
  }
}

/** CID -> GID mapping of a CIDFontType2 font (Identity when absent). */
function cidToGid(context: PDFContext, cidFont: PDFDict): (cid: number) => number | null {
  const value = get(context, cidFont, 'CIDToGIDMap');
  if (value instanceof PDFStream) {
    let table: Uint8Array;
    try {
      table = streamBytes(value);
    } catch {
      return () => null;
    }
    return (cid) => {
      const i = cid * 2;
      if (i + 1 >= table.length) return null;
      return ((table[i] ?? 0) << 8) | (table[i + 1] ?? 0);
    };
  }
  return (cid) => cid;
}

function isWhitespace(char: string): boolean {
  return /^\s$/u.test(char);
}

class Encoder implements ReuseEncoder {
  readonly reusable: boolean;
  readonly reason: string | null;
  private readonly byChar: Map<string, CodeCandidate>;

  constructor(byChar: Map<string, CodeCandidate>, reason: string | null) {
    this.byChar = byChar;
    this.reason = reason;
    this.reusable = reason === null;
  }

  proofFor(char: string): GlyphProof | null {
    return this.byChar.get(char)?.proof ?? null;
  }

  encode(text: string): ReuseResult {
    if (!this.reusable) {
      return { ok: false, missing: Array.from(new Set(text)), reason: this.reason ?? '' };
    }
    const glyphs: EncodedGlyph[] = [];
    const missing: string[] = [];
    for (const char of text) {
      const candidate = this.byChar.get(char);
      if (!candidate) {
        if (!missing.includes(char)) missing.push(char);
        continue;
      }
      glyphs.push({
        char,
        bytes: candidate.glyph.bytes,
        width: candidate.glyph.width,
        wordSpace: candidate.glyph.wordSpace,
      });
    }
    if (missing.length > 0) {
      return {
        ok: false,
        missing,
        reason: 'The original font has no proven glyph for some characters.',
      };
    }
    return { ok: true, glyphs };
  }
}

function better(a: CodeCandidate | undefined, b: CodeCandidate): boolean {
  if (!a) return true;
  if (a.proof !== 'used' && b.proof === 'used') return true;
  return false;
}

/**
 * Builds the reuse encoder for a font dictionary.
 * `usedCodes` holds the hex keys (see codeHex) of codes shown with this font.
 */
export function buildReuseEncoder(
  context: PDFContext,
  fontDict: PDFDict,
  model: FontModel,
  usedCodes: ReadonlySet<string>,
): ReuseEncoder {
  if (model.unsupported) return new Encoder(new Map(), model.unsupported.message);
  const byChar = new Map<string, CodeCandidate>();
  const consider = (glyph: DecodedGlyph, programHas: (glyph: DecodedGlyph) => boolean) => {
    const char = glyph.unicode;
    if (char === null || [...char].length !== 1) return;
    let proof: GlyphProof | null = null;
    if (usedCodes.has(codeHex(glyph.bytes))) proof = 'used';
    else if (glyph.width <= 0 && !isWhitespace(char)) proof = null;
    else if (programHas(glyph)) proof = 'font-program';
    else if (model.standardName && !model.embedded) {
      const name = model.glyphName(glyph.code);
      if (name && name !== '.notdef' && standardHasGlyph(model.standardName, name)) {
        proof = 'standard-14';
      }
    }
    if (proof === null) return;
    const candidate = { glyph, proof };
    if (better(byChar.get(char), candidate)) byChar.set(char, candidate);
  };

  if (model.kind === 'simple') {
    const descriptor = getDict(context, fontDict, 'FontDescriptor');
    const program = model.embedded ? fontProgram(context, descriptor) : null;
    const programHas = (glyph: DecodedGlyph): boolean => {
      if (!program || glyph.unicode === null) return false;
      const cp = glyph.unicode.codePointAt(0) ?? 0;
      try {
        return (
          program.glyphForCodePoint(cp).id > 0 ||
          program.glyphForCodePoint(0xf000 + glyph.code).id > 0
        );
      } catch {
        return false;
      }
    };
    for (let code = 0; code < 256; code++) {
      const glyph = model.decode(Uint8Array.of(code))[0];
      if (glyph) consider(glyph, programHas);
    }
    return new Encoder(byChar, null);
  }

  // Type0 with Identity-H (other CMaps are rejected by the font model).
  const toUnicodeStream = getStream(context, fontDict, 'ToUnicode');
  if (!toUnicodeStream) {
    return new Encoder(new Map(), 'The font has no ToUnicode map, so text cannot be encoded.');
  }
  let toUnicode;
  try {
    toUnicode = parseToUnicode(streamBytes(toUnicodeStream));
  } catch {
    return new Encoder(new Map(), 'The font ToUnicode map is damaged.');
  }
  const descendants = getArray(context, fontDict, 'DescendantFonts');
  const cidValue = descendants ? resolve(context, descendants.get(0)) : undefined;
  const cidFont = cidValue instanceof PDFDict ? cidValue : undefined;
  const descriptor = cidFont ? getDict(context, cidFont, 'FontDescriptor') : undefined;
  const isType2 = cidFont?.get(PDFName.of('Subtype')) === PDFName.of('CIDFontType2');
  const program = model.embedded ? fontProgram(context, descriptor) : null;
  const toGid = cidFont && isType2 ? cidToGid(context, cidFont) : null;
  const programHas = (glyph: DecodedGlyph): boolean => {
    if (!program || !toGid) return false;
    const gid = toGid(glyph.code);
    return gid !== null && gid > 0 && gid < program.numGlyphs;
  };
  const keys = Array.from(toUnicode.map.keys())
    .filter((key) => key.startsWith('2:'))
    .map((key) => Number(key.slice(2)))
    .sort((a, b) => a - b);
  for (const code of keys) {
    const glyph = model.decode(Uint8Array.of(code >> 8, code & 0xff))[0];
    if (glyph) consider(glyph, programHas);
  }
  return new Encoder(byChar, null);
}
