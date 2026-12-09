import { describe, expect, it } from 'vitest';
import { latin1Bytes } from '@/lib/pdf/content/serialize';
import { codeKey, decodeUtf16be, parseToUnicode } from './cmap';

const CMAP = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
3 beginbfchar
<0003> <0020>
<0010> <00660069>
<0011> <D83DDE00>
endbfchar
2 beginbfrange
<0020> <0022> <0041>
<0030> <0031> [<03A9> <00E9>]
endbfrange
endcmap
CMapName currentdict /CMap defineresource pop
end
end`;

describe('parseToUnicode', () => {
  const map = parseToUnicode(latin1Bytes(CMAP));

  it('reads codespace ranges', () => {
    expect(map.codespaces).toEqual([{ byteLength: 2, low: 0, high: 0xffff }]);
  });

  it('maps bfchar entries, including ligatures and surrogate pairs', () => {
    expect(map.map.get(codeKey(2, 3))).toBe(' ');
    expect(map.map.get(codeKey(2, 0x10))).toBe('fi');
    expect(map.map.get(codeKey(2, 0x11))).toBe('\u{1F600}');
  });

  it('maps incrementing and array bfranges', () => {
    expect([0x20, 0x21, 0x22].map((c) => map.map.get(codeKey(2, c)))).toEqual(['A', 'B', 'C']);
    expect(map.map.get(codeKey(2, 0x30))).toBe('Ω');
    expect(map.map.get(codeKey(2, 0x31))).toBe('é');
  });

  it('keeps code lengths apart', () => {
    expect(map.map.get(codeKey(1, 0x20))).toBeUndefined();
  });
});

describe('decodeUtf16be', () => {
  it('decodes BMP characters', () => {
    expect(decodeUtf16be(Uint8Array.of(0x00, 0x41, 0x20, 0xac))).toBe('A€');
  });
});
