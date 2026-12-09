/**
 * Simple-font encodings (code -> glyph name) and glyph name -> Unicode lookup.
 * WinAnsi, Symbol and ZapfDingbats tables come from @pdf-lib/standard-fonts (MIT).
 * StandardEncoding is transcribed from the PDF specification (Annex D).
 * MacRoman uses the platform TextDecoder ("macintosh").
 */
import { Encodings } from '@pdf-lib/standard-fonts';

export type EncodingTable = ReadonlyArray<string | undefined>;

type StandardFontsEncoding = (typeof Encodings)['WinAnsi'];

function tableFromStandardFonts(encoding: StandardFontsEncoding): {
  table: EncodingTable;
  nameToUnicode: Map<string, string>;
} {
  const table: (string | undefined)[] = new Array(256).fill(undefined);
  const nameToUnicode = new Map<string, string>();
  for (const codePoint of encoding.supportedCodePoints) {
    const { code, name } = encoding.encodeUnicodeCodePoint(codePoint);
    if (code >= 0 && code < 256 && table[code] === undefined) table[code] = name;
    if (!nameToUnicode.has(name)) nameToUnicode.set(name, String.fromCodePoint(codePoint));
  }
  return { table, nameToUnicode };
}

const winAnsi = tableFromStandardFonts(Encodings.WinAnsi);
const symbol = tableFromStandardFonts(Encodings.Symbol);
const zapf = tableFromStandardFonts(Encodings.ZapfDingbats);

export const WIN_ANSI_ENCODING: EncodingTable = winAnsi.table;
export const SYMBOL_ENCODING: EncodingTable = symbol.table;
export const ZAPF_DINGBATS_ENCODING: EncodingTable = zapf.table;

const ASCII_NAMES: Record<number, string> = {};
for (let code = 32; code < 127; code++) {
  const name = WIN_ANSI_ENCODING[code];
  if (name) ASCII_NAMES[code] = name;
}

function buildStandardEncoding(): EncodingTable {
  const table: (string | undefined)[] = new Array(256).fill(undefined);
  for (const [code, name] of Object.entries(ASCII_NAMES)) table[Number(code)] = name;
  table[39] = 'quoteright';
  table[96] = 'quoteleft';
  const upper: Record<number, string> = {
    161: 'exclamdown',
    162: 'cent',
    163: 'sterling',
    164: 'fraction',
    165: 'yen',
    166: 'florin',
    167: 'section',
    168: 'currency',
    169: 'quotesingle',
    170: 'quotedblleft',
    171: 'guillemotleft',
    172: 'guilsinglleft',
    173: 'guilsinglright',
    174: 'fi',
    175: 'fl',
    177: 'endash',
    178: 'dagger',
    179: 'daggerdbl',
    180: 'periodcentered',
    182: 'paragraph',
    183: 'bullet',
    184: 'quotesinglbase',
    185: 'quotedblbase',
    186: 'quotedblright',
    187: 'guillemotright',
    188: 'ellipsis',
    189: 'perthousand',
    191: 'questiondown',
    193: 'grave',
    194: 'acute',
    195: 'circumflex',
    196: 'tilde',
    197: 'macron',
    198: 'breve',
    199: 'dotaccent',
    200: 'dieresis',
    202: 'ring',
    203: 'cedilla',
    205: 'hungarumlaut',
    206: 'ogonek',
    207: 'caron',
    208: 'emdash',
    225: 'AE',
    227: 'ordfeminine',
    232: 'Lslash',
    233: 'Oslash',
    234: 'OE',
    235: 'ordmasculine',
    241: 'ae',
    245: 'dotlessi',
    248: 'lslash',
    249: 'oslash',
    250: 'oe',
    251: 'germandbls',
  };
  for (const [code, name] of Object.entries(upper)) table[Number(code)] = name;
  return table;
}

export const STANDARD_ENCODING: EncodingTable = buildStandardEncoding();

/** Glyph names used by the standard encodings that WinAnsi does not cover. */
const EXTRA_GLYPH_NAMES: Record<string, string> = {
  fi: 'ﬁ',
  fl: 'ﬂ',
  ff: 'ﬀ',
  ffi: 'ﬃ',
  ffl: 'ﬄ',
  dotlessi: 'ı',
  Lslash: 'Ł',
  lslash: 'ł',
  fraction: '⁄',
  hungarumlaut: '˝',
  ogonek: '˛',
  caron: 'ˇ',
  breve: '˘',
  dotaccent: '˙',
  ring: '˚',
  minus: '−',
  quotesingle: "'",
  nbspace: ' ',
  sfthyphen: '­',
  Euro: '€',
  space: ' ',
};

const GLYPH_TO_UNICODE = new Map<string, string>([
  ...zapf.nameToUnicode,
  ...symbol.nameToUnicode,
  ...winAnsi.nameToUnicode,
  ...Object.entries(EXTRA_GLYPH_NAMES),
]);

/** Resolves a glyph name to Unicode, including uniXXXX and uXXXX[XX] forms. */
export function glyphNameToUnicode(name: string): string | null {
  const known = GLYPH_TO_UNICODE.get(name);
  if (known !== undefined) return known;
  const base = name.split('.')[0] ?? name; // "a.sc" -> "a"
  if (base !== name) {
    const fromBase = GLYPH_TO_UNICODE.get(base);
    if (fromBase !== undefined) return fromBase;
  }
  let match = /^uni((?:[0-9A-F]{4})+)$/.exec(base);
  if (match?.[1]) {
    let out = '';
    for (let i = 0; i < match[1].length; i += 4) {
      out += String.fromCharCode(parseInt(match[1].slice(i, i + 4), 16));
    }
    return out;
  }
  match = /^u([0-9A-F]{4,6})$/.exec(base);
  if (match?.[1]) {
    const cp = parseInt(match[1], 16);
    if (cp <= 0x10ffff) return String.fromCodePoint(cp);
  }
  return null;
}

const macDecoder = new TextDecoder('macintosh');

/** Mac OS Roman, built from the platform decoder; glyph names come from WinAnsi/extras. */
function buildMacRoman(): { table: EncodingTable; unicode: ReadonlyArray<string | undefined> } {
  const unicodeToName = new Map<string, string>();
  for (const [name, text] of GLYPH_TO_UNICODE) {
    if (!unicodeToName.has(text)) unicodeToName.set(text, name);
  }
  const table: (string | undefined)[] = new Array(256).fill(undefined);
  const unicode: (string | undefined)[] = new Array(256).fill(undefined);
  for (let code = 32; code < 256; code++) {
    if (code === 127) continue;
    const text = macDecoder.decode(Uint8Array.of(code));
    unicode[code] = text;
    table[code] =
      code < 127 ? (ASCII_NAMES[code] ?? unicodeToName.get(text)) : unicodeToName.get(text);
  }
  table[39] = 'quotesingle';
  table[96] = 'grave';
  return { table, unicode };
}

const macRoman = buildMacRoman();
export const MAC_ROMAN_ENCODING: EncodingTable = macRoman.table;

export type BaseEncodingName =
  'StandardEncoding' | 'WinAnsiEncoding' | 'MacRomanEncoding' | 'Symbol' | 'ZapfDingbats';

export function baseEncodingTable(name: BaseEncodingName): EncodingTable {
  switch (name) {
    case 'StandardEncoding':
      return STANDARD_ENCODING;
    case 'WinAnsiEncoding':
      return WIN_ANSI_ENCODING;
    case 'MacRomanEncoding':
      return MAC_ROMAN_ENCODING;
    case 'Symbol':
      return SYMBOL_ENCODING;
    case 'ZapfDingbats':
      return ZAPF_DINGBATS_ENCODING;
  }
}
