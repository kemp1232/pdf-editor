// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorStore, initialEditorState } from '@/stores/editor-store';
import { buildDeleteOp } from './edit-ops';
import { editShortcut, resolveShortcut, useKeyboardShortcuts } from './use-selection-shortcuts';

function key(
  keyName: string,
  target: EventTarget | null = document.body,
  mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {},
) {
  return {
    key: keyName,
    target,
    defaultPrevented: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('editShortcut', () => {
  it('maps keys on the page to editing actions', () => {
    expect(editShortcut(key('Delete'))).toBe('delete');
    expect(editShortcut(key('Backspace'))).toBe('delete');
    expect(editShortcut(key('Enter'))).toBe('edit');
    expect(editShortcut(key('Escape'))).toBe('escape');
    expect(editShortcut(key('z', document.body, { ctrlKey: true }))).toBe('undo');
    expect(editShortcut(key('Z', document.body, { metaKey: true, shiftKey: true }))).toBe('redo');
    expect(editShortcut(key('y', document.body, { ctrlKey: true }))).toBe('redo');
    expect(editShortcut(key('a'))).toBeNull();
    expect(editShortcut(key('Delete', document.body, { altKey: true }))).toBeNull();
  });

  it('never fires while typing in inputs, text areas, selects or contentEditable', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    // jsdom does not compute isContentEditable from the attribute.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    document.body.append(input, textarea, select, editable);
    for (const target of [input, textarea, select, editable]) {
      expect(editShortcut(key('Delete', target))).toBeNull();
      expect(editShortcut(key('Backspace', target))).toBeNull();
      expect(editShortcut(key('Enter', target))).toBeNull();
      expect(editShortcut(key('z', target, { ctrlKey: true }))).toBeNull();
    }
  });

  it('ignores keys inside dialogs and events already handled', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    dialog.append(button);
    document.body.append(dialog);
    expect(editShortcut(key('Delete', button))).toBeNull();
    expect(editShortcut({ ...key('Delete'), defaultPrevented: true })).toBeNull();
  });
});

describe('resolveShortcut', () => {
  const run = (shortcut: string) => ({ kind: 'run', shortcut });
  const ctrl = { ctrlKey: true };

  it('maps the app and editing shortcuts (Ctrl or Cmd)', () => {
    expect(resolveShortcut(key('o', document.body, ctrl))).toEqual(run('open'));
    expect(resolveShortcut(key('s', document.body, ctrl))).toEqual(run('export'));
    expect(resolveShortcut(key('S', document.body, { metaKey: true }))).toEqual(run('export'));
    expect(resolveShortcut(key('=', document.body, ctrl))).toEqual(run('zoom-in'));
    expect(resolveShortcut(key('+', document.body, { ctrlKey: true, shiftKey: true }))).toEqual(
      run('zoom-in'),
    );
    expect(resolveShortcut(key('-', document.body, ctrl))).toEqual(run('zoom-out'));
    expect(resolveShortcut(key('0', document.body, ctrl))).toEqual(run('zoom-reset'));
    expect(resolveShortcut(key('z', document.body, ctrl))).toEqual(run('undo'));
    expect(resolveShortcut(key('Z', document.body, { ctrlKey: true, shiftKey: true }))).toEqual(
      run('redo'),
    );
    expect(resolveShortcut(key('y', document.body, ctrl))).toEqual(run('redo'));
    expect(resolveShortcut(key('Delete'))).toEqual(run('delete'));
    expect(resolveShortcut(key('Escape'))).toEqual(run('escape'));
  });

  it('ignores plain letters, Alt combinations and unrelated Ctrl keys', () => {
    expect(resolveShortcut(key('s'))).toBeNull();
    expect(resolveShortcut(key('o'))).toBeNull();
    expect(resolveShortcut(key('s', document.body, { ctrlKey: true, altKey: true }))).toBeNull();
    expect(resolveShortcut(key('s', document.body, { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(resolveShortcut(key('a', document.body, ctrl))).toBeNull();
    expect(
      resolveShortcut({ ...key('s', document.body, ctrl), defaultPrevented: true }),
    ).toBeNull();
  });

  it('in text fields: native undo / redo / typing, but save, open and zoom still work', () => {
    const textarea = document.createElement('textarea');
    const input = document.createElement('input');
    document.body.append(textarea, input);
    for (const target of [textarea, input]) {
      expect(resolveShortcut(key('z', target, ctrl))).toBeNull();
      expect(resolveShortcut(key('z', target, { ctrlKey: true, shiftKey: true }))).toBeNull();
      expect(resolveShortcut(key('y', target, ctrl))).toBeNull();
      expect(resolveShortcut(key('Delete', target))).toBeNull();
      expect(resolveShortcut(key('Backspace', target))).toBeNull();
      expect(resolveShortcut(key('Escape', target))).toBeNull();
      expect(resolveShortcut(key('a', target))).toBeNull();
      expect(resolveShortcut(key('s', target, ctrl))).toEqual(run('export'));
      expect(resolveShortcut(key('=', target, ctrl))).toEqual(run('zoom-in'));
    }
  });

  it('in dialogs: app shortcuts only block the browser default, editing keys are ignored', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const input = document.createElement('input');
    dialog.append(input);
    document.body.append(dialog);
    expect(resolveShortcut(key('s', input, ctrl))).toEqual({ kind: 'suppress' });
    expect(resolveShortcut(key('o', dialog, ctrl))).toEqual({ kind: 'suppress' });
    expect(resolveShortcut(key('z', dialog, ctrl))).toBeNull();
    expect(resolveShortcut(key('Delete', dialog))).toBeNull();
  });
});

describe('useKeyboardShortcuts', () => {
  beforeEach(() => {
    editorStore.setState(initialEditorState);
    editorStore.getState().documentLoaded({
      id: 'doc',
      fileName: 'a.pdf',
      fileSize: 1,
      pageCount: 1,
      pages: [{ width: 612, height: 792, rotate: 0 }],
      passwordProtected: false,
    });
  });

  function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }

  it('runs the handlers and prevents the browser defaults', () => {
    const onOpen = vi.fn();
    const onExport = vi.fn();
    renderHook(() => useKeyboardShortcuts({ onOpen, onExport }));
    expect(press(document.body, { key: 's', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(press(document.body, { key: 'o', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);

    expect(press(document.body, { key: '=', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editorStore.getState().zoom).toBeGreaterThan(1);
    press(document.body, { key: '-', ctrlKey: true });
    press(document.body, { key: '-', ctrlKey: true });
    expect(editorStore.getState().zoom).toBeLessThan(1);
    expect(press(document.body, { key: '0', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editorStore.getState().zoom).toBe(1);
  });

  it('Ctrl+Z in a text area is left to it; outside, it undoes the last edit', () => {
    renderHook(() => useKeyboardShortcuts());
    editorStore
      .getState()
      .commitOps([buildDeleteOp('op-1', 0, [{ runId: 'r', start: 0, end: 1 }])]);
    const textarea = document.createElement('textarea');
    document.body.append(textarea);
    expect(press(textarea, { key: 'z', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(editorStore.getState().ops).toHaveLength(1);

    expect(press(document.body, { key: 'z', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(editorStore.getState().ops).toHaveLength(0);
    press(document.body, { key: 'y', ctrlKey: true });
    expect(editorStore.getState().ops).toHaveLength(1);
  });

  it('without a document, save and zoom do nothing (the browser action is still blocked)', () => {
    editorStore.setState(initialEditorState);
    const onExport = vi.fn();
    renderHook(() => useKeyboardShortcuts({ onExport }));
    expect(press(document.body, { key: 's', ctrlKey: true }).defaultPrevented).toBe(true);
    expect(onExport).not.toHaveBeenCalled();
    press(document.body, { key: '=', ctrlKey: true });
    expect(editorStore.getState().zoom).toBe(1);
  });
});
