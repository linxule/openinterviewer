import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Button } from '@/components/ui';

describe('Button', () => {
  it('is a native button that keeps the type it is given', () => {
    render(
      <form>
        <Button type="submit" variant="primary">Save</Button>
        <Button>Cancel</Button>
      </form>
    );
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('button', { name: 'Cancel' }).tagName).toBe('BUTTON');
  });

  it('lets a caller class win over the variant (cn merge)', () => {
    render(<Button variant="primary" className="px-8">Delete</Button>);
    const classes = screen.getByRole('button', { name: 'Delete' }).className.split(/\s+/);
    expect(classes).toContain('px-8');
    expect(classes).not.toContain('px-4');
  });

  it('keeps focus on a pressed button while its request runs, says what is running, and sends nothing twice', async () => {
    let answer!: () => void;
    const save = vi.fn(() => new Promise<void>((resolve) => { answer = resolve; }));
    function Form() {
      const [busy, setBusy] = useState(false);
      return (
        <form onSubmit={async (event) => { event.preventDefault(); setBusy(true); await save(); setBusy(false); }}>
          <Button type="submit" variant="primary" pending={busy && 'Saving…'}>Save</Button>
        </form>
      );
    }
    render(<Form />);
    const button = screen.getByRole('button', { name: 'Save' });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveTextContent('Saving…');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    expect(button).toHaveTextContent('Save');
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).toHaveFocus();
  });

  it('renders variant="cell" as a compact tabular matrix button without resting underline', () => {
    render(
      <>
        <Button variant="cell" aria-pressed={false}>4</Button>
        <Button variant="cell" aria-pressed={true}>7</Button>
      </>
    );
    const unpressed = screen.getByRole('button', { name: '4' });
    const pressed = screen.getByRole('button', { name: '7' });
    expect(unpressed).toHaveAttribute('data-cell', '');
    expect(unpressed).toHaveAttribute('aria-pressed', 'false');
    expect(unpressed).toHaveClass('tabular-nums', 'font-semibold', 'text-ink-900', 'hover:underline');
    expect(unpressed).not.toHaveClass('text-action', 'underline');
    expect(pressed).toHaveAttribute('data-cell', '');
    expect(pressed).toHaveAttribute('aria-pressed', 'true');
  });
});
