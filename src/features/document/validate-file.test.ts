import { describe, expect, it } from 'vitest';
import { LIMITS } from '@/config/limits';
import {
  checkFileMeta,
  checkHeader,
  hasPdfExtensionOrType,
  pageLimitError,
  validateFile,
} from './validate-file';

const enc = (s: string) => new TextEncoder().encode(s);

describe('extension and MIME type', () => {
  it('accepts a .pdf extension in any case or a PDF MIME type', () => {
    expect(hasPdfExtensionOrType({ name: 'Report.PDF', type: '' })).toBe(true);
    expect(hasPdfExtensionOrType({ name: 'download', type: 'application/pdf' })).toBe(true);
  });

  it('rejects other files', () => {
    expect(hasPdfExtensionOrType({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
    expect(hasPdfExtensionOrType({ name: 'pdf', type: '' })).toBe(false);
    expect(checkFileMeta({ name: 'a.docx', type: '', size: 10 })?.code).toBe('NOT_A_PDF');
  });
});

describe('size limit', () => {
  it('uses 50 MB', () => {
    expect(LIMITS.maxFileBytes).toBe(50 * 1024 * 1024);
  });

  it('accepts exactly the limit and rejects one byte more with a clear message', () => {
    expect(checkFileMeta({ name: 'a.pdf', type: '', size: LIMITS.maxFileBytes })).toBeNull();
    const error = checkFileMeta({ name: 'a.pdf', type: '', size: LIMITS.maxFileBytes + 1 });
    expect(error?.code).toBe('TOO_LARGE');
    expect(error?.message).toContain('50.0 MB');
  });

  it('rejects empty files', () => {
    expect(checkFileMeta({ name: 'a.pdf', type: '', size: 0 })?.code).toBe('EMPTY_FILE');
  });
});

describe('header', () => {
  it('accepts %PDF- at the start or after leading junk within 1024 bytes', () => {
    expect(checkHeader('a.pdf', enc('%PDF-1.7\n'))).toBeNull();
    expect(checkHeader('a.pdf', enc(`${'x'.repeat(1000)}%PDF-1.4`))).toBeNull();
  });

  it('rejects a missing or late header', () => {
    expect(checkHeader('a.pdf', enc('This is a plain text file'))?.code).toBe('NOT_A_PDF');
    expect(checkHeader('a.pdf', enc(`${'x'.repeat(1100)}%PDF-1.4`))?.code).toBe('NOT_A_PDF');
    expect(checkHeader('a.pdf', new Uint8Array())?.code).toBe('NOT_A_PDF');
  });
});

describe('validateFile', () => {
  it('passes a real PDF header', async () => {
    const file = new File([enc('%PDF-1.4\n%...')], 'ok.pdf', { type: 'application/pdf' });
    expect(await validateFile(file)).toBeNull();
  });

  it('rejects a .pdf file without a header', async () => {
    const file = new File([enc('This is a plain text file, not a PDF.')], 'fake.pdf');
    const error = await validateFile(file);
    expect(error?.code).toBe('NOT_A_PDF');
    expect(error?.message).toContain('fake.pdf');
  });

  it('rejects by extension before reading', async () => {
    const file = new File([enc('%PDF-1.4')], 'image.png', { type: 'image/png' });
    expect((await validateFile(file))?.code).toBe('NOT_A_PDF');
  });
});

describe('page limit', () => {
  it('allows 100 pages and rejects 101 with a clear message', () => {
    expect(LIMITS.maxPages).toBe(100);
    expect(pageLimitError(100)).toBeNull();
    const error = pageLimitError(101);
    expect(error?.code).toBe('TOO_MANY_PAGES');
    expect(error?.message).toBe('This PDF has 101 pages. The maximum is 100 pages.');
  });
});
