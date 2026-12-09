/**
 * CSS for showing text in the planned style (inline editor). The Liberation faces are
 * declared with @font-face in index.css and served from /fonts on the same origin.
 */
import type { CSSProperties } from 'react';
import type { TextStyle } from '@/lib/pdf/engine/types';
import { describeFontName, type FallbackFamily } from '@/lib/pdf/fonts/font-names';
import { rgbToHex } from './edit-ops';

const STACKS: Record<FallbackFamily, string> = {
  sans: "'Liberation Sans', Arial, Helvetica, sans-serif",
  serif: "'Liberation Serif', 'Times New Roman', Times, serif",
  mono: "'Liberation Mono', 'Courier New', Courier, monospace",
};

/** CSS font-family for a style; "original" uses the original family's Liberation face. */
export function cssFontFamily(
  style: Pick<TextStyle, 'family'>,
  originalFont: string | null,
): string {
  if (style.family !== 'original') return STACKS[style.family];
  return STACKS[originalFont ? describeFontName(originalFont).family : 'sans'];
}

/** Font CSS for `style` at a CSS pixel scale (zoom × 96/72). */
export function textStyleCss(
  style: TextStyle,
  originalFont: string | null,
  cssScale: number,
): CSSProperties {
  return {
    fontFamily: cssFontFamily(style, originalFont),
    fontSize: `${style.size * cssScale}px`,
    fontWeight: style.bold ? 700 : 400,
    fontStyle: style.italic ? 'italic' : 'normal',
    color: rgbToHex(style.color),
    lineHeight: 1.2,
  };
}
