import { describe, expect, it } from 'vitest';
import {
  MAC_ROMAN_ENCODING,
  STANDARD_ENCODING,
  WIN_ANSI_ENCODING,
  glyphNameToUnicode,
} from './encodings';

describe('encodings', () => {
  it('WinAnsi maps the Windows-1252 upper half', () => {
    expect(WIN_ANSI_ENCODING[0x41]).toBe('A');
    expect(WIN_ANSI_ENCODING[0x80]).toBe('Euro');
    expect(WIN_ANSI_ENCODING[0xe9]).toBe('eacute');
  });

  it('StandardEncoding differs from WinAnsi where the spec says so', () => {
    expect(STANDARD_ENCODING[39]).toBe('quoteright');
    expect(STANDARD_ENCODING[96]).toBe('quoteleft');
    expect(STANDARD_ENCODING[0xae]).toBe('fi');
    expect(STANDARD_ENCODING[0xe9]).toBe('Oslash');
  });

  it('MacRoman maps its upper half', () => {
    expect(MAC_ROMAN_ENCODING[0x8e]).toBe('eacute');
    expect(MAC_ROMAN_ENCODING[0x41]).toBe('A');
  });
});

describe('glyphNameToUnicode', () => {
  it.each([
    ['A', 'A'],
    ['eacute', 'é'],
    ['Euro', '€'],
    ['fi', 'ﬁ'],
    ['uni20AC', '€'],
    ['uni00660069', 'fi'],
    ['u1F600', '\u{1F600}'],
    ['a.sc', 'a'],
  ])('%s -> %j', (name, expected) => {
    expect(glyphNameToUnicode(name)).toBe(expected);
  });

  it('returns null for unknown names', () => {
    expect(glyphNameToUnicode('g123')).toBeNull();
  });
});
