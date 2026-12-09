/**
 * Chooses the font for replacement or added text: the original font when it can be
 * proven to draw every character, otherwise a Liberation fallback (with a notice).
 */
import type { PDFContext, PDFDict } from 'pdf-lib';
import type { TextShowEvent } from '@/lib/pdf/content/interpreter';
import {
  describeFontName,
  faceFile,
  faceLabel,
  type FallbackFace,
  type FallbackFamily,
  type FallbackFonts,
} from '@/lib/pdf/fonts/fallback';
import { buildFontModel, stripSubsetTag, type FontModel } from '@/lib/pdf/fonts/font-model';
import { buildReuseEncoder, codeHex, type ReuseEncoder } from '@/lib/pdf/fonts/font-reuse';
import { pageFontDict, type PageAnalysis } from './extract';
import type { FontPlan, TextRun, TextStyle } from './types';

export type FontChoice =
  | { kind: 'original'; resourceName: string; encoder: ReuseEncoder; model: FontModel }
  | { kind: 'fallback'; face: FallbackFace };

export interface FontResolution {
  plan: FontPlan;
  /** Null when no available font can draw the text (plan.missing lists why). */
  choice: FontChoice | null;
}

/** Text-state spacing applied when measuring a line (user space units at the new size). */
export interface Spacing {
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
}

export const NO_SPACING: Spacing = { charSpacing: 0, wordSpacing: 0, hScale: 1 };

/**
 * Spacing for text that replaces the run shown by `event`, written at `size`: the run's
 * Tc and Tw scaled to the new size, and its Tz. planEdits writes replacements with it,
 * and measure() uses it so the editor's box matches the export.
 */
export function replacementSpacing(event: TextShowEvent, size: number): Spacing {
  const ratio = size / Math.abs(event.fontSize);
  return {
    charSpacing: event.charSpacing * ratio,
    wordSpacing: event.wordSpacing * ratio,
    hScale: event.hScale,
  };
}

function withoutBreaks(text: string): string {
  return text.replace(/[\r\n]/g, '');
}

function quoteChars(chars: string[]): string {
  return chars.map((c) => (c === ' ' ? 'space' : `"${c}"`)).join(', ');
}

const FAMILIES: ReadonlySet<string> = new Set(['sans', 'serif', 'mono']);

export class FontResolver {
  private readonly context: PDFContext;
  private readonly pageCount: number;
  private readonly analysis: (pageIndex: number) => PageAnalysis;
  readonly fallback: FallbackFonts;
  private usedCodes: Map<PDFDict, Set<string>> | null = null;
  private readonly encoders = new Map<PDFDict, { encoder: ReuseEncoder; model: FontModel }>();

  constructor(
    context: PDFContext,
    pageCount: number,
    analysis: (pageIndex: number) => PageAnalysis,
    fallback: FallbackFonts,
  ) {
    this.context = context;
    this.pageCount = pageCount;
    this.analysis = analysis;
    this.fallback = fallback;
  }

  /** Codes shown with each font dictionary anywhere in page content. */
  private codesInUse(): Map<PDFDict, Set<string>> {
    if (this.usedCodes) return this.usedCodes;
    const used = new Map<PDFDict, Set<string>>();
    for (let i = 0; i < this.pageCount; i++) {
      const page = this.analysis(i);
      for (const event of page.events.values()) {
        if (event.inForm) continue;
        const dict = pageFontDict(this.context, page.resources, event.font.resourceName);
        if (!dict) continue;
        let codes = used.get(dict);
        if (!codes) {
          codes = new Set();
          used.set(dict, codes);
        }
        for (const glyph of event.glyphs) codes.add(codeHex(glyph.decoded.bytes));
      }
    }
    this.usedCodes = used;
    return used;
  }

  originalFont(
    pageIndex: number,
    resourceName: string,
  ): { encoder: ReuseEncoder; model: FontModel } | null {
    const page = this.analysis(pageIndex);
    const dict = pageFontDict(this.context, page.resources, resourceName);
    if (!dict) return null;
    let entry = this.encoders.get(dict);
    if (!entry) {
      const model = buildFontModel(this.context, dict, resourceName);
      const encoder = buildReuseEncoder(
        this.context,
        dict,
        model,
        this.codesInUse().get(dict) ?? new Set(),
      );
      entry = { encoder, model };
      this.encoders.set(dict, entry);
    }
    return entry;
  }

  /**
   * Resolves the font for `text`. `run` is the original text (null for added text).
   * Style fields left undefined keep the original font's family, weight and slant.
   */
  async resolve(
    pageIndex: number,
    run: TextRun | null,
    text: string,
    style: Partial<TextStyle>,
  ): Promise<FontResolution> {
    const chars = withoutBreaks(text);
    const original = run ? describeFontName(run.font.baseFont) : null;
    const family = style.family ?? 'original';
    const wantBold = style.bold ?? original?.bold ?? false;
    const wantItalic = style.italic ?? original?.italic ?? false;
    let notice: string | undefined;

    if (run && original && family === 'original') {
      const label = stripSubsetTag(run.font.baseFont);
      if (wantBold === original.bold && wantItalic === original.italic) {
        const entry = this.originalFont(pageIndex, run.font.resourceName);
        const result = entry?.encoder.encode(chars);
        if (entry && result?.ok) {
          return {
            plan: {
              source: 'original',
              fontLabel: label,
              fontKey: `o:${pageIndex}:${encodeURIComponent(run.font.resourceName)}`,
            },
            choice: {
              kind: 'original',
              resourceName: run.font.resourceName,
              encoder: entry.encoder,
              model: entry.model,
            },
          };
        }
        const missing = result && !result.ok ? result.missing : [];
        notice =
          missing.length > 0 && entry?.encoder.reusable
            ? `The original font "${label}" has no glyphs for ${quoteChars(missing)}`
            : `The original font "${label}" cannot be reused (${entry?.encoder.reason ?? 'not found'})`;
      } else {
        notice = `The original font "${label}" has no ${[wantBold ? 'bold' : 'regular', wantItalic ? 'italic' : ''].filter(Boolean).join(' ')} variant in this document`;
      }
    }

    const preferredFamily: FallbackFamily = FAMILIES.has(family)
      ? (family as FallbackFamily)
      : (original?.family ?? 'sans');
    const preferred: FallbackFace = { family: preferredFamily, bold: wantBold, italic: wantItalic };
    const chosen = await this.fallback.choose(preferred, chars);
    if (!chosen.face) {
      return {
        plan: {
          source: 'fallback',
          fontLabel: faceLabel(preferred),
          fontKey: `f:${faceFile(preferred)}`,
          missing: chosen.missing,
          notice: `No available font has glyphs for ${quoteChars(chosen.missing)}.`,
        },
        choice: null,
      };
    }
    const face = chosen.face;
    if (face.family !== preferred.family) {
      notice = `${notice ? `${notice}; ` : ''}${faceLabel(preferred)} has no glyphs for some characters`;
    }
    return {
      plan: {
        source: 'fallback',
        fontLabel: faceLabel(face),
        fontKey: `f:${faceFile(face)}`,
        ...(notice ? { notice: `${notice}, so ${faceLabel(face)} is used instead.` } : {}),
      },
      choice: { kind: 'fallback', face },
    };
  }

  /** Recovers the font choice from a plan's fontKey. */
  choiceFromKey(fontKey: string): FontChoice | null {
    const original = /^o:(\d+):(.*)$/.exec(fontKey);
    if (original?.[1] !== undefined && original[2] !== undefined) {
      const pageIndex = Number(original[1]);
      const resourceName = decodeURIComponent(original[2]);
      if (pageIndex >= this.pageCount) return null;
      const entry = this.originalFont(pageIndex, resourceName);
      return entry ? { kind: 'original', resourceName, ...entry } : null;
    }
    const fallback = /^f:Liberation(Sans|Serif|Mono)-(Regular|Bold|Italic|BoldItalic)\.ttf$/.exec(
      fontKey,
    );
    if (fallback?.[1] && fallback[2]) {
      return {
        kind: 'fallback',
        face: {
          family: fallback[1].toLowerCase() as FallbackFamily,
          bold: fallback[2].startsWith('Bold'),
          italic: fallback[2].endsWith('Italic'),
        },
      };
    }
    return null;
  }

  /** Returns a synchronous line measurer (user space width at `size`). */
  async measurer(
    choice: FontChoice,
    size: number,
    spacing: Spacing = NO_SPACING,
  ): Promise<(text: string) => number> {
    if (choice.kind === 'original') {
      return (text) => {
        const result = choice.encoder.encode(text);
        if (!result.ok) return NaN;
        let width = 0;
        for (const g of result.glyphs) {
          width +=
            (g.width * size + spacing.charSpacing + (g.wordSpace ? spacing.wordSpacing : 0)) *
            spacing.hScale;
        }
        return width;
      };
    }
    const font = await this.fallback.font(choice.face);
    const unitsPerEm = font.unitsPerEm;
    return (text) => {
      if (text.length === 0) return 0;
      let width = 0;
      const glyphs = font.layout(text).glyphs;
      for (const glyph of glyphs) {
        width += ((glyph.advanceWidth / unitsPerEm) * size + spacing.charSpacing) * spacing.hScale;
      }
      return width;
    };
  }

  /** Ascent and descent (user space at `size`). */
  async verticalMetrics(
    choice: FontChoice,
    size: number,
  ): Promise<{ ascent: number; descent: number }> {
    if (choice.kind === 'original') {
      return { ascent: choice.model.ascent * size, descent: choice.model.descent * size };
    }
    const font = await this.fallback.font(choice.face);
    return {
      ascent: (font.ascent / font.unitsPerEm) * size,
      descent: (font.descent / font.unitsPerEm) * size,
    };
  }
}
