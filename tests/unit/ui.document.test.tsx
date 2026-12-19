import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Changes, ChoiceList, Section } from '@/components/ui';

describe('Section', () => {
  function Folded() {
    const [open, setOpen] = useState(false);
    return (
      <Section id="settings" title="Settings" fold={{ open, onToggle: () => setOpen(!open), summary: 'English and French · Gemini 4 Neon' }}>
        <p>The settings themselves</p>
      </Section>
    );
  }

  it('is a region named by its h2; folded, it says what it holds and opens in place', () => {
    render(<Folded />);
    const section = screen.getByRole('region', { name: 'Settings' });
    expect(within(section).getByRole('heading', { level: 2, name: 'Settings' })).toBeInTheDocument();
    expect(section).toHaveTextContent('English and French · Gemini 4 Neon');
    expect(screen.queryByText('The settings themselves')).not.toBeInTheDocument();

    const toggle = within(section).getByRole('button', { name: 'Show Settings' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(within(section).getByRole('button', { name: 'Hide Settings' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('The settings themselves')).toBeInTheDocument();
    expect(section).not.toHaveTextContent('Gemini 4 Neon');
  });

  it('renders an h3 heading when nested inside another section via level="h3"', () => {
    render(
      <Section id="snapshot" title="Passages this comparison read" level="h3">
        <p>Snapshot rows</p>
      </Section>
    );
    const section = screen.getByRole('region', { name: 'Passages this comparison read' });
    expect(within(section).getByRole('heading', { level: 3, name: 'Passages this comparison read' })).toBeInTheDocument();
  });
});

describe('ChoiceList', () => {
  it('is one radio group across named groups, each option with its description', () => {
    const onChange = vi.fn();
    render(
      <ChoiceList
        legend="Interviewer model"
        value="neon"
        onChange={onChange}
        groups={[
          { label: 'Google Gemini', options: [{ value: 'neon', label: 'Gemini 4 Neon', description: 'Balanced capability and speed' }] },
          { label: 'Anthropic Claude', options: [{ value: 'sonnet', label: 'Claude Sonnet 5.5', description: 'Balanced capability and speed' }] },
        ]}
      />
    );
    const list = screen.getByRole('group', { name: 'Interviewer model' });
    expect(within(list).getByRole('group', { name: 'Anthropic Claude' })).toBeInTheDocument();
    expect(within(list).getByRole('radio', { name: /^Gemini 4 Neon/ })).toBeChecked();
    expect(within(list).getAllByRole('radio').map((radio) => radio.getAttribute('name'))).toEqual(
      Array(2).fill(within(list).getAllByRole('radio')[0].getAttribute('name'))
    );
    fireEvent.click(within(list).getByRole('radio', { name: /^Claude Sonnet 5\.5/ }));
    expect(onChange).toHaveBeenCalledWith('sonnet');
  });
});

describe('Changes', () => {
  it('shows both texts under their labels and marks only the words that differ, in words a screen reader hears', () => {
    render(
      <Changes
        before={{ label: 'Saved version (4)', text: 'You can skip any question. Recordings are not kept.' }}
        after={{ label: 'My draft', text: 'You can skip any question.' }}
      />
    );
    const removed = document.querySelectorAll('del');
    expect(removed).toHaveLength(1);
    expect(removed[0]).toHaveTextContent(/^removed: Recordings are not kept\.$/);
    expect(document.querySelectorAll('ins')).toHaveLength(0);
    expect(screen.getByText('Saved version (4)')).toBeInTheDocument();
    expect(screen.getByText('My draft')).toBeInTheDocument();
  });

  it('marks a changed phrase on both sides and leaves the shared words plain', () => {
    render(
      <Changes
        before={{ label: 'Saved version (4)', text: 'How did you first come to use an AI tool in a lesson?' }}
        after={{ label: 'My draft', text: 'When did an AI tool first come into one of your lessons?' }}
      />
    );
    const added = [...document.querySelectorAll('ins')].map((node) => node.textContent);
    expect(added.join('|')).toContain('added: When');
    expect(added.some((text) => text?.includes('AI tool'))).toBe(false);
  });
});
