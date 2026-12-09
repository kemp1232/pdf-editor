// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PDF_TO_CSS_UNITS } from '@/lib/geometry/viewport';
import type { Glyph, PageInfo, PageTextModel, TextRun, TextUnit } from '@/lib/pdf/engine/types';
import { editorStore, initialEditorState } from '@/stores/editor-store';
import { TextOverlay } from './TextOverlay';
import { useKeyboardShortcuts } from './use-selection-shortcuts';

const PAGE: PageInfo = {
  width: 612,
  height: 792,
  mediaBox: { x: 0, y: 0, width: 612, height: 792 },
  cropBox: { x: 0, y: 0, width: 612, height: 792 },
  rotate: 0,
};

function run(id: string, y: number, text: string, baseFont = 'Helvetica'): TextRun {
  const glyphs: Glyph[] = [...text].map((ch, i) => ({
    unicode: ch,
    code: new Uint8Array([ch.charCodeAt(0)]),
    quad: [
      { x: 72 + i * 6, y: y - 2 },
      { x: 78 + i * 6, y: y - 2 },
      { x: 78 + i * 6, y: y + 10 },
      { x: 72 + i * 6, y: y + 10 },
    ],
    origin: { x: 72 + i * 6, y },
    advance: 6,
    ref: { streamKey: 'c', opIndex: 0, operandIndex: 0, glyphIndex: i },
  }));
  return {
    id,
    pageIndex: 0,
    text,
    glyphs,
    bbox: { x: 72, y: y - 2, width: text.length * 6, height: 12 },
    baselineOrigin: { x: 72, y },
    angle: 0,
    font: { resourceName: 'F1', baseFont, kind: 'simple', embedded: false },
    fontSize: 12,
    fill: null,
    textMatrix: [1, 0, 0, 1, 72, y],
    ctm: [1, 0, 0, 1, 0, 0],
    renderMode: 0,
    editable: true,
  };
}

function line(r: TextRun, editable: TextUnit['editable'] = true): TextUnit {
  return {
    id: `${r.id}:l0`,
    kind: 'line',
    pageIndex: 0,
    text: r.text,
    bbox: r.bbox,
    spans: [{ runId: r.id, start: 0, end: r.glyphs.length }],
    editable,
  };
}

const TYPE3 = { code: 'TYPE3_FONT' as const, message: 'Type3 fonts cannot be edited.' };
const body = run('p0:c:o3', 700, 'Editable line');
const t3 = run('p0:c:o9', 600, 'ABC', 'Type3');
const MODEL: PageTextModel = {
  pageIndex: 0,
  runs: [body, t3],
  words: [],
  lines: [line(body), line(t3, TYPE3)],
  blocks: [],
  imageOnly: false,
  editable: true,
};

const S = PDF_TO_CSS_UNITS;
/** Client coordinates of a PDF point (overlay at the origin, zoom 1, no rotation). */
const at = (x: number, y: number) => ({ clientX: x * S, clientY: (792 - y) * S });

function Harness({ documentReason = null }: { documentReason?: string | null }) {
  useKeyboardShortcuts();
  return (
    <TextOverlay
      pageIndex={0}
      model={MODEL}
      pageInfo={PAGE}
      zoom={1}
      documentReason={documentReason}
    />
  );
}

function renderOverlay(documentReason: string | null = null) {
  render(<Harness documentReason={documentReason} />);
  const overlay = screen.getByTestId('text-overlay');
  overlay.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 612 * S, height: 792 * S, x: 0, y: 0 }) as DOMRect;
  return overlay;
}

beforeEach(() => editorStore.setState(initialEditorState));
afterEach(cleanup);

describe('TextOverlay', () => {
  it('highlights the unit under the pointer and selects it on click', () => {
    const overlay = renderOverlay();
    expect(overlay.dataset['unitCount']).toBe('2');
    fireEvent.pointerMove(overlay, at(80, 703));
    expect(screen.getByTestId('hover-box').dataset['unitId']).toBe('p0:c:o3:l0');
    fireEvent.click(overlay, at(80, 703));
    const box = screen.getByTestId('selection-box');
    expect(box.dataset['pdfBbox']).toBe('72,698,78,12');
    expect(parseFloat(box.style.left)).toBeCloseTo(72 * S, 2);
    expect(parseFloat(box.style.top)).toBeCloseTo((792 - 710) * S, 2);
    expect(parseFloat(box.style.width)).toBeCloseTo(78 * S, 2);
    expect(editorStore.getState().selection).toMatchObject({
      unitId: 'p0:c:o3:l0',
      granularity: 'line',
      label: 'Line selected · Helvetica 12pt',
    });
    fireEvent.pointerLeave(overlay);
    expect(screen.queryByTestId('hover-box')).toBeNull();
  });

  it('double-click selects and records the edit intent; Escape deselects', () => {
    const overlay = renderOverlay();
    fireEvent.doubleClick(overlay, at(80, 703));
    expect(editorStore.getState()).toMatchObject({
      mode: 'edit',
      editingTargetId: 'p0:c:o3:l0',
    });
    expect(screen.getByTestId('selection-box').dataset['editing']).toBe('true');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(editorStore.getState()).toMatchObject({ mode: 'select', selection: null });
    expect(screen.queryByTestId('selection-box')).toBeNull();
  });

  it('Escape typed in a text field does not deselect', () => {
    const overlay = renderOverlay();
    fireEvent.click(overlay, at(80, 703));
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(editorStore.getState().selection).not.toBeNull();
    input.remove();
  });

  it('clicking empty space clears the selection', () => {
    const overlay = renderOverlay();
    fireEvent.click(overlay, at(80, 703));
    fireEvent.click(overlay, at(400, 100));
    expect(editorStore.getState().selection).toBeNull();
  });

  it('unsupported units get the blocked hover style and explain why on click', () => {
    const overlay = renderOverlay();
    fireEvent.pointerMove(overlay, at(75, 603));
    expect(screen.getByTestId('hover-box').dataset['editable']).toBe('false');
    expect(overlay.className).toContain('cursor-not-allowed');
    fireEvent.doubleClick(overlay, at(75, 603));
    expect(editorStore.getState()).toMatchObject({ selection: null, mode: 'select' });
    expect(screen.getByTestId('unsupported-popover').textContent).toContain(TYPE3.message);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('unsupported-popover')).toBeNull();
  });

  it('a document that cannot be edited blocks every unit with the document reason', () => {
    const overlay = renderOverlay('This PDF is password protected.');
    fireEvent.click(overlay, at(80, 703));
    expect(editorStore.getState().selection).toBeNull();
    expect(editorStore.getState().notice).toMatchObject({
      unitId: 'p0:c:o3:l0',
      message: 'This PDF is password protected.',
    });
    fireEvent.click(overlay, at(400, 100));
    expect(editorStore.getState().notice).toMatchObject({ unitId: null });
  });
});
