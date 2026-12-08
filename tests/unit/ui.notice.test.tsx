import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button, Notice } from '@/components/ui';

describe('Notice', () => {
  it('says its sentence, then offers what the person can do about it', () => {
    render(
      <Notice live actions={<Button>Show me</Button>}>
        Add French text for 2 blocks, or stop offering French.
      </Notice>
    );
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent(/^Add French text for 2 blocks, or stop offering French\.Show me$/);
    expect(screen.getByRole('button', { name: 'Show me' })).toBeInTheDocument();
  });

  it('is spoken as an alert only when live and failed, and is never live unless asked', () => {
    const { rerender } = render(<Notice tone="error" live>The link could not be opened.</Notice>);
    expect(screen.getByRole('alert')).toHaveTextContent('The link could not be opened.');
    rerender(<Notice tone="error">The link could not be opened.</Notice>);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
