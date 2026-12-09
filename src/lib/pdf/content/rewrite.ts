/**
 * Removes glyphs from text-showing operators without moving the glyphs that remain.
 *
 * A removed glyph is replaced by a TJ number that advances the text matrix by exactly
 * the displacement the glyph had: tx = (w0 * Tfs + Tc + Tw') * Th, where Tw' is the word
 * spacing for the single-byte code 32 and 0 otherwise. A TJ number n moves the text
 * matrix by -n / 1000 * Tfs * Th, so n = -(w0 * Tfs + Tc + Tw') * 1000 / Tfs.
 */
import type { DecodedGlyph } from '@/lib/pdf/fonts/font-model';
import type { CsOperand, CsOperation } from './tokenizer';

export interface ShowTextState {
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  /** Horizontal scaling as a fraction (Tz / 100). */
  hScale: number;
}

/** Horizontal displacement of one glyph in (scaled) text space units. */
export function glyphDisplacement(
  glyph: Pick<DecodedGlyph, 'width' | 'wordSpace'>,
  state: ShowTextState,
): number {
  return (
    (glyph.width * state.fontSize + state.charSpacing + (glyph.wordSpace ? state.wordSpacing : 0)) *
    state.hScale
  );
}

/** TJ adjustment (thousandths of text space) that moves by `displacement`. */
export function adjustmentForDisplacement(displacement: number, state: ShowTextState): number {
  if (state.fontSize === 0 || state.hScale === 0) {
    throw new Error('Cannot compensate a removal with a zero font size or horizontal scale');
  }
  return (-displacement * 1000) / (state.fontSize * state.hScale);
}

export type Decoder = (bytes: Uint8Array) => DecodedGlyph[];

export type GlyphKey = `${number}:${number}`;

export function glyphKey(operandIndex: number, glyphIndex: number): GlyphKey {
  return `${operandIndex}:${glyphIndex}`;
}

type ShowOperation = Pick<CsOperation, 'operator' | 'operands'>;

/** Rounds tiny floating point noise so serialized adjustments stay short. */
function tidy(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Rewrites a Tj, TJ, ' or " operation so the glyphs in `removed` disappear while all
 * other glyphs keep their exact positions. ' and " are expanded into T* (and Tw/Tc)
 * followed by a TJ. Returns the replacement operations.
 */
export function removeGlyphs(
  operation: ShowOperation,
  removed: ReadonlySet<GlyphKey>,
  decode: Decoder,
  state: ShowTextState,
): ShowOperation[] {
  const o = operation.operands;
  const prefix: ShowOperation[] = [];
  let parts: CsOperand[];
  switch (operation.operator) {
    case 'Tj':
      parts = o[0] ? [o[0]] : [];
      break;
    case 'TJ':
      parts = o[0]?.kind === 'array' ? o[0].items : [];
      break;
    case "'":
      prefix.push({ operator: 'T*', operands: [] });
      parts = o[0] ? [o[0]] : [];
      break;
    case '"': {
      const [aw, ac, text] = o;
      if (!aw || !ac || !text) throw new Error('Malformed " operator');
      prefix.push(
        { operator: 'Tw', operands: [aw] },
        { operator: 'Tc', operands: [ac] },
        { operator: 'T*', operands: [] },
      );
      parts = [text];
      break;
    }
    default:
      throw new Error(`Not a text-showing operator: ${operation.operator}`);
  }

  const items: CsOperand[] = [];
  const pushNumber = (value: number) => {
    const last = items[items.length - 1];
    if (last?.kind === 'number') {
      items[items.length - 1] = { kind: 'number', value: tidy(last.value + value) };
    } else {
      items.push({ kind: 'number', value: tidy(value) });
    }
  };
  parts.forEach((part, operandIndex) => {
    if (part.kind === 'number') {
      pushNumber(part.value);
      return;
    }
    if (part.kind !== 'string') return;
    let kept: number[] = [];
    const flush = () => {
      if (kept.length === 0) return;
      items.push({ kind: 'string', bytes: Uint8Array.from(kept), hex: part.hex });
      kept = [];
    };
    decode(part.bytes).forEach((glyph, glyphIndex) => {
      if (removed.has(glyphKey(operandIndex, glyphIndex))) {
        flush();
        pushNumber(adjustmentForDisplacement(glyphDisplacement(glyph, state), state));
      } else {
        kept.push(...glyph.bytes);
      }
    });
    flush();
  });
  // A zero adjustment at the end is a no-op; drop it to keep the output small.
  const last = items[items.length - 1];
  if (last?.kind === 'number' && last.value === 0) items.pop();
  return [...prefix, { operator: 'TJ', operands: [{ kind: 'array', items }] }];
}
