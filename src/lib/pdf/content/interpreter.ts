/**
 * Content stream interpreter: tracks the graphics and text state and reports every
 * text-showing operation with positioned glyphs in page user space.
 */
import {
  IDENTITY,
  applyToPoint,
  multiply,
  translate,
  type Matrix,
  type Point,
  type Quad,
} from '@/lib/geometry/matrix';
import type { RGB } from '@/lib/pdf/engine/types';
import type { DecodedGlyph, FontModel } from '@/lib/pdf/fonts/font-model';
import { serializeOperation } from './serialize';
import { ContentParseError, parseContent, type CsOperand, type CsOperation } from './tokenizer';

export type ColorSpaceKind = 'gray' | 'rgb' | 'cmyk';

export type XObjectInfo =
  | { kind: 'image' }
  | {
      kind: 'form';
      /** Stable key of the form stream, e.g. "x12.0". */
      key: string;
      matrix: Matrix;
      content: Uint8Array;
      resources: ContentResources;
    }
  | { kind: 'other' };

/** Resource lookups for one content stream (page or Form XObject). */
export interface ContentResources {
  font(name: string): FontModel | null;
  xobject(name: string): XObjectInfo | null;
  colorSpace(name: string): ColorSpaceKind | null;
  /** True when a named marked-content property list carries /ActualText or /Alt. */
  propertiesReplaceText(name: string): boolean;
}

export interface ShownGlyph {
  decoded: DecodedGlyph;
  operandIndex: number;
  glyphIndex: number;
  origin: Point;
  quad: Quad;
  advance: number;
}

export interface TextShowEvent {
  streamKey: string;
  /** 0 for page content; n-th invocation of a Form XObject on the page otherwise. */
  invocation: number;
  opIndex: number;
  operator: string;
  font: FontModel;
  fontSize: number;
  textMatrix: Matrix;
  ctm: Matrix;
  fill: RGB | null;
  renderMode: number;
  /** Text state at the time of the show operation (unscaled text space units). */
  charSpacing: number;
  wordSpacing: number;
  /** Horizontal scaling as a fraction (Tz / 100). */
  hScale: number;
  /** Operators that re-establish the current fill colour (e.g. "/CS0 cs 0.2 scn"). */
  fillColorOps: string;
  inForm: boolean;
  inReplacementText: boolean;
  glyphs: ShownGlyph[];
}

export interface InterpreterCallbacks {
  onText(event: TextShowEvent): void;
  onImage(): void;
}

interface GraphicsState {
  ctm: Matrix;
  fillSpace: ColorSpaceKind | null;
  fill: RGB | null;
  /** Serialized colour space and colour operators for the current fill colour. */
  fillSpaceOp: string;
  fillValueOp: string;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  leading: number;
  font: FontModel | null;
  fontSize: number;
  renderMode: number;
  rise: number;
}

const MAX_FORM_DEPTH = 12;

function missingFont(name: string): FontModel {
  return {
    resourceName: name,
    baseFont: 'Missing',
    kind: 'simple',
    embedded: false,
    unsupported: {
      code: 'UNMAPPED_ENCODING',
      message: `Font resource "${name}" is missing, so this text cannot be decoded.`,
    },
    ascent: 0.8,
    descent: -0.2,
    standardName: null,
    glyphName: () => undefined,
    decode: (bytes) =>
      Array.from(bytes, (b) => ({
        code: b,
        bytes: Uint8Array.of(b),
        unicode: null,
        width: 0,
        wordSpace: b === 32,
      })),
  };
}

function numbers(operands: CsOperand[], count: number): number[] | null {
  if (operands.length < count) return null;
  const out: number[] = [];
  for (const operand of operands.slice(operands.length - count)) {
    if (operand.kind !== 'number') return null;
    out.push(operand.value);
  }
  return out;
}

function toRgb(space: ColorSpaceKind | null, values: number[]): RGB | null {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  if (space === 'gray' && values.length >= 1) {
    const g = clamp(values[0] ?? 0);
    return { r: g, g, b: g };
  }
  if (space === 'rgb' && values.length >= 3) {
    return { r: clamp(values[0] ?? 0), g: clamp(values[1] ?? 0), b: clamp(values[2] ?? 0) };
  }
  if (space === 'cmyk' && values.length >= 4) {
    const [c = 0, m = 0, y = 0, k = 0] = values.map(clamp);
    return { r: (1 - c) * (1 - k), g: (1 - m) * (1 - k), b: (1 - y) * (1 - k) };
  }
  return null;
}

function deviceSpace(name: string): ColorSpaceKind | null {
  if (name === 'DeviceGray' || name === 'G' || name === 'CalGray') return 'gray';
  if (name === 'DeviceRGB' || name === 'RGB' || name === 'CalRGB') return 'rgb';
  if (name === 'DeviceCMYK' || name === 'CMYK') return 'cmyk';
  return null;
}

function safeSerialize(op: CsOperation): string {
  try {
    return serializeOperation(op);
  } catch {
    return '';
  }
}

interface RunContext {
  streamKey: string;
  invocation: number;
  inForm: boolean;
  resources: ContentResources;
  depth: number;
  activeForms: Set<string>;
}

class Interpreter {
  private formInvocations = 0;
  private readonly callbacks: InterpreterCallbacks;

  constructor(callbacks: InterpreterCallbacks) {
    this.callbacks = callbacks;
  }

  run(operations: CsOperation[], initial: GraphicsState, ctx: RunContext): void {
    let gs: GraphicsState = { ...initial };
    const stack: GraphicsState[] = [];
    const marked: boolean[] = [];
    let tm: Matrix = IDENTITY;
    let tlm: Matrix = IDENTITY;

    const nextLine = (tx: number, ty: number) => {
      tlm = multiply(translate(tx, ty), tlm);
      tm = tlm;
    };

    const setFillOps = (spaceOp: string, valueOp: CsOperation | null) => {
      gs.fillSpaceOp = spaceOp;
      gs.fillValueOp = valueOp ? safeSerialize(valueOp) : '';
    };

    const show = (opIndex: number, operator: string, parts: CsOperand[]) => {
      const font = gs.font ?? missingFont('(none)');
      const th = gs.hScale;
      const startTm = tm;
      const glyphs: ShownGlyph[] = [];
      parts.forEach((part, operandIndex) => {
        if (part.kind === 'number') {
          tm = multiply(translate((-part.value / 1000) * gs.fontSize * th, 0), tm);
          return;
        }
        if (part.kind !== 'string') return;
        font.decode(part.bytes).forEach((decoded, glyphIndex) => {
          const trm = multiply(
            [gs.fontSize * th, 0, 0, gs.fontSize, 0, gs.rise],
            multiply(tm, gs.ctm),
          );
          const w = decoded.width;
          const quad: Quad = [
            applyToPoint(trm, { x: 0, y: font.descent }),
            applyToPoint(trm, { x: w, y: font.descent }),
            applyToPoint(trm, { x: w, y: font.ascent }),
            applyToPoint(trm, { x: 0, y: font.ascent }),
          ];
          const advance =
            (w * gs.fontSize + gs.charSpacing + (decoded.wordSpace ? gs.wordSpacing : 0)) * th;
          glyphs.push({
            decoded,
            operandIndex,
            glyphIndex,
            origin: applyToPoint(trm, { x: 0, y: 0 }),
            quad,
            advance,
          });
          tm = multiply(translate(advance, 0), tm);
        });
      });
      if (glyphs.length === 0) return;
      this.callbacks.onText({
        streamKey: ctx.streamKey,
        invocation: ctx.invocation,
        opIndex,
        operator,
        font,
        fontSize: gs.fontSize,
        textMatrix: startTm,
        ctm: gs.ctm,
        fill: gs.fill,
        renderMode: gs.renderMode,
        charSpacing: gs.charSpacing,
        wordSpacing: gs.wordSpacing,
        hScale: gs.hScale,
        fillColorOps: [gs.fillSpaceOp, gs.fillValueOp].filter(Boolean).join(' ') || '0 g',
        inForm: ctx.inForm,
        inReplacementText: marked.some(Boolean),
        glyphs,
      });
    };

    operations.forEach((op, opIndex) => {
      const o = op.operands;
      switch (op.operator) {
        case 'q':
          stack.push(gs);
          gs = { ...gs };
          break;
        case 'Q':
          gs = stack.pop() ?? gs;
          break;
        case 'cm': {
          const m = numbers(o, 6);
          if (m) gs.ctm = multiply(m as Matrix, gs.ctm);
          break;
        }
        case 'BT':
          tm = IDENTITY;
          tlm = IDENTITY;
          break;
        case 'ET':
          break;
        case 'Tc':
          gs.charSpacing = numbers(o, 1)?.[0] ?? gs.charSpacing;
          break;
        case 'Tw':
          gs.wordSpacing = numbers(o, 1)?.[0] ?? gs.wordSpacing;
          break;
        case 'Tz': {
          const v = numbers(o, 1)?.[0];
          if (v !== undefined) gs.hScale = v / 100;
          break;
        }
        case 'TL':
          gs.leading = numbers(o, 1)?.[0] ?? gs.leading;
          break;
        case 'Ts':
          gs.rise = numbers(o, 1)?.[0] ?? gs.rise;
          break;
        case 'Tr':
          gs.renderMode = numbers(o, 1)?.[0] ?? gs.renderMode;
          break;
        case 'Tf': {
          const nameOperand = o[0];
          const size = numbers(o, 1)?.[0];
          if (nameOperand?.kind === 'name' && size !== undefined) {
            gs.font = ctx.resources.font(nameOperand.value) ?? missingFont(nameOperand.value);
            gs.fontSize = size;
          }
          break;
        }
        case 'Td': {
          const v = numbers(o, 2);
          if (v) nextLine(v[0] ?? 0, v[1] ?? 0);
          break;
        }
        case 'TD': {
          const v = numbers(o, 2);
          if (v) {
            gs.leading = -(v[1] ?? 0);
            nextLine(v[0] ?? 0, v[1] ?? 0);
          }
          break;
        }
        case 'Tm': {
          const m = numbers(o, 6);
          if (m) {
            tlm = m as Matrix;
            tm = tlm;
          }
          break;
        }
        case 'T*':
          nextLine(0, -gs.leading);
          break;
        case 'Tj':
          if (o[0]) show(opIndex, op.operator, [o[0]]);
          break;
        case 'TJ':
          if (o[0]?.kind === 'array') show(opIndex, op.operator, o[0].items);
          break;
        case "'":
          nextLine(0, -gs.leading);
          if (o[0]) show(opIndex, op.operator, [o[0]]);
          break;
        case '"': {
          const v = numbers(o.slice(0, 2), 2);
          if (v && o[2]) {
            gs.wordSpacing = v[0] ?? 0;
            gs.charSpacing = v[1] ?? 0;
            nextLine(0, -gs.leading);
            show(opIndex, op.operator, [o[2]]);
          }
          break;
        }
        case 'g':
          gs.fillSpace = 'gray';
          gs.fill = toRgb('gray', numbers(o, 1) ?? []);
          setFillOps('', op);
          break;
        case 'rg':
          gs.fillSpace = 'rgb';
          gs.fill = toRgb('rgb', numbers(o, 3) ?? []);
          setFillOps('', op);
          break;
        case 'k':
          gs.fillSpace = 'cmyk';
          gs.fill = toRgb('cmyk', numbers(o, 4) ?? []);
          setFillOps('', op);
          break;
        case 'cs': {
          const name = o[0]?.kind === 'name' ? o[0].value : '';
          gs.fillSpace = deviceSpace(name) ?? ctx.resources.colorSpace(name);
          gs.fill = toRgb(gs.fillSpace, gs.fillSpace === 'cmyk' ? [0, 0, 0, 1] : [0, 0, 0]);
          setFillOps(safeSerialize(op), null);
          break;
        }
        case 'sc':
        case 'scn': {
          const values = o.filter((x) => x.kind === 'number').map((x) => x.value);
          gs.fill = toRgb(gs.fillSpace, values);
          setFillOps(gs.fillSpaceOp, op);
          break;
        }
        case 'BMC':
          marked.push(false);
          break;
        case 'BDC': {
          const props = o[1];
          let replaces = false;
          if (props?.kind === 'dict') {
            replaces = props.entries.has('ActualText') || props.entries.has('Alt');
          } else if (props?.kind === 'name') {
            replaces = ctx.resources.propertiesReplaceText(props.value);
          }
          marked.push(replaces);
          break;
        }
        case 'EMC':
          marked.pop();
          break;
        case 'BI':
          this.callbacks.onImage();
          break;
        case 'Do': {
          const name = o[0]?.kind === 'name' ? o[0].value : null;
          const xobject = name ? ctx.resources.xobject(name) : null;
          if (xobject?.kind === 'image') this.callbacks.onImage();
          if (xobject?.kind === 'form') this.runForm(xobject, gs, ctx);
          break;
        }
        default:
          break;
      }
    });
  }

  private runForm(
    form: Extract<XObjectInfo, { kind: 'form' }>,
    gs: GraphicsState,
    ctx: RunContext,
  ): void {
    if (ctx.depth >= MAX_FORM_DEPTH || ctx.activeForms.has(form.key)) return;
    let operations: CsOperation[];
    try {
      operations = parseContent(form.content);
    } catch (error) {
      // A malformed form is skipped like a missing one: its text is never editable and
      // the form stream is copied unchanged, so the page itself stays usable.
      if (error instanceof ContentParseError) return;
      throw error;
    }
    this.formInvocations += 1;
    const activeForms = new Set(ctx.activeForms).add(form.key);
    this.run(
      operations,
      { ...gs, ctm: multiply(form.matrix, gs.ctm) },
      {
        streamKey: form.key,
        invocation: this.formInvocations,
        inForm: true,
        resources: form.resources,
        depth: ctx.depth + 1,
        activeForms,
      },
    );
  }
}

/** Interprets a page content stream (already tokenized). */
export function interpretPage(
  operations: CsOperation[],
  resources: ContentResources,
  callbacks: InterpreterCallbacks,
): void {
  const initial: GraphicsState = {
    ctm: IDENTITY,
    fillSpace: 'gray',
    fill: { r: 0, g: 0, b: 0 },
    fillSpaceOp: '',
    fillValueOp: '',
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 1,
    leading: 0,
    font: null,
    fontSize: 0,
    renderMode: 0,
    rise: 0,
  };
  new Interpreter(callbacks).run(operations, initial, {
    streamKey: 'c',
    invocation: 0,
    inForm: false,
    resources,
    depth: 0,
    activeForms: new Set(),
  });
}
