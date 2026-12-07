import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeChoice, PaperFrame, ResearcherScope } from '@/components/ui';

afterEach(() => localStorage.clear());

function scoped() {
  return render(
    <ResearcherScope>
      <ThemeChoice />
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
    const night = screen.getByRole('radio', { name: 'Night' });
    const paper = screen.getByRole('radio', { name: 'Paper' });
    expect(paper).toBeChecked();
    expect(scope).not.toHaveAttribute('data-theme', 'night');

    fireEvent.click(night);
    expect(night).toBeChecked();
    expect(scope).toHaveAttribute('data-theme', 'night');
    expect(localStorage.getItem('oi-theme')).toBe('night');
    expect(screen.getByRole('region', { name: 'What a participant reads' })).toHaveAttribute('data-theme', 'paper');
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    fireEvent.click(paper);
    expect(scope).toHaveAttribute('data-theme', 'paper');
    expect(localStorage.getItem('oi-theme')).toBe('paper');
  });

  it('starts in Night when this browser chose it', () => {
    localStorage.setItem('oi-theme', 'night');
    scoped();
    expect(screen.getByRole('radio', { name: 'Night' })).toBeChecked();
  });

  it('uses the controlled theme instead of stored Night and does not send a storage event', () => {
    localStorage.setItem('oi-theme', 'night');
    const onChange = vi.fn();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    const { container } = render(
      <ResearcherScope theme="paper"><ThemeChoice theme="paper" onChange={onChange} /></ResearcherScope>,
    );
    const night = screen.getByRole('radio', { name: 'Night' });
    expect(night).not.toBeChecked();
    expect(container.querySelector('[data-researcher-scope]')).toHaveAttribute('data-theme', 'paper');
    fireEvent.click(night);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('night');
    expect(night).not.toBeChecked();
    expect(dispatch).not.toHaveBeenCalled();
    expect(localStorage.getItem('oi-theme')).toBe('night');
  });
});
