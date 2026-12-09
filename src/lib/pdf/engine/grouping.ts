/**
 * Conservative grouping of glyphs into words, lines and blocks. Grouping follows
 * content order and geometry only; it never merges text with different baselines
 * directions or far-apart columns.
 */
import { multiply, quadBounds, type Point, type Quad } from '@/lib/geometry/matrix';
import type { Editability, GlyphSpan, TextRun, TextUnit } from './types';

interface GlyphItem {
  run: TextRun;
  index: number;
  unicode: string;
  quad: Quad;
  origin: Point;
  end: Point;
  size: number;
  dir: Point;
}

interface Group {
  items: GlyphItem[];
  start: Point;
  end: Point;
  dir: Point;
  size: number;
}

const DIRECTION_TOLERANCE = Math.cos((1 * Math.PI) / 180);

function sameDirection(a: Point, b: Point): boolean {
  return a.x * b.x + a.y * b.y >= DIRECTION_TOLERANCE;
}

/** Offset of `p` from `origin` along and perpendicular to `dir`. */
function project(origin: Point, dir: Point, p: Point): { along: number; perp: number } {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { along: dx * dir.x + dy * dir.y, perp: -dx * dir.y + dy * dir.x };
}

function glyphItems(runs: readonly TextRun[]): GlyphItem[] {
  const items: GlyphItem[] = [];
  for (const run of runs) {
    const rad = (run.angle * Math.PI) / 180;
    const dir = { x: Math.cos(rad), y: Math.sin(rad) };
    const textSpace = multiply(run.textMatrix, run.ctm);
    const userScale = Math.hypot(textSpace[0], textSpace[1]);
    run.glyphs.forEach((glyph, index) => {
      // The end is the advance position (includes Tc/Tz), so letter-spaced text stays one word.
      const advance = glyph.advance * userScale;
      items.push({
        run,
        index,
        unicode: glyph.unicode,
        quad: glyph.quad,
        origin: glyph.origin,
        end: { x: glyph.origin.x + dir.x * advance, y: glyph.origin.y + dir.y * advance },
        size: run.fontSize,
        dir,
      });
    });
  }
  return items;
}

function spansOf(items: readonly GlyphItem[]): GlyphSpan[] {
  const spans: GlyphSpan[] = [];
  for (const item of items) {
    const last = spans[spans.length - 1];
    if (last && last.runId === item.run.id && last.end === item.index) {
      last.end = item.index + 1;
    } else {
      spans.push({ runId: item.run.id, start: item.index, end: item.index + 1 });
    }
  }
  return spans;
}

function editabilityOf(items: readonly GlyphItem[]): Editability {
  for (const item of items) {
    if (item.run.editable !== true) return item.run.editable;
  }
  return true;
}

function makeGroup(items: GlyphItem[]): Group {
  const first = items[0];
  const last = items[items.length - 1];
  if (!first || !last) throw new Error('Empty group');
  return {
    items,
    start: first.origin,
    end: last.end,
    dir: first.dir,
    size: Math.max(...items.map((i) => i.size)),
  };
}

function isWhitespace(text: string): boolean {
  return text.trim() === '';
}

export function groupWords(runs: readonly TextRun[]): Group[] {
  const words: Group[] = [];
  let current: GlyphItem[] = [];
  const flush = () => {
    if (current.length > 0) words.push(makeGroup(current));
    current = [];
  };
  for (const item of glyphItems(runs)) {
    if (isWhitespace(item.unicode)) {
      flush();
      continue;
    }
    const prev = current[current.length - 1];
    if (prev) {
      const size = Math.max(prev.size, item.size, 0.001);
      const { along, perp } = project(prev.end, prev.dir, item.origin);
      const joins =
        sameDirection(prev.dir, item.dir) &&
        Math.abs(perp) <= 0.2 * size &&
        along >= -0.25 * size &&
        along <= 0.15 * size;
      if (!joins) flush();
    }
    current.push(item);
  }
  flush();
  return words;
}

function joinGroups(groups: Group[][], separator: string): string {
  return groups
    .map((parts) => parts.map((g) => g.items.map((i) => i.unicode).join('')).join(' '))
    .join(separator);
}

function toUnit(
  kind: TextUnit['kind'],
  pageIndex: number,
  items: GlyphItem[],
  text: string,
): TextUnit {
  const first = items[0];
  if (!first) throw new Error('Empty unit');
  const prefix = kind === 'word' ? 'w' : kind === 'line' ? 'l' : 'b';
  return {
    id: `${first.run.id}:${prefix}${first.index}`,
    kind,
    pageIndex,
    text,
    bbox: quadBounds(items.map((i) => i.quad)),
    spans: spansOf(items),
    editable: editabilityOf(items),
  };
}

export interface GroupedText {
  words: TextUnit[];
  lines: TextUnit[];
  blocks: TextUnit[];
}

export function groupText(pageIndex: number, runs: readonly TextRun[]): GroupedText {
  const words = groupWords(runs);

  const lines: Group[][] = [];
  for (const word of words) {
    const line = lines[lines.length - 1];
    const prev = line?.[line.length - 1];
    const first = line?.[0];
    if (line && prev && first) {
      const size = Math.max(prev.size, word.size);
      const { perp } = project(first.start, first.dir, word.start);
      const { along } = project(prev.end, prev.dir, word.start);
      if (
        sameDirection(prev.dir, word.dir) &&
        Math.abs(perp) <= 0.3 * size &&
        along >= -0.5 * size &&
        along <= 2.5 * size
      ) {
        line.push(word);
        continue;
      }
    }
    lines.push([word]);
  }

  const blocks: Group[][][] = [];
  for (const line of lines) {
    const block = blocks[blocks.length - 1];
    const prevLine = block?.[block.length - 1];
    const prevFirst = prevLine?.[0];
    const prevLast = prevLine?.[prevLine.length - 1];
    const first = line[0];
    const last = line[line.length - 1];
    if (block && prevFirst && prevLast && first && last) {
      const size = Math.max(prevFirst.size, first.size);
      const ratio =
        Math.max(prevFirst.size, first.size) /
        Math.max(0.001, Math.min(prevFirst.size, first.size));
      const { along: startAlong, perp } = project(prevFirst.start, prevFirst.dir, first.start);
      const prevEnd = project(prevFirst.start, prevFirst.dir, prevLast.end).along;
      const lineEnd = project(prevFirst.start, prevFirst.dir, last.end).along;
      const overlaps = startAlong <= prevEnd + size && lineEnd >= -size;
      if (
        sameDirection(prevFirst.dir, first.dir) &&
        ratio <= 1.3 &&
        perp < 0 &&
        -perp <= 1.8 * size &&
        overlaps
      ) {
        block.push(line);
        continue;
      }
    }
    blocks.push([line]);
  }

  return {
    words: words.map((w) => toUnit('word', pageIndex, w.items, joinGroups([[w]], ''))),
    lines: lines.map((l) =>
      toUnit(
        'line',
        pageIndex,
        l.flatMap((w) => w.items),
        joinGroups([l], ''),
      ),
    ),
    blocks: blocks.map((b) =>
      toUnit(
        'block',
        pageIndex,
        b.flatMap((l) => l.flatMap((w) => w.items)),
        joinGroups(b, '\n'),
      ),
    ),
  };
}
