/**
 * Line layout for inserted text: explicit line breaks and optional greedy word wrap.
 */

/** Line height as a multiple of the font size. */
export const LINE_HEIGHT = 1.2;

function breakLongWord(word: string, maxWidth: number, measure: (s: string) => number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const char of word) {
    if (current !== '' && measure(current + char) > maxWidth) {
      pieces.push(current);
      current = char;
    } else {
      current += char;
    }
  }
  if (current !== '') pieces.push(current);
  return pieces;
}

/**
 * Splits `text` into lines. "\n" always starts a new line; with a `maxWidth`, lines are
 * also wrapped at spaces (and inside words that are wider than the box on their own).
 */
export function layoutLines(
  text: string,
  maxWidth: number | null,
  measure: (s: string) => number,
): string[] {
  const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
  if (maxWidth === null) return paragraphs;
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/(?<= )/); // keep the trailing space with each word
    let current = '';
    for (const word of words) {
      const candidate = current + word;
      if (current === '' || measure(candidate.trimEnd()) <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current.trimEnd());
        current = word;
      }
      if (measure(current.trimEnd()) > maxWidth) {
        const pieces = breakLongWord(current.trimEnd(), maxWidth, measure);
        lines.push(...pieces.slice(0, -1));
        current = pieces[pieces.length - 1] ?? '';
        if (word.endsWith(' ')) current += ' ';
      }
    }
    lines.push(current.trimEnd());
  }
  return lines;
}
