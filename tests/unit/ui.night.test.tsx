import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightToggle, PaperFrame, ResearcherScope } from '@/components/ui';

afterEach(() => localStorage.clear());

function scoped() {
  return render(
    <ResearcherScope>
      <NightToggle />
      <PaperFrame label="What a participant reads">
        <p>Consent text</p>
      </PaperFrame>
    </ResearcherScope>
  );
}

describe('Night', () => {
  it('switches the researcher scope, remembers it in this browser, and keeps the participant frame on Paper', () => {
    const { container } = scoped();
    const scope = container.querySelector('[data-researcher-scope]') as HTMLElement;
    const toggle = screen.getByRole('button', { name: 'Night' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(scope).not.toHaveAttribute('data-theme', 'night');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(scope).toHaveAttribute('data-theme', 'night');
    expect(localStorage.getItem('oi-theme')).toBe('night');
    expect(screen.getByRole('region', { name: 'What a participant reads' })).toHaveAttribute('data-theme', 'paper');
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    fireEvent.click(toggle);
    expect(scope).toHaveAttribute('data-theme', 'paper');
    expect(localStorage.getItem('oi-theme')).toBe('paper');
  });

  it('starts in Night when this browser chose it', () => {
    localStorage.setItem('oi-theme', 'night');
    scoped();
    expect(screen.getByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('uses the controlled theme instead of stored Night and does not send a storage event', () => {
    localStorage.setItem('oi-theme', 'night');
    const onToggle = vi.fn();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const { container } = render(
      <ResearcherScope theme="paper"><NightToggle theme="paper" onToggle={onToggle} /></ResearcherScope>,
    );
    const toggle = screen.getByRole('button', { name: 'Night' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('[data-researcher-scope]')).toHaveAttribute('data-theme', 'paper');
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledOnce();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(dispatch).not.toHaveBeenCalled();
    expect(localStorage.getItem('oi-theme')).toBe('night');
  });
});
