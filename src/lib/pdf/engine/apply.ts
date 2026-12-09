/**
 * Genuine text editing: original glyphs are removed from the content stream operators
 * (with TJ adjustments that keep every other glyph in place) and replacement or added
 * text is inserted as real text operators. Nothing is masked, overlaid or rasterised.
 *
 * planEdits() turns operations into per-page plans (using the read-only document);
 * writeEdits() applies the plans to a fresh load of the original bytes, then removes
 * unreachable objects so no old content stream survives in the output.
 */
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, type PDFContext, type PDFDict, type PDFFont } from 'pdf-lib';
import {
  IDENTITY,
  applyToPoint,
  invert,
  multiply,
  quadBounds,
  type Matrix,
  type Point,
  type Rect,
} from '@/lib/geometry/matrix';
import type { TextShowEvent } from '@/lib/pdf/content/interpreter';
import { glyphKey, removeGlyphs, type GlyphKey } from '@/lib/pdf/content/rewrite';
import { formatNumber, latin1Bytes, serializeOperation } from '@/lib/pdf/content/serialize';
import { parseContent } from '@/lib/pdf/content/tokenizer';
import { faceFile, type FallbackFace, type FallbackFonts } from '@/lib/pdf/fonts/fallback';
import { gcAndSave } from './gc';
import { pageContentBytes, pageResources, type PageAnalysis } from './extract';
import {
  NO_SPACING,
  replacementSpacing,
  type FontChoice,
  type FontResolution,
  type FontResolver,
  type Spacing,
} from './font-plan';
import { LINE_HEIGHT, layoutLines } from './layout';
import { getDict } from './pdf-objects';
import type { DocumentInfo, EditOperation, OpIssue, TextStyle } from './types';
import {
  glyphId,
  resolveTargets,
  validateStructure,
  type PageExpectation,
  type TargetGlyph,
} from './validate';

export interface InsertionLine {
  /** Baseline origin in page user space. */
  origin: Point;
  text: string;
}

export interface Insertion {
  opId: string;
  /** Text-showing op whose text object the insertion follows; null = end of page. */
  anchorOpIndex: number | null;
  /** CTM in effect at the insertion point. */
  ctm: Matrix;
  /** Baseline direction in page user space, degrees counter-clockwise. */
  angle: number;
  size: number;
  colorOps: string;
  renderMode: number;
  spacing: Spacing;
  font: FontChoice;
  lines: InsertionLine[];
}

export interface PageEditPlan {
  pageIndex: number;
  /** Operator index -> glyphs to remove from that operator. */
  removals: Map<number, { event: TextShowEvent; keys: Set<GlyphKey> }>;
  insertions: Insertion[];
  expectation: PageExpectation;
  /** Fingerprint of the content the plan was computed on. */
  contentLength: number;
  operationCount: number;
}

export interface PlanContext {
  info: DocumentInfo;
  analysis(pageIndex: number): PageAnalysis | undefined;
  fonts: FontResolver;
}

export interface PlanResult {
  issues: OpIssue[];
  pages: PageEditPlan[];
}

const DEG = Math.PI / 180;

function rgbOps(color: TextStyle['color']): string {
  return `${formatNumber(color.r)} ${formatNumber(color.g)} ${formatNumber(color.b)} rg`;
}

function lineRect(
  origin: Point,
  angle: number,
  width: number,
  ascent: number,
  descent: number,
): Rect {
  const c = Math.cos(angle * DEG);
  const s = Math.sin(angle * DEG);
  const m: Matrix = [c, s, -s, c, origin.x, origin.y];
  return quadBounds([
    [
      applyToPoint(m, { x: 0, y: descent }),
      applyToPoint(m, { x: width, y: descent }),
      applyToPoint(m, { x: width, y: ascent }),
      applyToPoint(m, { x: 0, y: ascent }),
    ],
  ]);
}

function shrink(rect: Rect, by: number): Rect {
  const dx = Math.min(by, rect.width / 2);
  const dy = Math.min(by, rect.height / 2);
  return {
    x: rect.x + dx,
    y: rect.y + dy,
    width: rect.width - 2 * dx,
    height: rect.height - 2 * dy,
  };
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function isInvertible(m: Matrix): boolean {
  return Math.abs(m[0] * m[3] - m[1] * m[2]) > 1e-12;
}

/**
 * The replacement is inserted after the ET of the target's text object, in the same
 * graphics state. That is only safe when no glyph of the text object adds to the
 * clipping path (Tr 4-7) and the CTM cannot change before the ET.
 */
function anchorProblem(analysis: PageAnalysis, opIndex: number): string | null {
  const ops = analysis.operations;
  let bt = opIndex;
  while (bt >= 0 && ops[bt]?.operator !== 'BT') bt--;
  let et = opIndex;
  while (et < ops.length && ops[et]?.operator !== 'ET') et++;
  if (bt < 0 || et >= ops.length) return 'The text object around this text is not closed.';
  for (let k = opIndex + 1; k < et; k++) {
    const operator = ops[k]?.operator;
    if (operator === 'cm' || operator === 'q' || operator === 'Q') {
      return 'The text object changes the transformation inside BT/ET, which is not supported.';
    }
  }
  for (const event of analysis.events.values()) {
    if (event.inForm || event.opIndex <= bt || event.opIndex >= et) continue;
    if (event.renderMode >= 4) {
      return 'The text object is used as a clipping path, which is not supported.';
    }
  }
  return null;
}

async function resolveSafely(
  resolve: () => Promise<FontResolution>,
): Promise<FontResolution | null> {
  try {
    return await resolve();
  } catch {
    return null;
  }
}

interface PendingOverlap {
  opId: string;
  pageIndex: number;
  rects: Rect[];
}

/** Validates the operations and builds the per-page edit plans. */
export async function planEdits(ops: EditOperation[], ctx: PlanContext): Promise<PlanResult> {
  const issues = validateStructure(ops, {
    info: ctx.info,
    page: (i) => ctx.analysis(i)?.model,
  });
  const failed = new Set(issues.filter((i) => i.severity === 'error').map((i) => i.opId));
  const pages = new Map<number, PageEditPlan>();
  const overlaps: PendingOverlap[] = [];

  const planFor = (pageIndex: number, analysis: PageAnalysis): PageEditPlan => {
    let plan = pages.get(pageIndex);
    if (!plan) {
      plan = {
        pageIndex,
        removals: new Map(),
        insertions: [],
        expectation: { removed: new Set(), inserted: [], anchors: [] },
        contentLength: analysis.content.length,
        operationCount: analysis.operations.length,
      };
      pages.set(pageIndex, plan);
    }
    return plan;
  };

  for (const op of ops) {
    if (failed.has(op.id)) continue;
    const analysis = ctx.analysis(op.pageIndex);
    if (!analysis) continue;
    const error = (code: string, message: string) => {
      issues.push({ opId: op.id, severity: 'error', code, message });
      failed.add(op.id);
    };
    const warn = (code: string, message: string) =>
      issues.push({ opId: op.id, severity: 'warning', code, message });

    let targets: TargetGlyph[] = [];
    if (op.kind !== 'add') {
      const resolved = resolveTargets(analysis.model, op.target);
      if ('error' in resolved) continue; // already reported
      targets = resolved.glyphs;
      const bad = targets.find((t) => {
        const event = analysis.events.get(t.run.id);
        return !event || event.fontSize === 0 || event.hScale === 0;
      });
      if (bad) {
        error('ZERO_FONT_SIZE', 'Text with a zero font size or horizontal scale cannot be edited.');
        continue;
      }
    }

    let insertion: Insertion | null = null;
    if (op.kind === 'replace' && op.text.replace(/[\r\n]/g, '') !== '') {
      const first = targets[0];
      const event = first ? analysis.events.get(first.run.id) : undefined;
      if (!first || !event) continue;
      const problem = anchorProblem(analysis, first.glyph.ref.opIndex);
      if (problem) {
        error('UNSUPPORTED_STRUCTURE', problem);
        continue;
      }
      if (!isInvertible(event.ctm)) {
        error('UNSUPPORTED_TRANSFORM', 'The text is drawn with a degenerate transformation.');
        continue;
      }
      const style = op.style ?? {};
      const resolution = await resolveSafely(() =>
        ctx.fonts.resolve(op.pageIndex, first.run, op.text, style),
      );
      if (!resolution) {
        error('FONT_UNAVAILABLE', 'The fallback fonts could not be loaded.');
        continue;
      }
      if (!resolution.choice) {
        error('NO_GLYPH', resolution.plan.notice ?? 'No available font can draw this text.');
        continue;
      }
      if (resolution.plan.notice) warn('FONT_FALLBACK', resolution.plan.notice);
      const size = style.size ?? first.run.fontSize;
      insertion = {
        opId: op.id,
        anchorOpIndex: first.glyph.ref.opIndex,
        ctm: event.ctm,
        angle: first.run.angle,
        size,
        colorOps: style.color ? rgbOps(style.color) : event.fillColorOps,
        renderMode: [0, 1, 2].includes(event.renderMode) ? event.renderMode : 0,
        spacing: replacementSpacing(event, size),
        font: resolution.choice,
        lines: [],
      };
      await layoutInsertion(
        insertion,
        op.text,
        op.origin ?? first.glyph.origin,
        op.box,
        ctx,
        warn,
        overlaps,
        op.pageIndex,
      );
    } else if (op.kind === 'add') {
      const resolution = await resolveSafely(() =>
        ctx.fonts.resolve(op.pageIndex, null, op.text, op.style),
      );
      if (!resolution) {
        error('FONT_UNAVAILABLE', 'The fallback fonts could not be loaded.');
        continue;
      }
      if (!resolution.choice) {
        error('NO_GLYPH', resolution.plan.notice ?? 'No available font can draw this text.');
        continue;
      }
      if (resolution.plan.notice) warn('FONT_FALLBACK', resolution.plan.notice);
      insertion = {
        opId: op.id,
        anchorOpIndex: null,
        ctm: IDENTITY,
        angle: ctx.info.pages[op.pageIndex]?.rotate ?? 0,
        size: op.style.size,
        colorOps: rgbOps(op.style.color),
        renderMode: 0,
        spacing: NO_SPACING,
        font: resolution.choice,
        lines: [],
      };
      await layoutInsertion(
        insertion,
        op.text,
        op.origin,
        op.box,
        ctx,
        warn,
        overlaps,
        op.pageIndex,
      );
    }

    const plan = planFor(op.pageIndex, analysis);
    for (const target of targets) {
      const event = analysis.events.get(target.run.id);
      if (!event) continue;
      const { opIndex, operandIndex, glyphIndex } = target.glyph.ref;
      let removal = plan.removals.get(opIndex);
      if (!removal) {
        removal = { event, keys: new Set() };
        plan.removals.set(opIndex, removal);
      }
      removal.keys.add(glyphKey(operandIndex, glyphIndex));
      plan.expectation.removed.add(glyphId(target.run.id, target.glyphIndex));
    }
    if (insertion) {
      plan.insertions.push(insertion);
      for (const line of insertion.lines) {
        if (line.text === '') continue;
        plan.expectation.inserted.push(line.text);
        plan.expectation.anchors?.push(line.origin);
      }
    }
  }

  // Overlap warnings, now that every removal is known.
  for (const pending of overlaps) {
    if (failed.has(pending.opId)) continue;
    const analysis = ctx.analysis(pending.pageIndex);
    const removed = pages.get(pending.pageIndex)?.expectation.removed ?? new Set<string>();
    const hit = analysis?.model.runs.some((run) =>
      run.glyphs.some(
        (glyph, i) =>
          glyph.unicode.trim() !== '' &&
          !removed.has(glyphId(run.id, i)) &&
          pending.rects.some((rect) => intersects(rect, quadBounds([glyph.quad]))),
      ),
    );
    if (hit) {
      issues.push({
        opId: pending.opId,
        severity: 'warning',
        code: 'OVERLAP',
        message: 'The new text overlaps other text; it is not reflowed.',
      });
    }
  }

  return {
    issues,
    pages: Array.from(pages.values())
      .filter(() => !issues.some((i) => i.severity === 'error'))
      .sort((a, b) => a.pageIndex - b.pageIndex),
  };
}

async function layoutInsertion(
  insertion: Insertion,
  text: string,
  origin: Point,
  box: { width: number; wrap: boolean } | undefined,
  ctx: PlanContext,
  warn: (code: string, message: string) => void,
  overlaps: PendingOverlap[],
  pageIndex: number,
): Promise<void> {
  const measure = await ctx.fonts.measurer(insertion.font, insertion.size, insertion.spacing);
  const { ascent, descent } = await ctx.fonts.verticalMetrics(insertion.font, insertion.size);
  const texts = layoutLines(text, box?.wrap ? box.width : null, measure);
  const angle = insertion.angle * DEG;
  const up = { x: -Math.sin(angle), y: Math.cos(angle) };
  const step = insertion.size * LINE_HEIGHT;
  const rects: Rect[] = [];
  let overflow = false;
  insertion.lines = texts.map((line, i) => {
    const lineOrigin = { x: origin.x - up.x * step * i, y: origin.y - up.y * step * i };
    const width = measure(line);
    if (box && width > box.width + 0.01) overflow = true;
    if (line.trim() !== '') {
      rects.push(shrink(lineRect(lineOrigin, insertion.angle, width, ascent, descent), 0.5));
    }
    return { origin: lineOrigin, text: line };
  });
  if (overflow) warn('OVERFLOW', 'The text is wider than its box.');
  overlaps.push({ opId: insertion.opId, pageIndex, rects });
}

// --- Writing ----------------------------------------------------------------------

/** Deterministic six-letter subset tag. */
export function subsetTag(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let tag = '';
  for (let i = 0; i < 6; i++) {
    tag += String.fromCharCode(65 + (hash % 26));
    hash = Math.floor(hash / 26) + i * 7919;
  }
  return tag;
}

function hex(bytes: Uint8Array): string {
  return `<${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}>`;
}

function lineMatrix(insertion: Insertion, origin: Point): string {
  const c = Math.cos(insertion.angle * DEG);
  const s = Math.sin(insertion.angle * DEG);
  const tm = multiply([c, s, -s, c, origin.x, origin.y], invert(insertion.ctm));
  return tm.map((v) => formatNumber(Math.abs(v) < 1e-9 ? 0 : v)).join(' ');
}

function insertionBlock(
  insertion: Insertion,
  fontName: string,
  encode: (line: string) => string,
): string {
  const { spacing } = insertion;
  const parts = [
    'q',
    insertion.colorOps,
    'BT',
    `/${fontName} ${formatNumber(insertion.size)} Tf`,
    `${formatNumber(spacing.charSpacing)} Tc ${formatNumber(spacing.wordSpacing)} Tw ${formatNumber(spacing.hScale * 100)} Tz 0 Ts ${insertion.renderMode} Tr`,
  ];
  for (const line of insertion.lines) {
    if (line.text === '') continue;
    parts.push(`${lineMatrix(insertion, line.origin)} Tm ${encode(line.text)} Tj`);
  }
  parts.push('ET', 'Q');
  return parts.join('\n');
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uniqueName(fonts: PDFDict | undefined, used: Set<string>): string {
  for (let i = 0; ; i++) {
    const name = `LibF${i}`;
    if (!used.has(name) && !fonts?.has(PDFName.of(name))) {
      used.add(name);
      return name;
    }
  }
}

export class WriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WriteError';
  }
}

async function embedFallbackFonts(
  doc: PDFDocument,
  plans: PageEditPlan[],
  fallback: FallbackFonts,
): Promise<Map<string, PDFFont>> {
  const texts = new Map<string, { face: FallbackFace; chars: Set<string> }>();
  for (const plan of plans) {
    for (const insertion of plan.insertions) {
      if (insertion.font.kind !== 'fallback') continue;
      const file = faceFile(insertion.font.face);
      const entry = texts.get(file) ?? { face: insertion.font.face, chars: new Set<string>() };
      for (const line of insertion.lines) for (const char of line.text) entry.chars.add(char);
      texts.set(file, entry);
    }
  }
  const fonts = new Map<string, PDFFont>();
  for (const [file, { face, chars }] of [...texts].sort(([a], [b]) => a.localeCompare(b))) {
    const bytes = await fallback.fileBytes(face);
    const tag = subsetTag(`${file}|${[...chars].sort().join('')}`);
    const name = file.replace(/\.ttf$/, '');
    fonts.set(file, await doc.embedFont(bytes, { subset: true, customName: `${tag}+${name}` }));
  }
  return fonts;
}

function writePage(
  context: PDFContext,
  doc: PDFDocument,
  plan: PageEditPlan,
  embedded: Map<string, PDFFont>,
): void {
  const page = doc.getPage(plan.pageIndex);
  const content = pageContentBytes(context, page);
  const operations = parseContent(content);
  if (content.length !== plan.contentLength || operations.length !== plan.operationCount) {
    throw new WriteError(`The content of page ${plan.pageIndex + 1} changed unexpectedly.`);
  }

  // Fonts for the inserted text; fallback fonts go into a page-private resource dict.
  const resources = pageResources(context, page);
  const fontsDict = resources ? getDict(context, resources, 'Font') : undefined;
  const names = new Map<string, string>();
  const usedNames = new Set<string>();
  for (const insertion of plan.insertions) {
    if (insertion.font.kind !== 'fallback') continue;
    const file = faceFile(insertion.font.face);
    if (!names.has(file)) names.set(file, uniqueName(fontsDict, usedNames));
  }
  if (names.size > 0) {
    const ownResources = resources ? resources.clone(context) : context.obj({});
    const ownFonts = fontsDict ? fontsDict.clone(context) : context.obj({});
    for (const [file, name] of names) {
      const font = embedded.get(file);
      if (!font) throw new WriteError(`Font ${file} was not embedded.`);
      ownFonts.set(PDFName.of(name), font.ref);
    }
    ownResources.set(PDFName.of('Font'), ownFonts);
    page.node.set(PDFName.of('Resources'), ownResources);
  }

  const blockFor = (insertion: Insertion): string => {
    const font = insertion.font;
    if (font.kind === 'original') {
      return insertionBlock(insertion, font.resourceName, (line) => {
        const result = font.encoder.encode(line);
        if (!result.ok) throw new WriteError('Replacement text cannot be encoded.');
        return hex(concat(result.glyphs.map((g) => g.bytes)));
      });
    }
    const file = faceFile(font.face);
    const pdfFont = embedded.get(file);
    const name = names.get(file);
    if (!pdfFont || !name) throw new WriteError(`Font ${file} was not embedded.`);
    return insertionBlock(insertion, name, (line) => pdfFont.encodeText(line).toString());
  };

  // Insertions anchored to a text object go right after its ET.
  const after = new Map<number, string[]>();
  const atEnd: string[] = [];
  for (const insertion of plan.insertions) {
    const block = blockFor(insertion);
    if (insertion.anchorOpIndex === null) {
      atEnd.push(block);
      continue;
    }
    let et = -1;
    for (let k = insertion.anchorOpIndex + 1; k < operations.length; k++) {
      if (operations[k]?.operator === 'ET') {
        et = k;
        break;
      }
    }
    if (et < 0) throw new WriteError('A text object on the page is not terminated by ET.');
    const list = after.get(et) ?? [];
    list.push(block);
    after.set(et, list);
  }

  const parts: Uint8Array[] = [];
  let previous = 0;
  let depth = 0;
  operations.forEach((op, index) => {
    if (op.operator === 'q') depth += 1;
    else if (op.operator === 'Q') depth = Math.max(0, depth - 1);
    const removal = plan.removals.get(index);
    if (removal) {
      const { event } = removal;
      const rewritten = removeGlyphs(op, removal.keys, (bytes) => event.font.decode(bytes), {
        fontSize: event.fontSize,
        charSpacing: event.charSpacing,
        wordSpacing: event.wordSpacing,
        hScale: event.hScale,
      });
      parts.push(content.subarray(previous, op.start));
      parts.push(latin1Bytes(rewritten.map(serializeOperation).join('\n')));
      previous = op.end;
    }
    const blocks = after.get(index);
    if (blocks) {
      parts.push(content.subarray(previous, op.end));
      parts.push(latin1Bytes(`\n${blocks.join('\n')}\n`));
      previous = op.end;
    }
  });
  parts.push(content.subarray(previous));
  if (atEnd.length > 0) {
    parts.unshift(latin1Bytes('q\n'));
    parts.push(latin1Bytes(`\n${'Q\n'.repeat(depth + 1)}${atEnd.join('\n')}\n`));
  }

  const stream = context.flateStream(concat(parts));
  page.node.set(PDFName.of('Contents'), context.register(stream));
}

/** Applies the plans to a fresh load of `original` and returns the saved bytes. */
export async function writeEdits(
  original: Uint8Array,
  plans: PageEditPlan[],
  fallback: FallbackFonts,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  const embedded = await embedFallbackFonts(doc, plans, fallback);
  for (const plan of plans) writePage(doc.context, doc, plan, embedded);
  return gcAndSave(doc);
}
