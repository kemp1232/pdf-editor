import { describe, expect, it } from 'vitest';
import type { Matrix } from '@/lib/geometry/matrix';
import { groupText } from './grouping';
import type { Glyph, TextRun } from './types';

let counter = 0;

/** Builds a horizontal (or rotated) run with monospaced glyphs of width 0.5 em. */
function makeRun(
  text: string,
  x: number,
  y: number,
  size = 10,
  angle = 0,
  editable: TextRun['editable'] = true,
): TextRun {
  const id = `p0:c:o${counter++}`;
  const rad = (angle * Math.PI) / 180;
  const dir = { x: Math.cos(rad), y: Math.sin(rad) };
  const up = { x: -dir.y, y: dir.x };
  const advance = 0.5 * size;
  const glyphs: Glyph[] = Array.from(text).map((ch, i) => {
    const ox = x + dir.x * advance * i;
    const oy = y + dir.y * advance * i;
    const at = (a: number, h: number) => ({
      x: ox + dir.x * a + up.x * h,
      y: oy + dir.y * a + up.y * h,
    });
    return {
      unicode: ch,
      code: Uint8Array.of(ch.charCodeAt(0)),
      quad: [
        at(0, -0.2 * size),
        at(advance, -0.2 * size),
        at(advance, 0.8 * size),
        at(0, 0.8 * size),
      ],
      origin: { x: ox, y: oy },
      advance,
      ref: { streamKey: 'c', opIndex: counter, operandIndex: 0, glyphIndex: i },
    };
  });
  const tm: Matrix = [dir.x, dir.y, -dir.y, dir.x, x, y];
  return {
    id,
    pageIndex: 0,
    text,
    glyphs,
    bbox: { x, y, width: 0, height: 0 },
    baselineOrigin: { x, y },
    angle,
    font: { resourceName: 'F1', baseFont: 'Test', kind: 'simple', embedded: false },
    fontSize: size,
    fill: null,
    textMatrix: tm,
    ctm: [1, 0, 0, 1, 0, 0],
    renderMode: 0,
    editable,
  };
}

describe('groupText', () => {
  it('splits words on spaces and joins fragments that touch', () => {
    const runs = [makeRun('Par', 0, 100), makeRun('ti', 15, 100), makeRun('tion done', 25, 100)];
    const { words, lines } = groupText(0, runs);
    expect(words.map((w) => w.text)).toEqual(['Partition', 'done']);
    expect(words[0]?.spans).toEqual([
      { runId: runs[0]?.id, start: 0, end: 3 },
      { runId: runs[1]?.id, start: 0, end: 2 },
      { runId: runs[2]?.id, start: 0, end: 4 },
    ]);
    expect(lines.map((l) => l.text)).toEqual(['Partition done']);
  });

  it('splits words on a visible gap without a space glyph', () => {
    const { words, lines } = groupText(0, [makeRun('Hello', 0, 100), makeRun('World', 28, 100)]);
    expect(words.map((w) => w.text)).toEqual(['Hello', 'World']);
    expect(lines.map((l) => l.text)).toEqual(['Hello World']);
  });

  it('keeps distant columns and different baselines on separate lines', () => {
    const { lines } = groupText(0, [
      makeRun('Left', 0, 100),
      makeRun('Right', 300, 100),
      makeRun('Below', 0, 50),
    ]);
    expect(lines.map((l) => l.text)).toEqual(['Left', 'Right', 'Below']);
  });

  it('groups a paragraph into one block and separates distant or differently sized text', () => {
    const { blocks } = groupText(0, [
      makeRun('First line', 0, 100),
      makeRun('Second line', 0, 88),
      makeRun('Third line', 0, 76),
      makeRun('Heading', 0, 200, 24),
      makeRun('Far away', 0, 20),
    ]);
    expect(blocks.map((b) => b.text)).toEqual([
      'First line\nSecond line\nThird line',
      'Heading',
      'Far away',
    ]);
  });

  it('does not merge rotated text with horizontal text', () => {
    const { words } = groupText(0, [makeRun('ab', 0, 0), makeRun('cd', 10, 0, 10, 45)]);
    expect(words.map((w) => w.text)).toEqual(['ab', 'cd']);
  });

  it('propagates the first non-editable reason and builds deterministic ids', () => {
    const blocked = { code: 'FORM_XOBJECT' as const, message: 'read-only' };
    const runs = [makeRun('ok', 0, 0), makeRun('no', 10, 0, 10, 0, blocked)];
    const first = groupText(0, runs);
    expect(first.words).toHaveLength(1);
    expect(first.words[0]?.editable).toEqual(blocked);
    expect(groupText(0, runs).words.map((w) => w.id)).toEqual(first.words.map((w) => w.id));
    expect(first.words[0]?.id).toBe(`${runs[0]?.id}:w0`);
    expect(first.lines[0]?.id).toBe(`${runs[0]?.id}:l0`);
  });

  it('returns empty groups for no text', () => {
    expect(groupText(0, [])).toEqual({ words: [], lines: [], blocks: [] });
  });
});
