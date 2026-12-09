/**
 * Engine-side text extraction: interprets a page's content streams and turns each
 * text-showing operation into a TextRun whose glyphs point back at the operators.
 */
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFRef,
  PDFStream,
  type PDFContext,
  type PDFPage,
} from 'pdf-lib';
import { IDENTITY, multiply, quadBounds, verticalScale } from '@/lib/geometry/matrix';
import {
  interpretPage,
  type ColorSpaceKind,
  type ContentResources,
  type TextShowEvent,
  type XObjectInfo,
} from '@/lib/pdf/content/interpreter';
import { ContentParseError, parseContent, type CsOperation } from '@/lib/pdf/content/tokenizer';
import { buildFontModel, type FontModel } from '@/lib/pdf/fonts/font-model';
import {
  StreamDecodeError,
  get,
  getDict,
  getName,
  getNumber,
  nameText,
  numberArray,
  refKey,
  resolve,
  streamBytes,
  toMatrix,
} from './pdf-objects';
import { groupText } from './grouping';
import type { Editability, PageTextModel, TextRun } from './types';

/** Fonts are shared across pages: cache models by indirect reference. */
export type FontCache = Map<string, FontModel>;

class PdfResources implements ContentResources {
  private readonly context: PDFContext;
  private readonly dict: PDFDict | undefined;
  private readonly fontCache: FontCache;
  private readonly localFonts = new Map<string, FontModel>();

  constructor(context: PDFContext, dict: PDFDict | undefined, fontCache: FontCache) {
    this.context = context;
    this.dict = dict;
    this.fontCache = fontCache;
  }

  private entry(category: string, name: string) {
    if (!this.dict) return { raw: undefined, value: undefined };
    const group = getDict(this.context, this.dict, category);
    const raw = group?.get(PDFName.of(name));
    return { raw, value: resolve(this.context, raw) };
  }

  font(name: string): FontModel | null {
    const local = this.localFonts.get(name);
    if (local) return local;
    const { raw, value } = this.entry('Font', name);
    if (!(value instanceof PDFDict)) return null;
    if (raw instanceof PDFRef) {
      const key = refKey(raw);
      let model = this.fontCache.get(key);
      if (!model) {
        model = buildFontModel(this.context, value, name);
        this.fontCache.set(key, model);
      }
      // The resource name may differ between pages; keep the local one.
      const named = model.resourceName === name ? model : { ...model, resourceName: name };
      this.localFonts.set(name, named);
      return named;
    }
    const model = buildFontModel(this.context, value, name);
    this.localFonts.set(name, model);
    return model;
  }

  xobject(name: string): XObjectInfo | null {
    const { raw, value } = this.entry('XObject', name);
    if (!(value instanceof PDFStream)) return null;
    const subtype = getName(this.context, value.dict, 'Subtype');
    if (subtype === 'Image') return { kind: 'image' };
    if (subtype !== 'Form') return { kind: 'other' };
    let content: Uint8Array;
    try {
      content = streamBytes(value);
    } catch (error) {
      // A form that cannot be decoded is skipped: its text is read-only anyway and the
      // form stream is never rewritten, so the page's own text stays editable.
      if (error instanceof StreamDecodeError) return { kind: 'other' };
      throw error;
    }
    const formResources = getDict(this.context, value.dict, 'Resources');
    return {
      kind: 'form',
      key: raw instanceof PDFRef ? `x${refKey(raw)}` : `xd-${name}`,
      matrix:
        toMatrix(numberArray(this.context, get(this.context, value.dict, 'Matrix'))) ?? IDENTITY,
      content,
      resources: formResources
        ? new PdfResources(this.context, formResources, this.fontCache)
        : this,
    };
  }

  colorSpace(name: string): ColorSpaceKind | null {
    const { value } = this.entry('ColorSpace', name);
    const family =
      value instanceof PDFArray ? nameText(resolve(this.context, value.get(0))) : nameText(value);
    switch (family) {
      case 'DeviceGray':
      case 'CalGray':
        return 'gray';
      case 'DeviceRGB':
      case 'CalRGB':
        return 'rgb';
      case 'DeviceCMYK':
        return 'cmyk';
      case 'ICCBased': {
        const stream = value instanceof PDFArray ? resolve(this.context, value.get(1)) : undefined;
        const n =
          stream instanceof PDFStream ? getNumber(this.context, stream.dict, 'N') : undefined;
        return n === 1 ? 'gray' : n === 3 ? 'rgb' : n === 4 ? 'cmyk' : null;
      }
      default:
        return null;
    }
  }

  propertiesReplaceText(name: string): boolean {
    const { value } = this.entry('Properties', name);
    return (
      value instanceof PDFDict &&
      (value.has(PDFName.of('ActualText')) || value.has(PDFName.of('Alt')))
    );
  }
}

/** The page's content stream objects (throws StreamDecodeError when one is missing). */
export function pageContentStreams(context: PDFContext, page: PDFPage): PDFStream[] {
  const contents = get(context, page.node, 'Contents');
  const streams: PDFStream[] = [];
  if (contents instanceof PDFStream) {
    streams.push(contents);
  } else if (contents instanceof PDFArray) {
    for (const item of contents.asArray()) {
      const stream = resolve(context, item);
      if (!(stream instanceof PDFStream)) {
        throw new StreamDecodeError('A page content stream is missing or damaged');
      }
      streams.push(stream);
    }
  } else if (page.node.has(PDFName.of('Contents'))) {
    throw new StreamDecodeError('The page content stream is missing or damaged');
  }
  return streams;
}

/** Concatenates the page's content streams (separated by a newline). */
export function pageContentBytes(context: PDFContext, page: PDFPage): Uint8Array {
  const parts = pageContentStreams(context, page).map(streamBytes);
  const total = parts.reduce((sum, p) => sum + p.length + 1, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
    out[offset++] = 0x0a;
  }
  return out;
}

function runEditability(event: TextShowEvent, unmapped: boolean): Editability {
  if (event.font.unsupported) return event.font.unsupported;
  if (unmapped) {
    return {
      code: 'UNMAPPED_ENCODING',
      message:
        'The font has no Unicode mapping for some characters, so the text cannot be decoded.',
    };
  }
  if (event.inForm) {
    return {
      code: 'FORM_XOBJECT',
      message: 'Text inside a reusable form object (Form XObject) is read-only.',
    };
  }
  if (event.inReplacementText) {
    return {
      code: 'ACTUALTEXT',
      message: 'This text carries replacement text (/ActualText or /Alt) and cannot be edited.',
    };
  }
  if (event.renderMode === 3 || event.renderMode === 7) {
    return {
      code: 'INVISIBLE_TEXT',
      message: 'Invisible text (for example an OCR layer) cannot be edited.',
    };
  }
  if (event.fontSize === 0) {
    return { code: 'ZERO_FONT_SIZE', message: 'Text with a zero font size cannot be edited.' };
  }
  return true;
}

function toRun(pageIndex: number, event: TextShowEvent): TextRun {
  const id =
    event.invocation === 0
      ? `p${pageIndex}:${event.streamKey}:o${event.opIndex}`
      : `p${pageIndex}:${event.streamKey}#${event.invocation}:o${event.opIndex}`;
  let unmapped = false;
  const glyphs = event.glyphs.map((g) => {
    if (g.decoded.unicode === null) unmapped = true;
    return {
      unicode: g.decoded.unicode ?? '�',
      code: g.decoded.bytes,
      quad: g.quad,
      origin: g.origin,
      advance: g.advance,
      ref: {
        streamKey: event.streamKey,
        opIndex: event.opIndex,
        operandIndex: g.operandIndex,
        glyphIndex: g.glyphIndex,
      },
    };
  });
  const textSpace = multiply(event.textMatrix, event.ctm);
  const first = glyphs[0];
  return {
    id,
    pageIndex,
    text: glyphs.map((g) => g.unicode).join(''),
    glyphs,
    bbox: quadBounds(glyphs.map((g) => g.quad)),
    baselineOrigin: first ? first.origin : { x: textSpace[4], y: textSpace[5] },
    angle: (Math.atan2(textSpace[1], textSpace[0]) * 180) / Math.PI,
    font: {
      resourceName: event.font.resourceName,
      baseFont: event.font.baseFont,
      kind: event.font.kind,
      embedded: event.font.embedded,
    },
    fontSize: Math.abs(event.fontSize) * verticalScale(textSpace),
    fill: event.fill,
    textMatrix: event.textMatrix,
    ctm: event.ctm,
    renderMode: event.renderMode,
    editable: runEditability(event, unmapped),
  };
}

/** Everything the editor needs to know about one page's content. */
export interface PageAnalysis {
  model: PageTextModel;
  /** Concatenated page content (see pageContentBytes); empty when unreadable. */
  content: Uint8Array;
  operations: CsOperation[];
  /** Interpreter event of each run, keyed by run id. */
  events: Map<string, TextShowEvent>;
  /** Resolved (possibly inherited) page resources. */
  resources: PDFDict | undefined;
}

export function pageResources(context: PDFContext, page: PDFPage): PDFDict | undefined {
  const value = resolve(context, page.node.getInheritableAttribute(PDFName.of('Resources')));
  return value instanceof PDFDict ? value : undefined;
}

/** Font dictionary registered under `name` in the page resources. */
export function pageFontDict(
  context: PDFContext,
  resources: PDFDict | undefined,
  name: string,
): PDFDict | undefined {
  const fonts = resources ? getDict(context, resources, 'Font') : undefined;
  const value = fonts ? resolve(context, fonts.get(PDFName.of(name))) : undefined;
  return value instanceof PDFDict ? value : undefined;
}

export function analyzePage(
  context: PDFContext,
  page: PDFPage,
  pageIndex: number,
  fontCache: FontCache,
): PageAnalysis {
  const runs: TextRun[] = [];
  const events = new Map<string, TextShowEvent>();
  let images = 0;
  let editable: Editability = true;
  let content: Uint8Array = new Uint8Array(0);
  let operations: CsOperation[] = [];
  let parsed = false;
  const resourcesDict = pageResources(context, page);
  try {
    content = pageContentBytes(context, page);
    operations = parseContent(content);
    const resources = new PdfResources(context, resourcesDict, fontCache);
    interpretPage(operations, resources, {
      onText: (event) => {
        const run = toRun(pageIndex, event);
        runs.push(run);
        events.set(run.id, event);
      },
      onImage: () => {
        images += 1;
      },
    });
    parsed = true;
  } catch (error) {
    if (!(error instanceof ContentParseError || error instanceof StreamDecodeError)) throw error;
    runs.length = 0;
    events.clear();
    editable = {
      code: 'PARSE_ERROR',
      message: `The page content could not be read (${error.message}).`,
    };
  }
  const grouped = groupText(pageIndex, runs);
  return {
    model: {
      pageIndex,
      runs,
      ...grouped,
      imageOnly: runs.length === 0 && images > 0,
      editable,
    },
    content,
    operations: parsed ? operations : [],
    events,
    resources: resourcesDict,
  };
}

export function extractPageText(
  context: PDFContext,
  page: PDFPage,
  pageIndex: number,
  fontCache: FontCache,
): PageTextModel {
  return analyzePage(context, page, pageIndex, fontCache).model;
}
