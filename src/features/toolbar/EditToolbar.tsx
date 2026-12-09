import {
  Bold,
  CircleAlert,
  Italic,
  Minus,
  MousePointer2,
  Plus,
  TextCursorInput,
  Trash2,
  TriangleAlert,
  Type,
  WrapText,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Toggle, ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle';
import { Hint } from '@/components/ui/tooltip';
import type { DocumentSession } from '@/features/document/session';
import {
  applyFormatting,
  currentStyle,
  selectedTextOp,
  setWrap,
} from '@/features/editor/edit-commands';
import { clampFontSize, effectiveStyle, hexToRgb, rgbToHex } from '@/features/editor/edit-ops';
import { EDITOR_CHROME_ATTR } from '@/features/editor/InlineEditor';
import { measureText } from '@/features/editor/op-layout';
import type { TextStyle } from '@/lib/pdf/engine/types';
import { cn } from '@/lib/utils';
import {
  editorStore,
  selectEditingAvailability,
  useEditorStore,
  type Tool,
} from '@/stores/editor-store';

const FAMILIES: { value: TextStyle['family']; label: string }[] = [
  { value: 'original', label: 'Original' },
  { value: 'sans', label: 'Sans' },
  { value: 'serif', label: 'Serif' },
  { value: 'mono', label: 'Mono' },
];

const TOOLS: { value: Tool; label: string; title: string; icon: typeof Type }[] = [
  {
    value: 'select',
    label: 'Select',
    title: 'Select text (double-click to edit)',
    icon: MousePointer2,
  },
  { value: 'edit', label: 'Edit', title: 'Click text to edit it', icon: TextCursorInput },
  { value: 'add', label: 'Add text', title: 'Click the page to add text', icon: Type },
];

/** Keeps the inline editor focused when a toolbar button is pressed. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * Editing toolbar: tools, undo / redo, delete and text formatting. Formatting applies to
 * the open editor, the selected edited text, the selected original text (which becomes an
 * edit), or — with nothing selected — the style used for new text.
 */
export function EditToolbar({ session }: { session: DocumentSession | null }) {
  const editable = useEditorStore((s) => selectEditingAvailability(s).editable);
  const tool = useEditorStore((s) => s.tool);
  const hasSelection = useEditorStore((s) => s.selection !== null && s.draft === null);
  // Selected as a string so the snapshot is stable between renders.
  const styleJson = useEditorStore((s) => JSON.stringify(currentStyle(s)));
  const { style, hasOriginal, target } = useMemo(
    () => JSON.parse(styleJson) as ReturnType<typeof currentStyle>,
    [styleJson],
  );
  const wrapTarget = useEditorStore((s) => s.draft?.op ?? selectedTextOp(s));
  const disabled = !editable;

  const format = (patch: Partial<TextStyle>) => applyFormatting(editorStore, patch);

  const toggleWrap = async () => {
    const state = editorStore.getState();
    const op = state.draft?.op ?? selectedTextOp(state);
    if (!op) return;
    if (op.box) {
      setWrap(editorStore, !op.box.wrap, op.box.width);
      return;
    }
    // First wrap: the box starts at the text's current width.
    const base = state.draft?.base?.style ?? state.selection?.element?.base?.style ?? null;
    const effective = effectiveStyle(op, base);
    let width = effective.size * 10;
    const engine = session?.engine;
    if (engine && op.text !== '') {
      const measured = await measureText(engine, {
        pageIndex: op.pageIndex,
        spans: op.kind === 'replace' ? op.target : null,
        text: op.text,
        style: effective,
      }).catch(() => null);
      if (measured) width = measured.metrics.width;
    }
    setWrap(editorStore, true, width);
  };

  return (
    <div
      {...{ [EDITOR_CHROME_ATTR]: '' }}
      role="toolbar"
      aria-label="Editing"
      data-testid="edit-toolbar"
      className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-neutral-200 bg-white px-3"
    >
      <ToggleGroup
        type="single"
        value={tool}
        aria-label="Tool"
        disabled={disabled}
        onValueChange={(value) => {
          if (value) editorStore.getState().setTool(value as Tool);
        }}
      >
        {TOOLS.map(({ value, label, title, icon: Icon }) => (
          <Hint key={value} label={title} wrap>
            <ToggleGroupItem value={value} data-testid={`tool-${value}`} onMouseDown={keepFocus}>
              <Icon aria-hidden="true" /> {label}
            </ToggleGroupItem>
          </Hint>
        ))}
      </ToggleGroup>
      <Hint label="Delete selected text" shortcut="Delete">
        <Button
          variant="ghost"
          size="sm"
          data-testid="delete-selection"
          aria-label="Delete selected text"
          aria-keyshortcuts="Delete"
          disabled={disabled || !hasSelection}
          onClick={() => editorStore.getState().deleteSelection()}
        >
          <Trash2 aria-hidden="true" /> Delete
        </Button>
      </Hint>
      <Divider />
      <ToggleGroup
        type="single"
        value={style.family}
        aria-label="Font family"
        disabled={disabled}
        onValueChange={(value) => {
          if (value) format({ family: value as TextStyle['family'] });
        }}
      >
        {FAMILIES.map(({ value, label }) => (
          <Hint
            key={value}
            wrap
            label={
              value === 'original'
                ? 'Keep the original font when it can draw the text'
                : `Liberation ${label}`
            }
          >
            <ToggleGroupItem
              value={value}
              data-testid={`family-${value}`}
              disabled={value === 'original' && !hasOriginal}
              onMouseDown={keepFocus}
            >
              {label}
            </ToggleGroupItem>
          </Hint>
        ))}
      </ToggleGroup>
      <FontSizeControl
        key={`${target}:${style.size}`}
        size={style.size}
        disabled={disabled}
        onChange={(size) => format({ size })}
      />
      <Hint label="Bold" wrap>
        <Toggle
          data-testid="bold"
          aria-label="Bold"
          pressed={style.bold}
          disabled={disabled}
          onPressedChange={(bold) => format({ bold })}
          onMouseDown={keepFocus}
        >
          <Bold />
        </Toggle>
      </Hint>
      <Hint label="Italic" wrap>
        <Toggle
          data-testid="italic"
          aria-label="Italic"
          pressed={style.italic}
          disabled={disabled}
          onPressedChange={(italic) => format({ italic })}
          onMouseDown={keepFocus}
        >
          <Italic />
        </Toggle>
      </Hint>
      <ColorControl
        value={rgbToHex(style.color)}
        disabled={disabled}
        onChange={(hex) => {
          const color = hexToRgb(hex);
          if (color) format({ color });
        }}
      />
      <Hint label="Wrap text within the box width" wrap>
        <Toggle
          data-testid="wrap"
          aria-label="Wrap text in its box"
          pressed={wrapTarget?.box?.wrap ?? false}
          disabled={disabled || !wrapTarget}
          onPressedChange={() => void toggleWrap()}
          onMouseDown={keepFocus}
        >
          <WrapText /> Wrap
        </Toggle>
      </Hint>
    </div>
  );
}

function Divider() {
  return <div className="mx-1 h-5 w-px shrink-0 bg-neutral-200" aria-hidden="true" />;
}

function FontSizeControl({
  size,
  disabled,
  onChange,
}: {
  size: number;
  disabled: boolean;
  onChange: (size: number) => void;
}) {
  const [draft, setDraft] = useState(String(size));
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const value = Number.parseFloat(draft);
    if (!Number.isFinite(value) || value <= 0) {
      setDraft(String(size));
      return;
    }
    const next = clampFontSize(value);
    setDraft(String(next));
    if (next !== size) onChange(next);
  };
  const step = (delta: number) => onChange(clampFontSize(Math.round(size) + delta));

  return (
    <form onSubmit={submit} className="flex items-center" aria-label="Font size">
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label="Decrease font size"
        data-testid="font-size-decrease"
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => step(-1)}
      >
        <Minus />
      </Button>
      <Input
        aria-label="Font size in points"
        data-testid="font-size"
        inputMode="decimal"
        className="h-8 w-14 px-1 text-center tabular-nums"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9.]/g, ''))}
        onBlur={() => submit()}
      />
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label="Increase font size"
        data-testid="font-size-increase"
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={() => step(1)}
      >
        <Plus />
      </Button>
    </form>
  );
}

/** Colour input that applies the colour once it is picked (not on every drag step). */
function ColorControl({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (hex: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onNativeChange = () => latest.current(el.value);
    el.addEventListener('change', onNativeChange);
    return () => el.removeEventListener('change', onNativeChange);
  }, []);
  useEffect(() => {
    if (ref.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);

  return (
    <label
      className={cn(
        'flex h-8 items-center gap-1 rounded-md px-1.5 text-xs text-neutral-700 hover:bg-neutral-100',
        disabled && 'pointer-events-none opacity-40',
      )}
      title="Text colour"
    >
      <span className="sr-only">Text colour</span>
      <input
        ref={ref}
        type="color"
        data-testid="text-color"
        defaultValue={value}
        disabled={disabled}
        className="size-6 cursor-pointer rounded border border-neutral-300 bg-white p-0"
      />
    </label>
  );
}

/** Engine issues (errors and warnings) of the selected edit. */
export function EditIssues() {
  const opId = useEditorStore((s) => s.selection?.opId ?? s.draft?.committed?.id ?? null);
  const issues = useEditorStore((s) => (opId ? s.opIssues[opId] : undefined));
  if (!opId || !issues || issues.length === 0) return null;
  return (
    <ul
      data-testid="op-issues"
      className="flex shrink-0 flex-col gap-0.5 border-b border-neutral-200 bg-white px-4 py-1.5 text-xs"
    >
      {issues.map((issue, i) => (
        <li
          key={`${issue.code}-${i}`}
          data-testid="op-issue"
          data-code={issue.code}
          data-severity={issue.severity}
          className={cn(
            'flex items-start gap-1.5',
            issue.severity === 'error' ? 'text-red-700' : 'text-amber-800',
          )}
        >
          {issue.severity === 'error' ? (
            <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          ) : (
            <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          )}
          <span>
            {issue.severity === 'error' ? 'This edit cannot be applied: ' : ''}
            {issue.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
