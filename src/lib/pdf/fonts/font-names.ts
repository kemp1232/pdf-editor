/**
 * Font-name heuristics shared by the engine and the UI. Pure (no pdf-lib or fontkit), so
 * the UI bundle can describe a run's font without loading the engine.
 */

export type FallbackFamily = 'sans' | 'serif' | 'mono';

export interface FallbackFace {
  family: FallbackFamily;
  bold: boolean;
  italic: boolean;
}

/** Guesses family, weight and slant from a PDF font name such as "ABCDEF+Arial-BoldMT". */
export function describeFontName(baseFont: string): FallbackFace {
  const name = baseFont.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  let family: FallbackFamily = 'sans';
  if (/courier|mono|consol|menlo|typewriter|fixed|code/.test(name)) family = 'mono';
  else if (
    /times|serif|roman|georgia|garamond|cambria|palatino|book|minion|baskerville|caslon|didot|bodoni|cmr|charter/.test(
      name,
    ) &&
    !/sans/.test(name)
  ) {
    family = 'serif';
  }
  return {
    family,
    bold: /bold|black|heavy|semibold|demi|,b\b|-b\b/.test(name),
    italic: /italic|oblique|,i\b|-i\b/.test(name),
  };
}
