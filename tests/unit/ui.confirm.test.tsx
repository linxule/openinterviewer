import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmInPlace } from '@/components/ui';

function confirmEnd(onConfirm = vi.fn()) {
  render(
    <ConfirmInPlace
      trigger="End all interviews now"
      question="End 3 interviews in progress now?"
      confirm="End them now"
      cancel="Keep them going"
      onConfirm={onConfirm}
    >
      2 will be deleted and 1 kept as unfinished, as each version says.
    </ConfirmInPlace>
  );
  return onConfirm;
}

describe('ConfirmInPlace', () => {
  it('opens in place with the consequence in words, and returns focus when kept', () => {
    const onConfirm = confirmEnd();
    fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
    const group = screen.getByRole('group', { name: 'End 3 interviews in progress now?' });
    expect(group).toHaveTextContent('2 will be deleted and 1 kept as unfinished');
    expect(screen.getByText('End 3 interviews in progress now?')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Keep them going' }));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End all interviews now' })).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('closes on Escape and acts only on the confirm button', () => {
    const onConfirm = confirmEnd();
    fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
    fireEvent.keyDown(screen.getByRole('group'), { key: 'Escape' });
    expect(screen.queryByRole('group')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'End all interviews now' }));
    fireEvent.click(screen.getByRole('button', { name: 'End them now' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
