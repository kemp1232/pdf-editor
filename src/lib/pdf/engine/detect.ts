/**
 * Document-level detection of structures the editor must handle specially.
 */
import {
  PDFArray,
  PDFDict,
  PDFName,
  PDFRef,
  PDFStream,
  type PDFContext,
  type PDFDocument,
} from 'pdf-lib';
import { get, getArray, getDict, getName, resolve } from './pdf-objects';

export { looksLikePdf } from '@/lib/pdf/pdf-header';

function isSignedField(
  context: PDFContext,
  field: PDFDict,
  inheritedType: string | undefined,
): boolean {
  const type = getName(context, field, 'FT') ?? inheritedType;
  return type === 'Sig' && get(context, field, 'V') instanceof PDFDict;
}

/** True when the document carries a filled signature field or signature permissions. */
export function isSigned(doc: PDFDocument): boolean {
  const context = doc.context;
  const catalog = doc.catalog;
  const perms = getDict(context, catalog, 'Perms');
  if (perms && (perms.has(PDFName.of('DocMDP')) || perms.has(PDFName.of('UR3')))) return true;
  const acroForm = getDict(context, catalog, 'AcroForm');
  const fields = acroForm ? getArray(context, acroForm, 'Fields') : undefined;
  if (!fields) return false;
  const visited = new Set<PDFDict>();
  const stack: Array<{ value: unknown; inheritedType: string | undefined }> = fields
    .asArray()
    .map((value) => ({ value, inheritedType: undefined }));
  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) break;
    const field = next.value instanceof PDFRef ? resolve(context, next.value) : next.value;
    if (!(field instanceof PDFDict) || visited.has(field)) continue;
    visited.add(field);
    if (isSignedField(context, field, next.inheritedType)) return true;
    const kids = getArray(context, field, 'Kids');
    const type = getName(context, field, 'FT') ?? next.inheritedType;
    for (const kid of kids?.asArray() ?? []) stack.push({ value: kid, inheritedType: type });
  }
  return false;
}

/** Returns a description of the first damaged content reference on the page, if any. */
export function findMissingContent(context: PDFContext, pageNode: PDFDict): string | null {
  const raw = pageNode.get(PDFName.of('Contents'));
  if (raw === undefined) return null;
  const value = resolve(context, raw);
  if (value instanceof PDFStream) return null;
  if (value instanceof PDFArray) {
    for (const item of value.asArray()) {
      if (!(resolve(context, item) instanceof PDFStream)) return 'a content stream is missing';
    }
    return null;
  }
  return 'the content stream is missing';
}
