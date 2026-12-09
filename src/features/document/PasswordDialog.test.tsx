// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasswordDialog } from './PasswordDialog';

afterEach(cleanup);

describe('PasswordDialog', () => {
  it('submits the typed password', () => {
    const onSubmit = vi.fn();
    render(
      <PasswordDialog
        prompt={{ id: 1, fileName: 'locked.pdf', reason: 'need' }}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('dialog').textContent).toContain('locked.pdf');
    const open = screen.getByRole('button', { name: 'Open' });
    expect((open as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test' } });
    fireEvent.click(open);
    expect(onSubmit).toHaveBeenCalledWith('test');
  });

  it('explains an incorrect password', () => {
    render(
      <PasswordDialog
        prompt={{ id: 2, fileName: 'locked.pdf', reason: 'incorrect' }}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('Incorrect password. Try again.');
  });

  it('cancels', () => {
    const onCancel = vi.fn();
    render(
      <PasswordDialog
        prompt={{ id: 3, fileName: 'locked.pdf', reason: 'need' }}
        onSubmit={vi.fn()}
        onCancel={onCancel}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('renders nothing without a prompt', () => {
    render(<PasswordDialog prompt={null} onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
