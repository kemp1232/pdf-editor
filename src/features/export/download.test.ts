// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadBytes } from './download';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('downloadBytes', () => {
  it('clicks a temporary <a download> for a PDF blob and revokes the object URL afterwards', async () => {
    vi.useFakeTimers();
    const blobs: Blob[] = [];
    const create = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:test/1';
    });
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const clicks: { href: string; download: string; attached: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push({ href: this.href, download: this.download, attached: this.isConnected });
    });

    downloadBytes(Uint8Array.from([1, 2, 3]), 'report-edited.pdf', document, 50);

    expect(clicks).toEqual([
      { href: 'blob:test/1', download: 'report-edited.pdf', attached: true },
    ]);
    expect(document.querySelectorAll('a')).toHaveLength(0);
    expect(blobs[0]?.type).toBe('application/pdf');
    const blob = blobs[0];
    if (!blob) throw new Error('no blob');
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([1, 2, 3]);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50);
    expect(revoke).toHaveBeenCalledWith('blob:test/1');
  });
});
