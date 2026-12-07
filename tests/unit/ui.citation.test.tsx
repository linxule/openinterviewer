import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Citation } from '@/components/ui';

describe('Citation', () => {
  it('unfolds in document flow (not a floating overlay), with an accessible name, and closes on Escape', () => {
    render(<Citation label="t.4" words="It was confusing at first." where="Interview 3 · turn 4" />);

    const trigger = screen.getByRole('button', { name: 't.4' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const region = screen.getByRole('region', { name: 't.4' });
    expect(region).toBeInTheDocument();
    expect(region).toHaveTextContent('It was confusing at first.');
    expect(trigger.getAttribute('aria-controls')).toBe(region.id);
    expect(region.getAttribute('aria-labelledby')).toBe(trigger.id);

    // Footnote grammar, not tooltip grammar: no floating-overlay positioning.
    expect(region.className).not.toMatch(/\babsolute\b/);
    expect(region.className).not.toMatch(/\btop-full\b/);
    expect(region.className).not.toMatch(/\bz-10\b/);
    expect(region.className).toContain('block');

    // Located words hang the study's quote, as a transcript turn does; they carry no typed marks.
    const words = screen.getByText('It was confusing at first.');
    expect(words).toHaveClass('quote-hang');
    expect(region).toHaveTextContent('Interview 3 · turn 4');

    fireEvent.keyDown(region, { key: 'Escape' });

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('says who spoke each part, so a screen reader hears the question and the words apart', () => {
    render(<Citation label="t.4" question="How did it start?" words="It was confusing at first." where="Interview 3 · turn 4" open />);
    expect(screen.getByRole('region', { name: 't.4' }).textContent)
      .toBe('Interviewer: How did it start?Participant: It was confusing at first.Interview 3 · turn 4');
  });
});
