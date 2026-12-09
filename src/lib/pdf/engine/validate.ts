/**
 * Edit validation (before writing) and output verification (after writing).
 * Both are pure functions over the engine's text models so they can be unit-tested.
 */
import type {
  DocumentInfo,
  EditOperation,
  Glyph,
  GlyphSpan,
  OpIssue,
  PageInfo,
  PageTextModel,
  Point,
  TextRun,
  TextStyle,
} from './types';

export const DOCUMENT_OP_ID = 'document';

export interface TargetGlyph {
  run: TextRun;
  glyphIndex: number;
  glyph: Glyph;
}

export interface StructureContext {
  info: DocumentInfo;
  /** Text model of a page, or undefined when the page index is invalid. */
  page(pageIndex: number): PageTextModel | undefined;
}

function issue(
  opId: string,
  severity: OpIssue['severity'],
  code: string,
  message: string,
): OpIssue {
  return { opId, severity, code, message };
}

/** Resolves spans to glyphs; returns a message when a span does not exist. */
export function resolveTargets(
  page: PageTextModel,
  spans: GlyphSpan[],
): { glyphs: TargetGlyph[] } | { error: string } {
  const runs = new Map(page.runs.map((run) => [run.id, run]));
  const glyphs: TargetGlyph[] = [];
  for (const span of spans) {
    const run = runs.get(span.runId);
    if (!run) return { error: `Text run "${span.runId}" does not exist on this page.` };
    if (
      !Number.isInteger(span.start) ||
      !Number.isInteger(span.end) ||
      span.start < 0 ||
      span.end > run.glyphs.length ||
      span.start >= span.end
    ) {
      return { error: `Glyph range ${span.start}..${span.end} is outside run "${span.runId}".` };
    }
    for (let i = span.start; i < span.end; i++) {
      const glyph = run.glyphs[i];
      if (glyph) glyphs.push({ run, glyphIndex: i, glyph });
    }
  }
  return { glyphs };
}

export function glyphId(runId: string, glyphIndex: number): string {
  return `${runId}#${glyphIndex}`;
}

/** True for control characters other than line breaks, and for U+FFFD. */
export function hasInvalidChars(text: string): boolean {
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    if (char === '\n' || char === '\r') continue;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xfffd) return true;
  }
  return false;
}

function finite(...values: number[]): boolean {
  return values.every((v) => Number.isFinite(v));
}

function checkStyle(style: Partial<TextStyle> | undefined): string | null {
  if (!style) return null;
  if (style.size !== undefined && (!finite(style.size) || style.size <= 0 || style.size > 1000)) {
    return 'The font size must be between 0 and 1000 points.';
  }
  if (style.color) {
    const { r, g, b } = style.color;
    if (![r, g, b].every((v) => finite(v) && v >= 0 && v <= 1)) {
      return 'Colour components must be between 0 and 1.';
    }
  }
  if (style.family && !['original', 'sans', 'serif', 'mono'].includes(style.family)) {
    return `Unknown font family "${style.family}".`;
  }
  return null;
}

function insideBox(p: Point, page: PageInfo): boolean {
  const box = page.cropBox;
  return p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height;
}

/**
 * Structural checks that need no fonts: document and page editability, targets,
 * overlaps between operations, text and style values.
 */
export function validateStructure(ops: EditOperation[], ctx: StructureContext): OpIssue[] {
  const issues: OpIssue[] = [];
  if (ops.length === 0) return issues;
  if (ctx.info.editable !== true) {
    const { code, message } = ctx.info.editable;
    return ops.map((op) => issue(op.id, 'error', code, message));
  }
  if (ctx.info.signed) {
    issues.push(
      issue(
        DOCUMENT_OP_ID,
        'warning',
        'SIGNED',
        'This document is digitally signed. Saving changes will invalidate the signature.',
      ),
    );
  }
  const seenIds = new Set<string>();
  const claimed = new Map<string, string>(); // glyph id -> op id
  for (const op of ops) {
    const error = (code: string, message: string) =>
      issues.push(issue(op.id, 'error', code, message));
    if (seenIds.has(op.id)) {
      error('DUPLICATE_OP_ID', `Operation id "${op.id}" is used more than once.`);
      continue;
    }
    seenIds.add(op.id);
    const pageInfo = ctx.info.pages[op.pageIndex];
    const page = Number.isInteger(op.pageIndex) ? ctx.page(op.pageIndex) : undefined;
    if (!pageInfo || !page) {
      error('PAGE_OUT_OF_RANGE', `Page ${op.pageIndex + 1} does not exist.`);
      continue;
    }
    if (page.editable !== true) {
      error(page.editable.code, page.editable.message);
      continue;
    }
    if (op.kind === 'replace' || op.kind === 'delete') {
      if (op.target.length === 0) {
        error('TARGET_NOT_FOUND', 'The operation has no target text.');
        continue;
      }
      const resolved = resolveTargets(page, op.target);
      if ('error' in resolved) {
        error('TARGET_NOT_FOUND', resolved.error);
        continue;
      }
      const blocked = resolved.glyphs.find((t) => t.run.editable !== true);
      if (blocked && blocked.run.editable !== true) {
        error(blocked.run.editable.code, blocked.run.editable.message);
        continue;
      }
      let overlap = false;
      for (const target of resolved.glyphs) {
        const id = glyphId(target.run.id, target.glyphIndex);
        const owner = claimed.get(id);
        if (owner !== undefined) {
          overlap = true;
          error(
            'OVERLAPPING_TARGETS',
            owner === op.id
              ? 'The operation targets the same text twice.'
              : `The operation targets text that operation "${owner}" already edits.`,
          );
          break;
        }
        claimed.set(id, op.id);
      }
      if (overlap) continue;
    }
    if (op.kind === 'replace' || op.kind === 'add') {
      if (hasInvalidChars(op.text)) {
        error('INVALID_TEXT', 'The text contains control or replacement characters.');
        continue;
      }
      if (op.kind === 'add' && op.text.trim() === '') {
        error('EMPTY_TEXT', 'Added text must not be empty.');
        continue;
      }
      const styleProblem = checkStyle(op.style);
      if (styleProblem || (op.kind === 'add' && !finite(op.style.size))) {
        error('INVALID_STYLE', styleProblem ?? 'The font size is invalid.');
        continue;
      }
      if (op.box && (!finite(op.box.width) || op.box.width <= 0)) {
        error('INVALID_STYLE', 'The text box width must be a positive number.');
        continue;
      }
      if (op.origin) {
        if (!finite(op.origin.x, op.origin.y)) {
          error('INVALID_POSITION', 'The text position is not a valid point.');
          continue;
        }
        if (!insideBox(op.origin, pageInfo)) {
          issues.push(
            issue(op.id, 'warning', 'OUTSIDE_PAGE', 'The text starts outside the visible page.'),
          );
        }
      }
    }
  }
  return issues;
}

// --- Output verification ---------------------------------------------------------

const POSITION_TOLERANCE = 0.01;
const ANCHOR_TOLERANCE = 0.05;

export interface PageExpectation {
  /** glyphId(runId, glyphIndex) of every removed original glyph. */
  removed: Set<string>;
  /** All inserted text on the page (any order). */
  inserted: string[];
  /** Baseline origins where inserted lines must start (page user space). */
  anchors?: Point[];
}

function charsOf(text: string): string[] {
  return Array.from(text.replace(/\s+/gu, '')).sort();
}

function positionKey(unicode: string, origin: Point): string {
  return `${unicode}@${Math.round(origin.x / POSITION_TOLERANCE)},${Math.round(origin.y / POSITION_TOLERANCE)}`;
}

/** Index of output glyphs by text and rounded origin (with neighbouring cells). */
class GlyphIndex {
  private readonly buckets = new Map<string, Glyph[]>();

  constructor(runs: TextRun[]) {
    for (const run of runs) {
      for (const glyph of run.glyphs) {
        const key = positionKey(glyph.unicode, glyph.origin);
        const list = this.buckets.get(key) ?? [];
        list.push(glyph);
        this.buckets.set(key, list);
      }
    }
  }

  take(unicode: string, origin: Point): boolean {
    const cx = Math.round(origin.x / POSITION_TOLERANCE);
    const cy = Math.round(origin.y / POSITION_TOLERANCE);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = this.buckets.get(`${unicode}@${cx + dx},${cy + dy}`);
        if (list && list.length > 0) {
          list.pop();
          return true;
        }
      }
    }
    return false;
  }

  remaining(): Glyph[] {
    return Array.from(this.buckets.values()).flat();
  }
}

/**
 * Compares the text of a page before and after editing. Every original glyph that was
 * not removed must still be present at the same position; everything else on the page
 * must be exactly the inserted text. Returns problems (empty when the page is correct).
 */
export function verifyPage(
  before: PageTextModel,
  after: PageTextModel,
  expectation: PageExpectation,
): string[] {
  const problems: string[] = [];
  if (after.editable !== true) {
    problems.push(`page ${before.pageIndex + 1} cannot be read back (${after.editable.message})`);
    return problems;
  }
  const index = new GlyphIndex(after.runs);
  let moved = 0;
  for (const run of before.runs) {
    run.glyphs.forEach((glyph, glyphIndex) => {
      if (expectation.removed.has(glyphId(run.id, glyphIndex))) return;
      if (!index.take(glyph.unicode, glyph.origin)) moved += 1;
    });
  }
  if (moved > 0) {
    problems.push(`${moved} unedited glyph(s) on page ${before.pageIndex + 1} moved or vanished`);
  }
  const remaining = index.remaining();
  const extra = charsOf(remaining.map((g) => g.unicode).join(''));
  const expected = charsOf(expectation.inserted.join(''));
  if (extra.join('') !== expected.join('')) {
    problems.push(
      `page ${before.pageIndex + 1} does not contain exactly the expected new text (old text may remain or new text is missing)`,
    );
  }
  const misplaced = (expectation.anchors ?? []).filter(
    (anchor) =>
      !remaining.some(
        (g) =>
          Math.abs(g.origin.x - anchor.x) <= ANCHOR_TOLERANCE &&
          Math.abs(g.origin.y - anchor.y) <= ANCHOR_TOLERANCE,
      ),
  );
  if (misplaced.length > 0) {
    problems.push(`new text on page ${before.pageIndex + 1} is not at the requested position`);
  }
  return problems;
}

/** Page count, sizes and rotation must be unchanged. */
export function verifyDocumentShape(before: DocumentInfo, after: DocumentInfo): string[] {
  const problems: string[] = [];
  if (before.pageCount !== after.pageCount) {
    problems.push(`page count changed from ${before.pageCount} to ${after.pageCount}`);
    return problems;
  }
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  before.pages.forEach((page, i) => {
    const other = after.pages[i];
    if (
      !other ||
      page.rotate !== other.rotate ||
      !same(page.width, other.width) ||
      !same(page.height, other.height) ||
      !same(page.cropBox.x, other.cropBox.x) ||
      !same(page.cropBox.y, other.cropBox.y) ||
      !same(page.mediaBox.x, other.mediaBox.x) ||
      !same(page.mediaBox.y, other.mediaBox.y)
    ) {
      problems.push(`size or rotation of page ${i + 1} changed`);
    }
  });
  return problems;
}
