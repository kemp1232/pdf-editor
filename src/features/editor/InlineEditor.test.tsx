// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageViewport } from '@/lib/geometry/viewport';
import type { EngineDocument, FontPlan, GlyphSpan, PageInfo } from '@/lib/pdf/engine/types';
import { editorStore, initialEditorState, useEditorStore } from '@/stores/editor-store';
import { buildReplaceOp, type TextBase } from './edit-ops';
import { InlineEditor } from './InlineEditor';

const PAGE: PageInfo = {
  width: 612,
  height: 792,
  mediaBox: { x: 0, y: 0, width: 612, height: 792 },
  cropBox: { x: 0, y: 0, width: 612, height: 792 },
  rotate: 0,
};
const SPANS: GlyphSpan[] = [{ runId: 'p0:c:o3', start: 0, end: 13 }];
const BASE: TextBase = {
  origin: { x: 72, y: 700 },
  angle: 0,
  fontName: 'Helvetica',
  style: { family: 'original', bold: false, italic: false, size: 12, color: { r: 0, g: 0, b: 0 } },
};
const QUAD = [
  { x: 72, y: 698 },
  { x: 150, y: 698 },
  { x: 150, y: 710 },
  { x: 72, y: 710 },
] as const;

function fakeEngine(plan: (text: string) => FontPlan): EngineDocument {
  return {
    planFont: async (_p: number, _s: unknown, text: string) => plan(text),
  } as unknown as EngineDocument;
}

function Harness({ engine }: { engine: EngineDocument | null }) {
  const draft = useEditorStore((s) => s.draft);
  if (!draft) return <div data-testid="outside">outside</div>;
  return (
    <>
      <div data-testid="outside">outside</div>
      <InlineEditor
        draft={draft}
        quad={[...QUAD]}
        viewport={pageViewport(PAGE, 1)}
        zoom={1}
        engine={engine}
      />
    </>
  );
}

function open(engine: EngineDocument | null = null) {
  const state = editorStore.getState();
  state.documentLoaded({
    id: 'doc',
    fileName: 'a.pdf',
    fileSize: 1,
    pageCount: 1,
    pages: [{ width: 612, height: 792, rotate: 0 }],
    passwordProtected: false,
  });
  editorStore.getState().beginEdit({
    pageIndex: 0,
    unitId: 'p0:c:o3:l0',
    granularity: 'line',
    label: 'Line selected',
    element: { text: 'Editable line', spans: SPANS, base: BASE },
  });
  editorStore.getState().openDraft({
    pageIndex: 0,
    op: buildReplaceOp('op-1', 0, SPANS, 'Editable line'),
    committed: null,
    originalText: 'Editable line',
    base: BASE,
  });
  render(<Harness engine={engine} />);
  return screen.getByTestId('inline-editor-input') as HTMLTextAreaElement;
}

beforeEach(() => editorStore.setState(initialEditorState));
afterEach(cleanup);

describe('InlineEditor', () => {
  it('is prefilled, focused and styled like the text; Ctrl+Enter confirms one op', () => {
    const input = open();
    expect(input.value).toBe('Editable line');
    expect(document.activeElement).toBe(input);
    expect(input.style.fontSize).toBe('16px'); // 12pt at 100% = 16 CSS px
    expect(input.style.fontFamily).toContain('Liberation Sans');
    fireEvent.change(input, { target: { value: 'New\ntext' } });
    fireEvent.keyDown(input, { key: 'Enter' }); // a plain Enter is a line break
    expect(editorStore.getState().draft).not.toBeNull();
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(editorStore.getState().draft).toBeNull();
    expect(editorStore.getState().ops).toEqual([
      { kind: 'replace', id: 'op-1', pageIndex: 0, target: SPANS, text: 'New\ntext' },
    ]);
    expect(screen.queryByTestId('inline-editor')).toBeNull();
  });

  it('Escape cancels without an op and keeps the selection', () => {
    const input = open();
    fireEvent.change(input, { target: { value: 'Discarded' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(editorStore.getState()).toMatchObject({ draft: null, ops: [], mode: 'select' });
    expect(editorStore.getState().selection?.unitId).toBe('p0:c:o3:l0');
  });

  it('a click outside confirms; clicks inside the editor do not', () => {
    const input = open();
    fireEvent.change(input, { target: { value: 'Outside click' } });
    fireEvent.pointerDown(input);
    fireEvent.pointerDown(screen.getByTestId('editor-cancel'));
    expect(editorStore.getState().draft).not.toBeNull();
    fireEvent.pointerDown(screen.getByTestId('outside'));
    expect(editorStore.getState().ops.map((o) => o.kind)).toEqual(['replace']);
  });

  it('the Confirm button with unchanged text closes without an op', () => {
    open();
    fireEvent.click(screen.getByTestId('editor-confirm'));
    expect(editorStore.getState()).toMatchObject({ draft: null, ops: [] });
  });

  it('shows the fallback notice and blocks text that no font can draw', async () => {
    const input = open(
      fakeEngine((text) =>
        text.includes('漢')
          ? {
              source: 'fallback',
              fontLabel: 'Liberation Sans',
              fontKey: 'f',
              missing: ['漢'],
              notice: 'x',
            }
          : text.includes('ž')
            ? {
                source: 'fallback',
                fontLabel: 'Liberation Sans',
                fontKey: 'f',
                notice:
                  'The original font "Helvetica" has no glyphs for "ž", so Liberation Sans is used instead.',
              }
            : { source: 'original', fontLabel: 'Helvetica', fontKey: 'o' },
      ),
    );
    fireEvent.change(input, { target: { value: 'Text ž' } });
    expect((await screen.findByTestId('font-notice')).textContent).toContain('Liberation Sans');

    fireEvent.change(input, { target: { value: 'Text 漢' } });
    expect((await screen.findByTestId('editor-error')).textContent).toContain('漢');
    expect((screen.getByTestId('editor-confirm') as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    });
    expect(editorStore.getState().draft).not.toBeNull();
    expect(editorStore.getState().ops).toEqual([]);
  });
});
