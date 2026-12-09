/**
 * Liberation fallback fonts (SIL OFL 1.1, served from /fonts): face selection, glyph
 * coverage and measurement. Faces are loaded through a FontLoader so the browser can
 * fetch them from the same origin while Node tests read them from disk.
 */
import fontkit from '@pdf-lib/fontkit';
import type { Font as FontkitFont } from '@pdf-lib/fontkit';
import { describeFontName, type FallbackFace, type FallbackFamily } from './font-names';

export { describeFontName, type FallbackFace, type FallbackFamily };

/** Loads a font file by name, e.g. "LiberationSans-Bold.ttf". */
export type FontLoader = (file: string) => Promise<Uint8Array>;

/** Browser loader: same-origin fetch of `${baseUrl}fonts/<file>`. */
export function createFetchFontLoader(baseUrl = '/'): FontLoader {
  const base = `${baseUrl.replace(/\/+$/, '')}/fonts/`;
  return async (file) => {
    const response = await fetch(`${base}${encodeURIComponent(file)}`);
    if (!response.ok) throw new Error(`Font ${file} could not be loaded (${response.status}).`);
    return new Uint8Array(await response.arrayBuffer());
  };
}

const FAMILY_NAMES: Record<FallbackFamily, string> = {
  sans: 'Sans',
  serif: 'Serif',
  mono: 'Mono',
};

export function faceFile(face: FallbackFace): string {
  const style =
    face.bold && face.italic
      ? 'BoldItalic'
      : face.bold
        ? 'Bold'
        : face.italic
          ? 'Italic'
          : 'Regular';
  return `Liberation${FAMILY_NAMES[face.family]}-${style}.ttf`;
}

export function faceLabel(face: FallbackFace): string {
  const style = [face.bold ? 'Bold' : '', face.italic ? 'Italic' : ''].filter(Boolean).join(' ');
  return `Liberation ${FAMILY_NAMES[face.family]}${style ? ` ${style}` : ''}`;
}

/** Faces to try, the preferred one first, then the other families of the same style. */
export function candidateFaces(preferred: FallbackFace): FallbackFace[] {
  const families: FallbackFamily[] = [
    preferred.family,
    ...(['sans', 'serif', 'mono'] as const).filter((f) => f !== preferred.family),
  ];
  return families.map((family) => ({ ...preferred, family }));
}

/** Characters that need no glyph (line breaks are handled by the layout). */
function needsGlyph(char: string): boolean {
  return char !== '\n' && char !== '\r';
}

export class FallbackFonts {
  private readonly loader: FontLoader;
  private readonly bytes = new Map<string, Promise<Uint8Array>>();
  private readonly parsed = new Map<string, Promise<FontkitFont>>();

  constructor(loader: FontLoader) {
    this.loader = loader;
  }

  fileBytes(face: FallbackFace): Promise<Uint8Array> {
    const file = faceFile(face);
    let pending = this.bytes.get(file);
    if (!pending) {
      pending = this.loader(file);
      this.bytes.set(file, pending);
      pending.catch(() => this.bytes.delete(file));
    }
    return pending;
  }

  font(face: FallbackFace): Promise<FontkitFont> {
    const file = faceFile(face);
    let pending = this.parsed.get(file);
    if (!pending) {
      pending = this.fileBytes(face).then((bytes) => fontkit.create(bytes));
      this.parsed.set(file, pending);
      pending.catch(() => this.parsed.delete(file));
    }
    return pending;
  }

  /** Characters of `text` the face has no glyph for. */
  async missing(face: FallbackFace, text: string): Promise<string[]> {
    const font = await this.font(face);
    return missingChars(font, text);
  }

  /** First candidate face that covers every character, or the missing characters. */
  async choose(
    preferred: FallbackFace,
    text: string,
  ): Promise<{ face: FallbackFace } | { face: null; missing: string[] }> {
    let firstMissing: string[] | null = null;
    for (const face of candidateFaces(preferred)) {
      const missing = await this.missing(face, text);
      if (missing.length === 0) return { face };
      firstMissing ??= missing;
      // Characters missing from every face cannot be fixed by switching family.
      firstMissing = firstMissing.filter((c) => missing.includes(c));
    }
    return { face: null, missing: firstMissing ?? [] };
  }

  /** Width (user space at `size`), ascent and descent, matching pdf-lib's measurement. */
  async measure(
    face: FallbackFace,
    text: string,
    size: number,
  ): Promise<{ width: number; ascent: number; descent: number }> {
    const font = await this.font(face);
    return measureWithFont(font, text, size);
  }
}

export function missingChars(font: FontkitFont, text: string): string[] {
  const missing: string[] = [];
  for (const char of text) {
    if (!needsGlyph(char)) continue;
    const codePoint = char.codePointAt(0) ?? 0;
    if (!font.hasGlyphForCodePoint(codePoint) && !missing.includes(char)) missing.push(char);
  }
  return missing;
}

/** Same computation as pdf-lib's CustomFontEmbedder.widthOfTextAtSize. */
export function measureWithFont(
  font: FontkitFont,
  text: string,
  size: number,
): { width: number; ascent: number; descent: number } {
  const scale = size / font.unitsPerEm;
  let width = 0;
  if (text.length > 0) {
    for (const glyph of font.layout(text).glyphs) width += glyph.advanceWidth;
  }
  return { width: width * scale, ascent: font.ascent * scale, descent: font.descent * scale };
}
