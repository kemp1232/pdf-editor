import { describe, expect, it } from 'vitest';
import {
  MAX_BASE_BYTES,
  MAX_BASE_LENGTH,
  defaultExportFileName,
  pageImageName,
  sanitizeImageFileName,
  sanitizeFileName,
} from './filename';

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

describe('defaultExportFileName', () => {
  it('appends -edited and keeps the .pdf extension', () => {
    expect(defaultExportFileName('report.pdf')).toBe('report-edited.pdf');
    expect(defaultExportFileName('Report.PDF')).toBe('Report-edited.pdf');
    expect(defaultExportFileName('notes')).toBe('notes-edited.pdf');
    expect(defaultExportFileName('archive.tar.pdf')).toBe('archive.tar-edited.pdf');
  });

  it('keeps Unicode letters and spaces', () => {
    expect(defaultExportFileName('Überblick – Ελληνικά 漢字.pdf')).toBe(
      'Überblick – Ελληνικά 漢字-edited.pdf',
    );
    // NFD input is normalised to NFC.
    expect(defaultExportFileName('Cafe\u0301.pdf')).toBe('Caf\u00e9-edited.pdf');
  });

  it('drops directories, control characters and reserved characters', () => {
    expect(defaultExportFileName('C:\\Users\\me\\scan.pdf')).toBe('scan-edited.pdf');
    expect(defaultExportFileName('/tmp/x/a.pdf')).toBe('a-edited.pdf');
    expect(defaultExportFileName('a\u0000b\u0007c.pdf')).toBe('abc-edited.pdf');
    expect(defaultExportFileName('q?u*o"t<e>s|:.pdf')).toBe('q_u_o_t_e_s__-edited.pdf');
    // A right-to-left override cannot disguise the extension.
    expect(defaultExportFileName('invoice\u202Efdp.exe.pdf')).toBe('invoicefdp.exe-edited.pdf');
  });

  it('falls back to "document" when nothing usable is left', () => {
    expect(defaultExportFileName('.pdf')).toBe('document-edited.pdf');
    expect(defaultExportFileName('...')).toBe('document-edited.pdf');
    expect(defaultExportFileName('')).toBe('document-edited.pdf');
    expect(defaultExportFileName('\u0001\u0002.pdf')).toBe('document-edited.pdf');
  });

  it('caps the length without splitting characters', () => {
    const name = defaultExportFileName(`${'x'.repeat(300)}.pdf`);
    expect(name.endsWith('-edited.pdf')).toBe(true);
    expect(Array.from(name.replace(/\.pdf$/, ''))).toHaveLength(MAX_BASE_LENGTH);
    const emoji = defaultExportFileName(`${'😀'.repeat(200)}.pdf`);
    expect(emoji).toMatch(/^(😀)+-edited\.pdf$/u);
  });

  it('caps the base by UTF-8 bytes, keeping whole code points', () => {
    const cjk = defaultExportFileName(`${'漢'.repeat(120)}.pdf`);
    const cjkBase = cjk.replace(/\.pdf$/, '');
    expect(cjk).toMatch(/^漢+-edited\.pdf$/u);
    expect(utf8Length(cjkBase)).toBeLessThanOrEqual(MAX_BASE_BYTES);
    expect(utf8Length(cjkBase)).toBeGreaterThan(MAX_BASE_BYTES - 3);
    const emoji = defaultExportFileName(`${'😀'.repeat(120)}.pdf`);
    expect(emoji).toMatch(/^(😀)+-edited\.pdf$/u);
    expect(utf8Length(emoji.replace(/\.pdf$/, ''))).toBeLessThanOrEqual(MAX_BASE_BYTES);
    expect(utf8Length(emoji)).toBeLessThan(255);
    // The cut falls between code points, never inside a surrogate pair.
    const typed = sanitizeFileName('é😀'.repeat(100));
    expect(utf8Length(typed.replace(/\.pdf$/, ''))).toBeLessThanOrEqual(MAX_BASE_BYTES);
    expect(typed).toMatch(/^(é😀)+(é)?\.pdf$/u);
    expect(typed).not.toMatch(/[\uD800-\uDFFF]/u); // no lone surrogate
  });
});

describe('sanitizeFileName', () => {
  it('ensures a single .pdf extension (any case)', () => {
    expect(sanitizeFileName('final')).toBe('final.pdf');
    expect(sanitizeFileName('final.pdf')).toBe('final.pdf');
    expect(sanitizeFileName('final.PDF')).toBe('final.pdf');
    expect(sanitizeFileName('final.pdf.')).toBe('final.pdf');
    expect(sanitizeFileName('  spaced name .pdf ')).toBe('spaced name.pdf');
    expect(sanitizeFileName('photo.png')).toBe('photo.png.pdf');
  });

  it('replaces path separators so the name cannot escape the download folder', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('_.._etc_passwd.pdf');
    expect(sanitizeFileName('dir\\file.pdf')).toBe('dir_file.pdf');
    expect(sanitizeFileName('.hidden.pdf')).toBe('hidden.pdf');
  });

  it('protects Windows device names and strips control characters and line breaks', () => {
    expect(sanitizeFileName('CON.pdf')).toBe('_CON.pdf');
    expect(sanitizeFileName('lpt1')).toBe('_lpt1.pdf');
    // Windows reserves a device name before the first dot, whatever follows.
    expect(sanitizeFileName('aux.final')).toBe('_aux.final.pdf');
    expect(sanitizeFileName('Nul.tar.pdf')).toBe('_Nul.tar.pdf');
    expect(sanitizeFileName('com1 .txt')).toBe('_com1 .txt.pdf');
    expect(defaultExportFileName('prn.report.pdf')).toBe('_prn.report-edited.pdf');
    expect(sanitizeFileName('auxiliary.pdf')).toBe('auxiliary.pdf');
    expect(sanitizeFileName('console')).toBe('console.pdf');
    expect(sanitizeFileName('two\nlines\tname')).toBe('two lines name.pdf');
  });

  it('uses the fallback for empty or unusable input', () => {
    expect(sanitizeFileName('', 'report-edited.pdf')).toBe('report-edited.pdf');
    expect(sanitizeFileName('   ', 'report-edited.pdf')).toBe('report-edited.pdf');
    expect(sanitizeFileName('.pdf')).toBe('document-edited.pdf');
    expect(sanitizeFileName('', '')).toBe('document.pdf');
  });

  it('caps very long names', () => {
    const name = sanitizeFileName('x'.repeat(1000));
    expect(name).toBe(`${'x'.repeat(MAX_BASE_LENGTH)}.pdf`);
  });

  it('is idempotent', () => {
    for (const input of [
      'a/b.pdf',
      'Ελληνικά.PDF',
      'CON',
      'aux.final',
      '  x  ',
      'q?.pdf.pdf',
      '漢'.repeat(150),
    ]) {
      const once = sanitizeFileName(input);
      expect(sanitizeFileName(once)).toBe(once);
    }
  });
});

describe('image file names', () => {
  it('replaces a known export extension with the image or archive extension', () => {
    expect(sanitizeImageFileName('report-edited.pdf', 'png')).toBe('report-edited.png');
    expect(sanitizeImageFileName('report.JPEG', 'jpg')).toBe('report.jpg');
    expect(sanitizeImageFileName('report.png', 'zip')).toBe('report.zip');
    expect(sanitizeImageFileName('notes.v2', 'png')).toBe('notes.v2.png');
  });

  it('applies the same safety rules as PDF names', () => {
    expect(sanitizeImageFileName('aux.png', 'png')).toBe('_aux.png');
    expect(sanitizeImageFileName('../x/y.png', 'png')).toBe('_x_y.png');
    expect(sanitizeImageFileName('', 'zip', 'Quarterly-edited.pdf')).toBe('Quarterly-edited.zip');
  });

  it('numbers pages from 1, padded to the page count', () => {
    expect(pageImageName('r', 0, 9, 'png')).toBe('r-page-1.png');
    expect(pageImageName('r', 6, 120, 'jpg')).toBe('r-page-007.jpg');
  });
});
