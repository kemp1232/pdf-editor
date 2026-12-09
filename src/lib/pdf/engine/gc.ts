/**
 * Reachability garbage collection for pdf-lib documents.
 *
 * `PDFDocument.save()` writes every indirect object in the context, including ones
 * nothing refers to any more (replaced content streams, objects from older incremental
 * revisions). Old text would survive in such orphans, so every export removes all
 * objects that cannot be reached from the trailer (/Root, /Info, /Encrypt).
 */
import {
  PDFArray,
  PDFDict,
  PDFRef,
  PDFStream,
  type PDFContext,
  type PDFDocument,
  type PDFObject,
} from 'pdf-lib';

/** Returns the keys ("num gen") of all indirect objects reachable from the trailer. */
export function reachableRefs(context: PDFContext): Set<string> {
  const seen = new Set<string>();
  const stack: PDFObject[] = [];
  const { Root, Info, Encrypt } = context.trailerInfo;
  for (const root of [Root, Info, Encrypt]) if (root) stack.push(root);
  while (stack.length > 0) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      const key = value.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      const target = context.lookup(value);
      if (target) stack.push(target);
    } else if (value instanceof PDFDict) {
      for (const [, entry] of value.entries()) stack.push(entry);
    } else if (value instanceof PDFArray) {
      for (const entry of value.asArray()) stack.push(entry);
    } else if (value instanceof PDFStream) {
      stack.push(value.dict);
    }
  }
  return seen;
}

/** Deletes every unreachable indirect object. Returns the number of objects removed. */
export function collectGarbage(context: PDFContext): number {
  const reachable = reachableRefs(context);
  const unreachable: PDFRef[] = [];
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) unreachable.push(ref);
  }
  for (const ref of unreachable) context.delete(ref);
  return unreachable.length;
}

/**
 * Embeds pending fonts, removes unreachable objects and serialises the document as a
 * full rewrite (no incremental update).
 */
export async function gcAndSave(doc: PDFDocument): Promise<Uint8Array> {
  await doc.flush();
  collectGarbage(doc.context);
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false });
}
