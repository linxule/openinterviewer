import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Empty, PersonLine, Register, RegisterRow, VersionLine } from '@/components/ui';

describe('the lines', () => {
  it('says who saved a version, or that the upgrade wrote it', () => {
    const { rerender } = render(
      <VersionLine version={5} by="Ana Silva" at={Date.UTC(2026, 11, 2, 14, 2)}>
        3 in progress on version 4
      </VersionLine>
    );
    expect(screen.getByText(/Version 5/).parentElement).toHaveTextContent(
      /^Version 5 · saved by Ana Silva, .+ · 3 in progress on version 4$/
    );
    rerender(<VersionLine version={1} by="upgrade" at={Date.UTC(2026, 11, 2)} />);
    expect(screen.getByText(/Version 1/).parentElement).toHaveTextContent(/^Version 1 · written by the upgrade to 6\.0, /);
  });

  it('names a role by what it lets the person do', () => {
    render(
      <ul>
        <PersonLine name="Ben Okafor" email="ben@uni.edu" role="write" />
        <PersonLine name={null} email="dana@uni.edu" role="read" />
      </ul>
    );
    const [ben, dana] = screen.getAllByRole('listitem');
    expect(ben).toHaveTextContent('Ben Okafor');
    expect(ben).toHaveTextContent('Can edit');
    expect(dana).toHaveTextContent('dana@uni.edu');
    expect(dana).toHaveTextContent('Can read');
  });

  it('makes each register row one link with its facts', () => {
    render(
      <Register label="Latest interviews">
        <RegisterRow href="/studies/s1/interviews/12" title="Interview 12" facts={['2 Dec', 'Complete']} />
      </Register>
    );
    const list = screen.getByRole('list', { name: 'Latest interviews' });
    const link = within(list).getByRole('link');
    expect(link).toHaveAttribute('href', '/studies/s1/interviews/12');
    expect(link).toHaveTextContent('Interview 12');
    expect(link).toHaveTextContent('2 Dec · Complete');
  });

  it('names the people who have marked an interview, inside its row’s link', () => {
    render(
      <Register label="Latest interviews">
        <RegisterRow href="/i/38" title="Interview 38" markedBy={['Ana Silva', 'Ben Okafor']} facts={['1 Dec']} />
        <RegisterRow href="/i/41" title="Interview 41" facts={['2 Dec']} />
      </Register>
    );
    const [read, unread] = screen.getAllByRole('link');
    expect(read).toHaveTextContent('Interview 38Marked by Ana Silva, Ben Okafor1 Dec');
    expect(within(read).getByText('Ana Silva')).toHaveClass('mark-name');
    expect(unread).not.toHaveTextContent('Marked by');
    expect(unread.querySelector('.mark-name')).toBeNull();
  });

  it('says an empty state as a sentence with its one action', () => {
    render(<Empty action={<a href="/new">New study</a>}>No studies yet.</Empty>);
    expect(screen.getByText('No studies yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New study' })).toBeInTheDocument();
  });
});
