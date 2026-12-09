/**
 * pdf-lib based engine: opening, inspection, text extraction and genuine editing.
 * The original bytes are never modified; every apply() starts from a fresh load.
 */
import { PDFDocument, PDFName, PDFRawStream, type PDFPage } from 'pdf-lib';
import type { Rect } from '@/lib/geometry/matrix';
import { FallbackFonts, createFetchFontLoader, type FontLoader } from '@/lib/pdf/fonts/fallback';
import { WriteError, planEdits, writeEdits } from './apply';
import { findMissingContent, isSigned, looksLikePdf } from './detect';
import {
  analyzePage,
  pageContentBytes,
  pageContentStreams,
  type FontCache,
  type PageAnalysis,
} from './extract';
import { FontResolver, replacementSpacing } from './font-plan';
import { StreamDecodeError, resolve } from './pdf-objects';
import { verifyDocumentShape, verifyPage, type PageExpectation } from './validate';
import {
  EngineError,
  type ApplyResult,
  type DocumentInfo,
  type Editability,
  type EditOperation,
  type EngineDocument,
  type FontPlan,
  type GlyphSpan,
  type MeasureTarget,
  type OpIssue,
  type PageInfo,
  type PageTextModel,
  type PdfEditEngine,
  type TextStyle,
} from './types';

export interface EngineOptions {
  /** Loads Liberation fallback fonts; defaults to a same-origin fetch of /fonts/. */
  fontLoader?: FontLoader;
}

function normalizeRotation(angle: number): PageInfo['rotate'] {
  const r = (((Math.round(angle / 90) * 90) % 360) + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

function pageInfo(page: PDFPage): PageInfo {
  const mediaBox: Rect = page.getMediaBox();
  const cropBox: Rect = page.getCropBox();
  const rotate = normalizeRotation(page.getRotation().angle);
  const swap = rotate === 90 || rotate === 270;
  return {
    width: swap ? cropBox.height : cropBox.width,
    height: swap ? cropBox.width : cropBox.height,
    mediaBox,
    cropBox,
    rotate,
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** The stream's /Filter and /DecodeParms, resolved and serialized. */
function encodingOf(doc: PDFDocument | null, stream: PDFRawStream): string {
  if (!doc) return '';
  const parts = ['Filter', 'DecodeParms'].map((key) => {
    const value = resolve(doc.context, stream.dict.get(PDFName.of(key)));
    return value === undefined ? '' : value.toString();
  });
  return parts.join('|');
}

const SIGNED_WARNING =
  'This document is digitally signed. Saving changes will invalidate the signature.';

export class PdfLibDocument implements EngineDocument {
  readonly info: DocumentInfo;
  private doc: PDFDocument | null;
  private readonly original: Uint8Array;
  private readonly pages: PDFPage[];
  private readonly fontCache: FontCache = new Map();
  private readonly analyses = new Map<number, PageAnalysis>();
  private readonly fonts: FontResolver;

  constructor(
    doc: PDFDocument,
    pages: PDFPage[],
    info: DocumentInfo,
    original: Uint8Array,
    fallback: FallbackFonts,
  ) {
    this.doc = doc;
    this.pages = pages;
    this.info = info;
    this.original = original;
    this.fonts = new FontResolver(
      doc.context,
      pages.length,
      (i) => this.requireAnalysis(i),
      fallback,
    );
  }

  private analysis(pageIndex: number): PageAnalysis | undefined {
    const doc = this.doc;
    const page = this.pages[pageIndex];
    if (!doc || !page) return undefined;
    let analysis = this.analyses.get(pageIndex);
    if (!analysis) {
      analysis = analyzePage(doc.context, page, pageIndex, this.fontCache);
      this.analyses.set(pageIndex, analysis);
    }
    return analysis;
  }

  private requireAnalysis(pageIndex: number): PageAnalysis {
    const analysis = this.analysis(pageIndex);
    if (!analysis) {
      throw new EngineError('PAGE_OUT_OF_RANGE', `Page ${pageIndex + 1} does not exist.`);
    }
    return analysis;
  }

  async extractPage(pageIndex: number): Promise<PageTextModel> {
    if (!this.doc || !this.pages[pageIndex]) {
      throw new EngineError('PAGE_OUT_OF_RANGE', `Page ${pageIndex + 1} does not exist.`);
    }
    const editable = this.info.editable;
    if (editable !== true && editable.code === 'ENCRYPTED') {
      return {
        pageIndex,
        runs: [],
        words: [],
        lines: [],
        blocks: [],
        imageOnly: false,
        editable,
      };
    }
    return this.requireAnalysis(pageIndex).model;
  }

  async planFont(
    pageIndex: number,
    spans: GlyphSpan[] | null,
    text: string,
    style: TextStyle,
  ): Promise<FontPlan> {
    const analysis = this.requireAnalysis(pageIndex);
    const firstSpan = spans?.[0];
    const run = firstSpan ? analysis.model.runs.find((r) => r.id === firstSpan.runId) : undefined;
    if (firstSpan && !run) {
      throw new EngineError('PAGE_OUT_OF_RANGE', `Text run "${firstSpan.runId}" does not exist.`);
    }
    return (await this.fonts.resolve(pageIndex, run ?? null, text, style)).plan;
  }

  async measure(
    text: string,
    style: TextStyle,
    plan: FontPlan,
    target: MeasureTarget | null = null,
  ): Promise<{ width: number; ascent: number; descent: number }> {
    const choice = this.fonts.choiceFromKey(plan.fontKey);
    if (!choice) throw new Error(`Unknown font plan "${plan.fontKey}".`);
    const firstSpan = target?.spans[0];
    const event = firstSpan
      ? this.requireAnalysis(target.pageIndex).events.get(firstSpan.runId)
      : undefined;
    // Same spacing as planEdits uses for a replacement of this run.
    const spacing =
      event && event.fontSize !== 0 && event.hScale !== 0
        ? replacementSpacing(event, style.size)
        : undefined;
    const measure = await this.fonts.measurer(choice, style.size, spacing);
    const { ascent, descent } = await this.fonts.verticalMetrics(choice, style.size);
    const width = Math.max(0, ...text.split(/\r\n?|\n/).map((line) => measure(line)));
    return { width, ascent, descent };
  }

  async validate(ops: EditOperation[]): Promise<OpIssue[]> {
    if (!this.doc) throw new Error('The document has been disposed.');
    const result = await planEdits(ops, this.planContext());
    return result.issues;
  }

  private planContext() {
    return {
      info: this.info,
      analysis: (i: number) => this.analysis(i),
      fonts: this.fonts,
    };
  }

  async apply(ops: EditOperation[]): Promise<ApplyResult> {
    if (!this.doc) throw new Error('The document has been disposed.');
    if (ops.length === 0) return { bytes: this.original.slice(), issues: [] };
    const { issues, pages } = await planEdits(ops, this.planContext());
    if (issues.some((i) => i.severity === 'error')) return { bytes: null, issues };

    let bytes: Uint8Array;
    try {
      bytes = await writeEdits(this.original, pages, this.fonts.fallback);
    } catch (error) {
      const reason = error instanceof WriteError ? error.message : 'the PDF could not be written';
      issues.push({
        opId: 'document',
        severity: 'error',
        code: 'WRITE_FAILED',
        message: `Saving failed: ${reason}`,
      });
      return { bytes: null, issues };
    }

    const problems = await this.verify(bytes, pages);
    if (problems.length > 0) {
      issues.push({
        opId: 'document',
        severity: 'error',
        code: 'VERIFICATION_FAILED',
        message: `The edited PDF failed verification: ${problems.join('; ')}.`,
      });
      return { bytes: null, issues };
    }
    return { bytes, issues };
  }

  /** Re-parses the output and checks shape, removed text and inserted text. */
  private async verify(
    bytes: Uint8Array,
    plans: { pageIndex: number; expectation: PageExpectation }[],
  ): Promise<string[]> {
    let output: PdfLibDocument;
    try {
      output = await openPdfLibDocument(bytes, { fontLoader: () => Promise.reject(new Error()) });
    } catch {
      return ['the output cannot be parsed'];
    }
    try {
      const problems = verifyDocumentShape(this.info, output.info);
      if (problems.length > 0) return problems;
      const expectations = new Map(plans.map((p) => [p.pageIndex, p.expectation]));
      for (let i = 0; i < this.info.pageCount; i++) {
        const expectation = expectations.get(i);
        // A page without edits whose decoded content is byte-identical in the output needs
        // no text comparison (its resources are never modified); anything else is
        // re-extracted and compared glyph by glyph.
        if (!expectation && this.sameContent(output, i)) continue;
        const before = this.requireAnalysis(i).model;
        const after = await output.extractPage(i);
        problems.push(
          ...verifyPage(before, after, expectation ?? { removed: new Set<string>(), inserted: [] }),
        );
      }
      return problems;
    } finally {
      output.dispose();
    }
  }

  /**
   * True when page `pageIndex` has the same decoded content bytes in both documents.
   * When a content stream cannot be decoded (damaged Flate data, unsupported filter),
   * the encoded stream bytes and their filters are compared instead, so an unreadable
   * page that was carried over untouched does not block edits on other pages.
   */
  private sameContent(other: PdfLibDocument, pageIndex: number): boolean {
    const page = this.pages[pageIndex];
    const otherPage = other.pages[pageIndex];
    if (!this.doc || !other.doc || !page || !otherPage) return false;
    try {
      return sameBytes(
        pageContentBytes(this.doc.context, page),
        pageContentBytes(other.doc.context, otherPage),
      );
    } catch (error) {
      if (!(error instanceof StreamDecodeError)) return false;
    }
    try {
      const a = pageContentStreams(this.doc.context, page);
      const b = pageContentStreams(other.doc.context, otherPage);
      return (
        a.length === b.length &&
        a.every((stream, k) => {
          const twin = b[k];
          return (
            stream instanceof PDFRawStream &&
            twin instanceof PDFRawStream &&
            encodingOf(this.doc, stream) === encodingOf(other.doc, twin) &&
            sameBytes(stream.getContents(), twin.getContents())
          );
        })
      );
    } catch {
      return false;
    }
  }

  dispose(): void {
    this.doc = null;
    this.fontCache.clear();
    this.analyses.clear();
  }
}

/** Opens a document. Throws EngineError for non-PDF input or unparseable files. */
export async function openPdfLibDocument(
  bytes: Uint8Array,
  options: EngineOptions = {},
): Promise<PdfLibDocument> {
  if (!looksLikePdf(bytes)) {
    throw new EngineError('NOT_A_PDF', 'The file is not a PDF document.');
  }
  let doc: PDFDocument;
  let pages: PDFPage[];
  try {
    doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    pages = doc.getPages();
  } catch {
    throw new EngineError('PARSE_ERROR', 'The PDF file is damaged and cannot be read.');
  }
  if (pages.length === 0) {
    throw new EngineError('PARSE_ERROR', 'The PDF file contains no readable pages.');
  }

  let infos: PageInfo[];
  try {
    infos = pages.map(pageInfo);
  } catch {
    throw new EngineError('PARSE_ERROR', 'The PDF page structure is damaged.');
  }

  const encrypted = doc.isEncrypted;
  const warnings: string[] = [];
  let editable: Editability = true;
  if (encrypted) {
    editable = {
      code: 'ENCRYPTED',
      message: 'Encrypted PDFs can be viewed with their password but cannot be edited.',
    };
  } else {
    const damaged = pages
      .map((page, index) => ({ index, problem: findMissingContent(doc.context, page.node) }))
      .find((p) => p.problem !== null);
    if (damaged) {
      editable = {
        code: 'PARSE_ERROR',
        message: `The PDF file is damaged: on page ${damaged.index + 1}, ${damaged.problem}.`,
      };
    }
  }
  const signed = !encrypted && isSigned(doc);
  if (signed) warnings.push(SIGNED_WARNING);

  return new PdfLibDocument(
    doc,
    pages,
    { pageCount: pages.length, pages: infos, encrypted, signed, editable, warnings },
    bytes.slice(),
    new FallbackFonts(options.fontLoader ?? createFetchFontLoader()),
  );
}

/** The pdf-lib implementation of the engine interface. */
export function createPdfLibEngine(options: EngineOptions = {}): PdfEditEngine {
  return { open: (bytes) => openPdfLibDocument(bytes, options) };
}
