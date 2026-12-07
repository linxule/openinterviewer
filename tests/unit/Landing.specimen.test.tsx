import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import Landing from '@/components/Landing';

describe('Landing', () => {
  it('leads with a participant’s words, named as fictional, before the tagline', () => {
    const { container } = render(<Landing />);

    const words = screen.getByRole('figure');
    expect(within(words).getByText(/forgotten which project it was for/i)).toBeInTheDocument();
    expect(words).toHaveTextContent(/a fictional participant in the scripted demo/i);
    const heading = screen.getByRole('heading', { level: 1, name: /follow the answer, not just the script/i });
    expect(words.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(screen.getByRole('link', { name: /try the scripted demo/i })).toHaveAttribute('href', '/demo');
    expect(screen.getByRole('link', { name: /run your own/i })).toHaveAttribute('href', '/self-host');
    expect(screen.getByRole('link', { name: /open studies/i })).toHaveAttribute('href', '/studies');

    // What the demo is, said before anyone opens it.
    expect(screen.getByRole('note')).toHaveTextContent(/no sign-in, no AI request and nothing is saved/i);

    expect(container.querySelectorAll('svg')).toHaveLength(0);
  });
});
