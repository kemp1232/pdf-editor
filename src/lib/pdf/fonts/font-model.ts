/**
 * Font model used by the content interpreter: splits shown strings into glyph codes,
 * maps them to Unicode and provides widths and vertical metrics in text space.
 */
import { Font, type IFontNames } from '@pdf-lib/standard-fonts';
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFStream, type PDFContext } from 'pdf-lib';
import type { Unsupported } from '@/lib/pdf/engine/types';
import {
  get,
  getArray,
  getDict,
  getName,
  getNumber,
  getStream,
  nameText,
  numberArray,
  resolve,
  streamBytes,
} from '@/lib/pdf/engine/pdf-objects';
import { codeKey, parseToUnicode, type ToUnicodeMap } from './cmap';
import {
  STANDARD_ENCODING,
  SYMBOL_ENCODING,
  ZAPF_DINGBATS_ENCODING,
  baseEncodingTable,
  glyphNameToUnicode,
  type BaseEncodingName,
  type EncodingTable,
} from './encodings';

export interface DecodedGlyph {
  code: number;
  bytes: Uint8Array;
  /** Unicode text, or null when the font provides no mapping. */
  unicode: string | null;
  /** Horizontal glyph width in text space units (w0). */
  width: number;
  /** True for the single-byte code 32, the only code word spacing applies to. */
  wordSpace: boolean;
}

export interface FontModel {
  resourceName: string;
  baseFont: string;
  kind: 'simple' | 'type0' | 'type3';
  embedded: boolean;
  /** Set when text in this font cannot be edited. */
  unsupported: Unsupported | null;
  /** Ascent and descent in text space units (descent is negative). */
  ascent: number;
  descent: number;
  decode(bytes: Uint8Array): DecodedGlyph[];
  /** Standard-14 name the font resolves to (simple fonts only), or null. */
  standardName: string | null;
  /** Glyph name of a single-byte code from the font's encoding (simple fonts only). */
  glyphName(code: number): string | undefined;
}

const STANDARD_14 = new Set<string>([
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
  'Courier-BoldOblique',
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Times-BoldItalic',
  'Symbol',
  'ZapfDingbats',
]);

const STANDARD_ALIASES: Record<string, string> = {
  Arial: 'Helvetica',
  'Arial,Bold': 'Helvetica-Bold',
  'Arial,Italic': 'Helvetica-Oblique',
  'Arial,BoldItalic': 'Helvetica-BoldOblique',
  ArialMT: 'Helvetica',
  'Arial-BoldMT': 'Helvetica-Bold',
  TimesNewRoman: 'Times-Roman',
  TimesNewRomanPSMT: 'Times-Roman',
  CourierNew: 'Courier',
  CourierNewPSMT: 'Courier',
};

/** Removes a subset tag such as "ABCDEF+". */
export function stripSubsetTag(name: string): string {
  return /^[A-Z]{6}\+/.test(name) ? name.slice(7) : name;
}

export function standardFontName(baseFont: string): string | null {
  const name = stripSubsetTag(baseFont);
  if (STANDARD_14.has(name)) return name;
  return STANDARD_ALIASES[name] ?? null;
}

const metricsCache = new Map<string, Font>();

function standardMetrics(name: string): Font {
  let font = metricsCache.get(name);
  if (!font) {
    font = Font.load(name as IFontNames);
    metricsCache.set(name, font);
  }
  return font;
}

function isEmbedded(context: PDFContext, descriptor: PDFDict | undefined): boolean {
  if (!descriptor) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some(
    (key) => get(context, descriptor, key) instanceof PDFStream,
  );
}

function readToUnicode(context: PDFContext, fontDict: PDFDict): ToUnicodeMap | null {
  const stream = getStream(context, fontDict, 'ToUnicode');
  if (!stream) return null;
  try {
    return parseToUnicode(streamBytes(stream));
  } catch {
    return null;
  }
}

function verticalMetrics(
  context: PDFContext,
  descriptor: PDFDict | undefined,
  fallback: { ascent: number; descent: number },
): { ascent: number; descent: number } {
  const ascent = descriptor ? getNumber(context, descriptor, 'Ascent') : undefined;
  const descent = descriptor ? getNumber(context, descriptor, 'Descent') : undefined;
  return {
    ascent: ascent && ascent > 0 ? ascent / 1000 : fallback.ascent,
    descent: descent && descent < 0 ? descent / 1000 : fallback.descent,
  };
}

const DEFAULT_VERTICAL = { ascent: 0.8, descent: -0.2 };

function unsupported(code: Unsupported['code'], message: string): Unsupported {
  return { code, message };
}

function buildEncoding(
  context: PDFContext,
  fontDict: PDFDict,
  defaultTable: EncodingTable,
): EncodingTable {
  const table: (string | undefined)[] = [...defaultTable];
  const raw = get(context, fontDict, 'Encoding');
  const fromName = (name: string | undefined): EncodingTable | null =>
    name === 'StandardEncoding' || name === 'WinAnsiEncoding' || name === 'MacRomanEncoding'
      ? baseEncodingTable(name as BaseEncodingName)
      : null;
  if (raw instanceof PDFName) {
    return fromName(raw.decodeText()) ?? table;
  }
  if (raw instanceof PDFDict) {
    const base = fromName(getName(context, raw, 'BaseEncoding'));
    if (base) table.splice(0, 256, ...base);
    const differences = getArray(context, raw, 'Differences');
    if (differences) {
      let code = 0;
      for (const item of differences.asArray()) {
        const value = resolve(context, item);
        if (value instanceof PDFNumber) code = value.asNumber();
        else if (value instanceof PDFName) table[code++] = value.decodeText();
      }
    }
  }
  return table;
}

function simpleFont(
  context: PDFContext,
  fontDict: PDFDict,
  resourceName: string,
  subtype: string,
): FontModel {
  const isType3 = subtype === 'Type3';
  const baseFont = getName(context, fontDict, 'BaseFont') ?? (isType3 ? 'Type3' : 'Unknown');
  const standard = isType3 ? null : standardFontName(baseFont);
  const descriptor = getDict(context, fontDict, 'FontDescriptor');
  const flags = descriptor ? (getNumber(context, descriptor, 'Flags') ?? 0) : 0;
  const symbolic = (flags & 4) !== 0 && (flags & 32) === 0;

  let defaultTable: EncodingTable = STANDARD_ENCODING;
  if (standard === 'Symbol') defaultTable = SYMBOL_ENCODING;
  else if (standard === 'ZapfDingbats') defaultTable = ZAPF_DINGBATS_ENCODING;
  else if (isType3 || (symbolic && !standard)) defaultTable = new Array<undefined>(256);
  const encoding = buildEncoding(context, fontDict, defaultTable);
  const toUnicode = readToUnicode(context, fontDict);

  const fontMatrix = numberArray(context, get(context, fontDict, 'FontMatrix'));
  const glyphScale = isType3 ? (fontMatrix?.[0] ?? 0.001) : 0.001;
  const firstChar = getNumber(context, fontDict, 'FirstChar') ?? 0;
  const widths = numberArray(context, get(context, fontDict, 'Widths'));
  const missingWidth = descriptor ? (getNumber(context, descriptor, 'MissingWidth') ?? 0) : 0;
  const metrics = standard ? standardMetrics(standard) : null;

  let vertical = DEFAULT_VERTICAL;
  if (metrics) {
    vertical = {
      ascent: (metrics.Ascender ?? metrics.FontBBox[3]) / 1000,
      descent: (metrics.Descender ?? metrics.FontBBox[1]) / 1000,
    };
  }
  vertical = verticalMetrics(context, descriptor, vertical);
  if (isType3) {
    const bbox = numberArray(context, get(context, fontDict, 'FontBBox'));
    const yScale = fontMatrix?.[3] ?? 0.001;
    if (bbox && bbox.length === 4 && (bbox[3] ?? 0) > (bbox[1] ?? 0)) {
      vertical = { ascent: (bbox[3] ?? 0) * yScale, descent: Math.min(0, (bbox[1] ?? 0) * yScale) };
    }
  }

  const cache = new Map<number, Omit<DecodedGlyph, 'bytes'>>();
  const glyphFor = (code: number): Omit<DecodedGlyph, 'bytes'> => {
    const cached = cache.get(code);
    if (cached) return cached;
    const glyphName = encoding[code];
    let unicode = toUnicode?.map.get(codeKey(1, code)) ?? null;
    if (unicode === null && glyphName) unicode = glyphNameToUnicode(glyphName);
    let width: number | undefined;
    const index = code - firstChar;
    if (widths && index >= 0 && index < widths.length) width = widths[index];
    if (width === undefined && metrics && glyphName) {
      width = metrics.getWidthOfGlyph(glyphName) ?? undefined;
    }
    const result = {
      code,
      unicode,
      width: (width ?? missingWidth) * glyphScale,
      wordSpace: code === 32,
    };
    cache.set(code, result);
    return result;
  };

  return {
    resourceName,
    baseFont,
    kind: isType3 ? 'type3' : 'simple',
    embedded: isType3 || isEmbedded(context, descriptor),
    unsupported: isType3
      ? unsupported('TYPE3_FONT', 'Text drawn with a Type3 (procedural) font cannot be edited.')
      : null,
    ascent: vertical.ascent,
    descent: vertical.descent,
    decode(bytes) {
      return Array.from(bytes, (b) => ({ ...glyphFor(b), bytes: Uint8Array.of(b) }));
    },
    standardName: standard,
    glyphName: (code) => encoding[code],
  };
}

interface CidWidths {
  defaultWidth: number;
  widths: Map<number, number>;
}

function readCidWidths(context: PDFContext, cidFont: PDFDict): CidWidths {
  const defaultWidth = getNumber(context, cidFont, 'DW') ?? 1000;
  const widths = new Map<number, number>();
  const w = getArray(context, cidFont, 'W');
  if (w) {
    const items = w.asArray().map((item) => resolve(context, item));
    let i = 0;
    while (i < items.length) {
      const first = items[i];
      const second = items[i + 1];
      if (!(first instanceof PDFNumber)) break;
      if (second instanceof PDFArray) {
        const list = numberArray(context, second) ?? [];
        list.forEach((width, offset) => widths.set(first.asNumber() + offset, width));
        i += 2;
      } else {
        const third = items[i + 2];
        if (!(second instanceof PDFNumber) || !(third instanceof PDFNumber)) break;
        const last = Math.min(second.asNumber(), first.asNumber() + 0xffff);
        for (let cid = first.asNumber(); cid <= last; cid++) widths.set(cid, third.asNumber());
        i += 3;
      }
    }
  }
  return { defaultWidth, widths };
}

function type0Font(context: PDFContext, fontDict: PDFDict, resourceName: string): FontModel {
  const baseFont = getName(context, fontDict, 'BaseFont') ?? 'Unknown';
  const descendants = getArray(context, fontDict, 'DescendantFonts');
  const cidFontValue = descendants ? resolve(context, descendants.get(0)) : undefined;
  const cidFont = cidFontValue instanceof PDFDict ? cidFontValue : undefined;
  const descriptor = cidFont ? getDict(context, cidFont, 'FontDescriptor') : undefined;
  const cidWidths = cidFont
    ? readCidWidths(context, cidFont)
    : { defaultWidth: 1000, widths: new Map<number, number>() };
  const toUnicode = readToUnicode(context, fontDict);

  const encodingValue = get(context, fontDict, 'Encoding');
  const encodingName = nameText(encodingValue);
  let problem: Unsupported | null = null;
  if (encodingName === 'Identity-V') {
    problem = unsupported('VERTICAL', 'Vertical writing is not supported.');
  } else if (encodingName !== 'Identity-H') {
    const wmode =
      encodingValue instanceof PDFStream ? getNumber(context, encodingValue.dict, 'WMode') : 0;
    problem =
      wmode === 1
        ? unsupported('VERTICAL', 'Vertical writing is not supported.')
        : unsupported(
            'CID_CMAP',
            `Fonts using the "${encodingName ?? 'embedded'}" CMap are not supported; only Identity-H is.`,
          );
  }

  const vertical = verticalMetrics(context, descriptor, DEFAULT_VERTICAL);
  return {
    resourceName,
    baseFont,
    kind: 'type0',
    embedded: isEmbedded(context, descriptor),
    unsupported: problem,
    ascent: vertical.ascent,
    descent: vertical.descent,
    standardName: null,
    glyphName: () => undefined,
    decode(bytes) {
      const glyphs: DecodedGlyph[] = [];
      for (let i = 0; i < bytes.length; i += 2) {
        const pair = bytes.subarray(i, Math.min(i + 2, bytes.length));
        const code = pair.length === 2 ? ((pair[0] ?? 0) << 8) | (pair[1] ?? 0) : (pair[0] ?? 0);
        const width = cidWidths.widths.get(code) ?? cidWidths.defaultWidth;
        glyphs.push({
          code,
          bytes: Uint8Array.from(pair),
          unicode: toUnicode?.map.get(codeKey(pair.length, code)) ?? null,
          width: width / 1000,
          wordSpace: pair.length === 1 && code === 32,
        });
      }
      return glyphs;
    },
  };
}

/** Builds the model for a font dictionary. Unknown subtypes are treated as simple fonts. */
export function buildFontModel(
  context: PDFContext,
  fontDict: PDFDict,
  resourceName: string,
): FontModel {
  const subtype = getName(context, fontDict, 'Subtype') ?? 'Type1';
  if (subtype === 'Type0') return type0Font(context, fontDict, resourceName);
  return simpleFont(context, fontDict, resourceName, subtype);
}
