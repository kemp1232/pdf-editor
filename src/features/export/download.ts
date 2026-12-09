/**
 * Saves bytes as a file through a Blob, an object URL and a temporary `<a download>`.
 * Nothing leaves the browser; the object URL is revoked shortly after the click (the
 * browser has started the download by then).
 */
export const REVOKE_DELAY_MS = 1000;

export function downloadBytes(
  bytes: Uint8Array,
  fileName: string,
  doc: Document = document,
  revokeDelayMs = REVOKE_DELAY_MS,
): void {
  downloadFile(bytes, fileName, 'application/pdf', doc, revokeDelayMs);
}

/** Like downloadBytes, for any file type (images, ZIP archives). */
export function downloadFile(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string,
  doc: Document = document,
  revokeDelayMs = REVOKE_DELAY_MS,
): void {
  // Copy into a plain ArrayBuffer-backed array (the Blob keeps its own data).
  const blob = new Blob([new Uint8Array(bytes)], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const link = doc.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    link.style.display = 'none';
    doc.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
  }
}
