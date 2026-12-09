import type { Matrix, Point, Quad, Rect } from '@/lib/geometry/matrix';

export type { Matrix, Point, Quad, Rect };

/** Colour components in the range 0..1. */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

export type UnsupportedCode =
  | 'TYPE3_FONT'
  | 'VERTICAL'
  | 'UNMAPPED_ENCODING'
  | 'CID_CMAP'
  | 'FORM_XOBJECT'
  | 'ACTUALTEXT'
  | 'INVISIBLE_TEXT'
  | 'ZERO_FONT_SIZE'
  | 'ENCRYPTED'
  | 'PARSE_ERROR';

export interface Unsupported {
  code: UnsupportedCode;
  message: string;
}

export type Editability = true | Unsupported;

/** Identifies one glyph inside a content stream of the original document. */
export interface GlyphRef {
  /** "c" for the page content, "x<num>.<gen>" for a Form XObject. */
  streamKey: string;
  /** Index of the text-showing operator in the stream's operator list. */
  opIndex: number;
  /** Index of the string operand (TJ array element index, 0 for Tj/'/"). */
  operandIndex: number;
  /** Index of the glyph inside that string operand. */
  glyphIndex: number;
}

export interface Glyph {
  /** Unicode text of the glyph, or U+FFFD when the font has no mapping. */
  unicode: string;
  code: Uint8Array;
  /** Glyph box in page user space (counter-clockwise from bottom-left). */
  quad: Quad;
  /** Baseline origin in page user space. */
  origin: Point;
  /** Horizontal displacement in text space units (includes Tc/Tw/Tz). */
  advance: number;
  ref: GlyphRef;
}

export interface RunFont {
  resourceName: string;
  baseFont: string;
  kind: 'simple' | 'type0' | 'type3';
  embedded: boolean;
}

export interface TextRun {
  /** Deterministic id, e.g. "p3:c:o41" or "p0:x12.0#1:o3". */
  id: string;
  pageIndex: number;
  text: string;
  glyphs: Glyph[];
  bbox: Rect;
  baselineOrigin: Point;
  /** Baseline angle in degrees, page user space. */
  angle: number;
  font: RunFont;
  /** Effective font size in page user space units. */
  fontSize: number;
  fill: RGB | null;
  textMatrix: Matrix;
  ctm: Matrix;
  renderMode: number;
  editable: Editability;
}

export interface GlyphSpan {
  runId: string;
  /** Inclusive glyph index. */
  start: number;
  /** Exclusive glyph index. */
  end: number;
}

export interface TextUnit {
  id: string;
  kind: 'word' | 'line' | 'block';
  pageIndex: number;
  text: string;
  bbox: Rect;
  spans: GlyphSpan[];
  editable: Editability;
}

export interface PageTextModel {
  pageIndex: number;
  runs: TextRun[];
  words: TextUnit[];
  lines: TextUnit[];
  blocks: TextUnit[];
  imageOnly: boolean;
  /** Page-level problem (e.g. an unreadable content stream). */
  editable: Editability;
}

export interface PageInfo {
  width: number;
  height: number;
  mediaBox: Rect;
  cropBox: Rect;
  rotate: 0 | 90 | 180 | 270;
}

export interface DocumentInfo {
  pageCount: number;
  pages: PageInfo[];
  encrypted: boolean;
  signed: boolean;
  editable: Editability;
  warnings: string[];
}

export interface TextStyle {
  family: 'original' | 'sans' | 'serif' | 'mono';
  bold: boolean;
  italic: boolean;
  size: number;
  color: RGB;
}

export type EditOperation =
  | {
      kind: 'replace';
      id: string;
      pageIndex: number;
      target: GlyphSpan[];
      text: string;
      style?: Partial<TextStyle>;
      origin?: Point;
      box?: { width: number; wrap: boolean };
    }
  | { kind: 'delete'; id: string; pageIndex: number; target: GlyphSpan[] }
  | {
      kind: 'add';
      id: string;
      pageIndex: number;
      text: string;
      style: TextStyle;
      origin: Point;
      box?: { width: number; wrap: boolean };
    };

/** The original text a replacement is measured for (its Tc, Tw and Tz apply). */
export interface MeasureTarget {
  pageIndex: number;
  spans: GlyphSpan[];
}

export interface FontPlan {
  source: 'original' | 'fallback';
  fontLabel: string;
  /** Opaque engine key of the chosen font; pass the plan back to `measure`. */
  fontKey: string;
  notice?: string;
  /** Characters no available font can draw (the edit is rejected). */
  missing?: string[];
}

/**
 * Issue codes. Errors: every UnsupportedCode, DUPLICATE_OP_ID, PAGE_OUT_OF_RANGE,
 * TARGET_NOT_FOUND, OVERLAPPING_TARGETS, INVALID_TEXT, EMPTY_TEXT, INVALID_STYLE,
 * INVALID_POSITION, UNSUPPORTED_TRANSFORM, UNSUPPORTED_STRUCTURE, NO_GLYPH,
 * FONT_UNAVAILABLE, WRITE_FAILED, VERIFICATION_FAILED. Warnings: SIGNED, FONT_FALLBACK,
 * OVERLAP, OVERFLOW, OUTSIDE_PAGE. Document-level issues use the opId "document".
 */
export interface OpIssue {
  opId: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ApplyResult {
  /** The edited PDF, or null when any error issue was reported. */
  bytes: Uint8Array | null;
  issues: OpIssue[];
}

/** Read-only part of an opened document (implemented in chunk A1). */
export interface EngineDocumentReader {
  readonly info: DocumentInfo;
  extractPage(pageIndex: number): Promise<PageTextModel>;
  dispose(): void;
}

/** Full document API (reading and editing). */
export interface EngineDocument extends EngineDocumentReader {
  planFont(
    pageIndex: number,
    spans: GlyphSpan[] | null,
    text: string,
    style: TextStyle,
  ): Promise<FontPlan>;
  /**
   * Measures `text` with `plan`. Pass `target` for a replacement so the original run's
   * character spacing, word spacing and horizontal scaling are applied like on export.
   */
  measure(
    text: string,
    style: TextStyle,
    plan: FontPlan,
    target?: MeasureTarget | null,
  ): Promise<{ width: number; ascent: number; descent: number }>;
  validate(ops: EditOperation[]): Promise<OpIssue[]>;
  /**
   * Applies the operations to a fresh load of the original bytes, garbage-collects
   * unreachable objects, re-parses and verifies the result. With an empty op list the
   * original bytes are returned unchanged; with any error issue `bytes` is null.
   */
  apply(ops: EditOperation[]): Promise<ApplyResult>;
}

export interface PdfEditEngine {
  open(bytes: Uint8Array): Promise<EngineDocument>;
}

export type EngineErrorCode = 'NOT_A_PDF' | 'PARSE_ERROR' | 'PAGE_OUT_OF_RANGE';

export class EngineError extends Error {
  readonly code: EngineErrorCode;

  constructor(code: EngineErrorCode, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}
