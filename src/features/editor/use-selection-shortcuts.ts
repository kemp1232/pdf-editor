import { useEffect, useRef } from 'react';
import { editorStore } from '@/stores/editor-store';
import { openEditorForSelection } from './edit-commands';

/** True for targets that handle their own keys (inputs, text areas, contentEditable). */
export function isTextInputTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isInDialog(target: EventTarget | null): boolean {
  return (
    typeof Element !== 'undefined' &&
    target instanceof Element &&
    target.closest('[role="dialog"], [role="alertdialog"]') !== null
  );
}

export type EditShortcut = 'escape' | 'delete' | 'edit' | 'undo' | 'redo';
export type AppShortcut = 'open' | 'export' | 'zoom-in' | 'zoom-out' | 'zoom-reset';
export type Shortcut = EditShortcut | AppShortcut;

type KeyInfo = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'target' | 'defaultPrevented'
>;

/** Ctrl/Cmd shortcuts that also replace a browser action (save page, open file, zoom). */
function appShortcut(event: KeyInfo): AppShortcut | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  switch (event.key.toLowerCase()) {
    case 'o':
      return event.shiftKey ? null : 'open';
    case 's':
      return event.shiftKey ? null : 'export';
    case '=':
    case '+':
      return 'zoom-in';
    case '-':
    case '_':
      return 'zoom-out';
    case '0':
      return event.shiftKey ? null : 'zoom-reset';
    default:
      return null;
  }
}

/**
 * The editing shortcut for a key event, or null. Keys typed into inputs, text areas,
 * contentEditable elements or dialogs are never treated as shortcuts, so typing (and the
 * native Ctrl+Z of a text field, e.g. the inline editor) is untouched.
 */
export function editShortcut(event: KeyInfo): EditShortcut | null {
  if (event.defaultPrevented || isTextInputTarget(event.target)) return null;
  if (isInDialog(event.target)) return null;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && !event.altKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    if (key === 'y' && !event.shiftKey) return 'redo';
    return null;
  }
  if (event.altKey || mod) return null;
  if (event.key === 'Escape') return 'escape';
  if (event.key === 'Delete' || event.key === 'Backspace') return 'delete';
  if (event.key === 'Enter') return 'edit';
  return null;
}

/** What the global handler does with a key: run a shortcut, only block the browser's default, or nothing. */
export type ShortcutResolution = { kind: 'run'; shortcut: Shortcut } | { kind: 'suppress' } | null;

/**
 * Resolves a key event for the global handler.
 * - App shortcuts (Ctrl+O open, Ctrl+S export, Ctrl+= / Ctrl++ / Ctrl+- / Ctrl+0 zoom)
 *   work everywhere, including text fields (they have no text-editing meaning there and
 *   would otherwise trigger the browser's save / open / page zoom). Inside a dialog they
 *   only block the browser action.
 * - Editing shortcuts follow `editShortcut` (never in text fields or dialogs).
 */
export function resolveShortcut(event: KeyInfo): ShortcutResolution {
  if (event.defaultPrevented) return null;
  const app = appShortcut(event);
  if (app) return isInDialog(event.target) ? { kind: 'suppress' } : { kind: 'run', shortcut: app };
  const edit = editShortcut(event);
  return edit ? { kind: 'run', shortcut: edit } : null;
}

export interface ShortcutHandlers {
  /** Ctrl+O: show the file picker. */
  onOpen?: () => void;
  /** Ctrl+S: export ("Download PDF"). */
  onExport?: () => void;
}

/**
 * The single global keyboard handler: Ctrl/Cmd+O open, Ctrl/Cmd+S export, Ctrl/Cmd+Z
 * undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo, Delete / Backspace delete the selection, Enter
 * edit the selection, Escape clear the selection, Ctrl/Cmd+= or + zoom in, Ctrl/Cmd+-
 * zoom out, Ctrl/Cmd+0 reset the zoom.
 */
export function useKeyboardShortcuts(handlers: ShortcutHandlers = {}): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const resolution = resolveShortcut(event);
      if (!resolution) return;
      if (resolution.kind === 'suppress') {
        event.preventDefault();
        return;
      }
      const state = editorStore.getState();
      const hasDocument = state.document !== null;
      switch (resolution.shortcut) {
        case 'open':
          event.preventDefault();
          latest.current.onOpen?.();
          return;
        case 'export':
          event.preventDefault();
          if (hasDocument) latest.current.onExport?.();
          return;
        case 'zoom-in':
          event.preventDefault();
          if (hasDocument) state.zoomIn();
          return;
        case 'zoom-out':
          event.preventDefault();
          if (hasDocument) state.zoomOut();
          return;
        case 'zoom-reset':
          event.preventDefault();
          if (hasDocument) state.resetZoom();
          return;
        case 'escape':
          // Escape inside the editor only closes it (InlineEditor); outside, it also
          // drops the selection.
          state.clearSelection();
          return;
        case 'delete':
          if (!state.selection || state.draft) return;
          event.preventDefault();
          state.deleteSelection();
          return;
        case 'edit':
          if (!state.selection || state.draft) return;
          if (openEditorForSelection(editorStore)) event.preventDefault();
          return;
        case 'undo':
          event.preventDefault();
          state.undo();
          return;
        case 'redo':
          event.preventDefault();
          state.redo();
          return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
