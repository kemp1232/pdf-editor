import { Check, CircleAlert, Info, X } from 'lucide-react';
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import type { Quad } from '@/lib/geometry/matrix';
import { PDF_TO_CSS_UNITS, type ViewportGeometry } from '@/lib/geometry/viewport';
import type { EngineDocument } from '@/lib/pdf/engine/types';
import { editorStore, type EditDraft } from '@/stores/editor-store';
import { effectiveStyle } from './edit-ops';
import { textStyleCss } from './text-css';
import { unitCssBox } from './text-units';

/** Marks UI that belongs to the editor session (clicks there do not confirm the edit). */
export const EDITOR_CHROME_ATTR = 'data-editor-chrome';
export const PLAN_CHECK_DELAY_MS = 150;

export interface InlineEditorProps {
  draft: EditDraft;
  /** Where the text is (PDF user space): the editor's top-left corner and rotation. */
  quad: Quad;
  viewport: ViewportGeometry;
  zoom: number;
  /** Engine used to check the font plan while typing (null: no check). */
  engine: EngineDocument | null;
}

function quoteList(chars: string[]): string {
  return chars.map((c) => (c === ' ' ? 'space' : `'${c}'`)).join(', ');
}

/** Confirms the open editor; returns false when the draft is blocked. */
export function confirmEditor(): boolean {
  return editorStore.getState().commitDraft();
}

/**
 * Inline text editor over the page, styled like the planned font and rotated with the
 * text. Ctrl/Cmd+Enter, the Confirm button or a click outside confirm; Escape or Cancel
 * close it without changes; Enter inserts a line break.
 */
export function InlineEditor({ draft, quad, viewport, zoom, engine }: InlineEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const style = effectiveStyle(draft.op, draft.base?.style ?? null);
  const box = unitCssBox({ quad }, viewport);
  const cssScale = zoom * PDF_TO_CSS_UNITS;
  const wrapWidth = draft.op.box?.wrap ? draft.op.box.width * cssScale : null;
  const spans = draft.op.kind === 'replace' ? draft.op.target : null;
  const { text } = draft.op;
  const styleKey = JSON.stringify(style);

  // Focus and select the text when the editor opens.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, []);

  // A click anywhere outside the editor (and its toolbar) confirms the edit.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(`[${EDITOR_CHROME_ATTR}]`)) return;
      confirmEditor();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  // Font plan for the current text: substitution notice, or missing glyphs (blocks).
  useEffect(() => {
    if (!engine || text.replace(/\s/g, '') === '') {
      editorStore.getState().setDraftStatus({ error: null, notice: null });
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      const planStyle = JSON.parse(styleKey) as typeof style;
      engine.planFont(draft.pageIndex, spans, text, planStyle).then(
        (plan) => {
          if (!active) return;
          const missing = plan.missing ?? [];
          editorStore.getState().setDraftStatus({
            error:
              missing.length > 0
                ? `No available font can draw ${quoteList(missing)}. Remove ${missing.length === 1 ? 'it' : 'them'} to confirm.`
                : null,
            notice: plan.notice ?? null,
          });
        },
        () => undefined,
      );
    }, PLAN_CHECK_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [engine, draft.pageIndex, spans, text, styleKey]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      confirmEditor();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      editorStore.getState().cancelDraft();
    }
  };

  const textareaStyle: CSSProperties = {
    ...textStyleCss(style, draft.base?.fontName ?? null, cssScale),
    ...(wrapWidth !== null
      ? { width: wrapWidth, whiteSpace: 'pre-wrap' }
      : { minWidth: Math.max(box.width, 24), whiteSpace: 'pre' }),
    minHeight: style.size * cssScale * 1.2,
    // Grow with the content (Chromium); the fixed width above applies when wrapping.
    fieldSizing: 'content',
  } as CSSProperties;

  return (
    <div
      {...{ [EDITOR_CHROME_ATTR]: '' }}
      data-testid="inline-editor"
      data-op-id={draft.op.id}
      className="absolute z-20"
      style={{
        left: box.left,
        top: box.top,
        transform: box.rotation === 0 ? undefined : `rotate(${box.rotation}deg)`,
        transformOrigin: '0 0',
      }}
    >
      <textarea
        ref={ref}
        data-testid="inline-editor-input"
        aria-label="Edit text"
        spellCheck={false}
        rows={1}
        wrap={wrapWidth !== null ? 'soft' : 'off'}
        value={text}
        onChange={(e) => editorStore.getState().updateDraft({ text: e.target.value })}
        onKeyDown={onKeyDown}
        className="block resize-none overflow-hidden rounded-[2px] bg-white/95 p-0 shadow-[0_0_0_2px_rgb(245_158_11)] outline-none"
        style={textareaStyle}
      />
      <div className="mt-1.5 flex w-max max-w-[28rem] flex-col gap-1 rounded-md border border-neutral-200 bg-white p-1.5 text-xs text-neutral-700 shadow-lg">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            className="h-7"
            data-testid="editor-confirm"
            onClick={() => confirmEditor()}
            disabled={draft.error !== null}
            title="Confirm (Ctrl+Enter)"
          >
            <Check aria-hidden="true" /> Confirm
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7"
            data-testid="editor-cancel"
            onClick={() => editorStore.getState().cancelDraft()}
            title="Cancel (Escape)"
          >
            <X aria-hidden="true" /> Cancel
          </Button>
          <span className="px-1 text-neutral-500">
            Ctrl+Enter to confirm · Enter for a new line
          </span>
        </div>
        {draft.error && (
          <p
            data-testid="editor-error"
            role="alert"
            className="flex items-start gap-1 text-red-700"
          >
            <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            {draft.error}
          </p>
        )}
        {!draft.error && draft.notice && (
          <p data-testid="font-notice" className="flex items-start gap-1 text-amber-800">
            <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
            {draft.notice}
          </p>
        )}
      </div>
    </div>
  );
}
