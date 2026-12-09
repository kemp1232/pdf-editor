/**
 * Pure helpers that turn UI actions into engine edit operations. Targets are the engine's
 * own glyph spans of the selected unit, so two units with the same text (duplicates) give
 * distinct, non-overlapping targets.
 */
import type { Point } from '@/lib/geometry/matrix';
import type {
  EditOperation,
  GlyphSpan,
  PageTextModel,
  RGB,
  TextRun,
  TextStyle,
} from '@/lib/pdf/engine/types';
import { describeFontName } from '@/lib/pdf/fonts/font-names';

export type ReplaceOp = Extract<EditOperation, { kind: 'replace' }>;
export type DeleteOp = Extract<EditOperation, { kind: 'delete' }>;
export type AddOp = Extract<EditOperation, { kind: 'add' }>;
/** Operations that draw text (and so can be selected, edited, moved and resized). */
export type TextOp = ReplaceOp | AddOp;
export type TextBox = { width: number; wrap: boolean };

export const BLACK: RGB = { r: 0, g: 0, b: 0 };

export const DEFAULT_TEXT_STYLE: TextStyle = {
  family: 'sans',
  bold: false,
  italic: false,
  size: 12,
  color: BLACK,
};

export const MIN_FONT_SIZE = 1;
export const MAX_FONT_SIZE = 400;

/** What the UI knows about the original text behind a unit or a replace op. */
export interface TextBase {
  /** First glyph's baseline origin (page user space). */
  origin: Point;
  /** Baseline angle in degrees (page user space). */
  angle: number;
  /** The original look: family 'original', weight / slant guessed from the font name. */
  style: TextStyle;
  /** Font name without the subset prefix. */
  fontName: string;
}

export function isTextOp(op: EditOperation): op is TextOp {
  return op.kind === 'replace' || op.kind === 'add';
}

function runsById(model: PageTextModel): Map<string, TextRun> {
  return new Map(model.runs.map((run) => [run.id, run]));
}

/** Base geometry and style of the original text covered by `spans` (null if unknown). */
export function textBaseOf(model: PageTextModel, spans: readonly GlyphSpan[]): TextBase | null {
  const first = spans[0];
  if (!first) return null;
  const run = runsById(model).get(first.runId);
  const glyph = run?.glyphs[first.start];
  if (!run || !glyph) return null;
  const face = describeFontName(run.font.baseFont);
  return {
    origin: { ...glyph.origin },
    angle: run.angle,
    fontName: run.font.baseFont.replace(/^[A-Z]{6}\+/, ''),
    style: {
      family: 'original',
      bold: face.bold,
      italic: face.italic,
      size: Math.round(run.fontSize * 100) / 100,
      color: run.fill ? { ...run.fill } : BLACK,
    },
  };
}

/** Effective style of a text operation (replace: its overrides on top of the base). */
export function effectiveStyle(op: TextOp, base: TextStyle | null): TextStyle {
  if (op.kind === 'add') return op.style;
  return { ...(base ?? DEFAULT_TEXT_STYLE), ...op.style };
}

/** Normalises line breaks typed into the editor. */
export function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function copySpans(spans: readonly GlyphSpan[]): GlyphSpan[] {
  return spans.map((s) => ({ runId: s.runId, start: s.start, end: s.end }));
}

export function buildReplaceOp(
  id: string,
  pageIndex: number,
  target: readonly GlyphSpan[],
  text: string,
  extra: { style?: Partial<TextStyle>; origin?: Point; box?: TextBox } = {},
): ReplaceOp {
  const op: ReplaceOp = {
    kind: 'replace',
    id,
    pageIndex,
    target: copySpans(target),
    text: normalizeText(text),
  };
  if (extra.style && Object.keys(extra.style).length > 0) op.style = { ...extra.style };
  if (extra.origin) op.origin = { ...extra.origin };
  if (extra.box) op.box = { ...extra.box };
  return op;
}

export function buildDeleteOp(
  id: string,
  pageIndex: number,
  target: readonly GlyphSpan[],
): DeleteOp {
  return { kind: 'delete', id, pageIndex, target: copySpans(target) };
}

export function buildAddOp(
  id: string,
  pageIndex: number,
  text: string,
  style: TextStyle,
  origin: Point,
  box?: TextBox,
): AddOp {
  const op: AddOp = {
    kind: 'add',
    id,
    pageIndex,
    text: normalizeText(text),
    style: { ...style, color: { ...style.color } },
    origin: { ...origin },
  };
  if (box) op.box = { ...box };
  return op;
}

/** Applies a style patch: replace ops keep only overrides, add ops keep a full style. */
export function withStyle<T extends TextOp>(op: T, patch: Partial<TextStyle>): T {
  if (op.kind === 'add') return { ...op, style: { ...op.style, ...patch } };
  return { ...op, style: { ...op.style, ...patch } };
}

/** Deletes the text of an operation: replace -> delete (same id), add -> removed (null). */
export function deletedVersion(op: EditOperation): DeleteOp | null {
  if (op.kind === 'add') return null;
  return buildDeleteOp(op.id, op.pageIndex, op.target);
}

/** The op list with `op` replacing the entry with the same id (or appended). */
export function upsertOp(ops: readonly EditOperation[], op: EditOperation): EditOperation[] {
  const index = ops.findIndex((o) => o.id === op.id);
  if (index < 0) return [...ops, op];
  const next = [...ops];
  next[index] = op;
  return next;
}

export function removeOp(ops: readonly EditOperation[], id: string): EditOperation[] {
  return ops.filter((o) => o.id !== id);
}

/** True when two span lists share at least one glyph. */
export function spansOverlap(a: readonly GlyphSpan[], b: readonly GlyphSpan[]): boolean {
  return a.some((x) => b.some((y) => x.runId === y.runId && x.start < y.end && y.start < x.end));
}

/** Glyph spans already claimed by replace / delete operations on a page. */
export function claimedSpans(ops: readonly EditOperation[], pageIndex: number): GlyphSpan[] {
  const spans: GlyphSpan[] = [];
  for (const op of ops) {
    if (op.pageIndex === pageIndex && op.kind !== 'add') spans.push(...op.target);
  }
  return spans;
}

/** Stable structural comparison of operations (used for "unchanged" checks). */
export function sameOp(a: EditOperation | null, b: EditOperation | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Content signature of an op (everything that affects the output). */
export function opSignature(op: EditOperation): string {
  return JSON.stringify(op);
}

/** "#rrggbb" for a colour input. */
export function rgbToHex(color: RGB): string {
  const part = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

export function hexToRgb(hex: string): RGB | null {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) return null;
  const [, r, g, b] = match;
  return {
    r: Number.parseInt(r ?? '0', 16) / 255,
    g: Number.parseInt(g ?? '0', 16) / 255,
    b: Number.parseInt(b ?? '0', 16) / 255,
  };
}

export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TEXT_STYLE.size;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size * 10) / 10));
}
