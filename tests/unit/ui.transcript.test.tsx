import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Code, Mark, MarkNote, MarkRail, Memo, Transcript, Turn } from '@/components/ui';

describe('Transcript, Mark and MarkNote', () => {
  it('reads each turn with its speaker and each mark with who made it', () => {
    render(
      <Transcript>
        <Turn speaker="interviewer" turnIndex={3} showCoordinate>
          How did you first use it?
        </Turn>
        <Turn
          speaker="participant"
          turnIndex={4}
          showCoordinate
          notes={
            <>
              <MarkNote by={{ kind: 'person', name: 'Ana Silva' }} code={<Code label="Origin of use" />} />
              <MarkNote by={{ kind: 'model' }} code={<Code label="Collegial route" proposed />} reason="Names a colleague." />
            </>
          }
        >
          It was <Mark by={{ kind: 'person', name: 'Ana Silva' }}>for marking essays</Mark>, and{' '}
          <Mark by={{ kind: 'model' }}>my colleague showed me</Mark>.
        </Turn>
      </Transcript>
    );

    const turns = within(screen.getByRole('list', { name: 'Transcript' })).getAllByRole('listitem');
    expect(turns[0]).toHaveTextContent(/^t\. 3Interviewer: How did you first use it\?/);
    expect(turns[1]).toHaveTextContent('Participant: It was Marked by Ana Silva: for marking essays');
    expect(turns[1]).toHaveTextContent('Suggested passage: my colleague showed me');
    expect(within(turns[1]).getByText('Ana Silva')).toBeInTheDocument();
    expect(within(turns[1]).getByText('Suggested')).toBeInTheDocument();
    expect(within(turns[1]).getByText('Collegial route')).toBeInTheDocument();
  });

  it('names the person who kept or removed a suggestion, and draws no mark once it is removed', () => {
    const { rerender } = render(
      <Mark by={{ kind: 'model', decision: { kind: 'kept', name: 'Ben Okafor' } }}>a phrase</Mark>
    );
    expect(screen.getByText(/Kept by Ben Okafor/)).toBeInTheDocument();
    rerender(<Mark by={{ kind: 'model', decision: { kind: 'removed', name: 'Ben Okafor' } }}>a phrase</Mark>);
    expect(document.querySelector('mark')).toBeNull();
    expect(screen.getByText('a phrase')).toBeInTheDocument();
  });

  it('never sets an unlocated quotation as someone’s words', () => {
    render(<MarkNote by={{ kind: 'model' }} unlocated="my colleague told me" />);
    const quote = screen.getByText('“my colleague told me”');
    expect(screen.getByText('Not found in the transcript')).toBeInTheDocument();
    expect(quote.closest('.font-serif')).toBeNull();
  });

  it('draws the 3-state reading edge with MarkRail', () => {
    const { rerender } = render(<MarkRail by={{ kind: 'person', name: 'Ana Silva' }} className="mt-2">Firm</MarkRail>);
    expect(screen.getByText('Firm')).toHaveClass('border-l-[6px]', 'border-evidence', 'pl-3', 'mt-2');

    rerender(<MarkRail by={{ kind: 'model' }}>Suggested</MarkRail>);
    expect(screen.getByText('Suggested')).toHaveClass('border-l-2', 'border-dashed', 'border-ink-900', 'pl-4');

    rerender(<MarkRail by={{ kind: 'model', decision: { kind: 'removed', name: 'Ana Silva' } }}>Removed</MarkRail>);
    expect(screen.getByText('Removed')).toHaveClass('border-l-2', 'border-ink-400', 'pl-4');
  });
});

describe('Memo', () => {
  it('gives the author and the date, and says when it was edited', () => {
    render(
      <Memo author="Ana Silva" at={Date.UTC(2026, 11, 3, 10)} editedAt={Date.UTC(2026, 11, 4, 10)}>
        Compare with interview 19.
      </Memo>
    );
    expect(screen.getByText('Ana Silva')).toBeInTheDocument();
    expect(screen.getByText('Compare with interview 19.')).toBeInTheDocument();
    expect(screen.getByText(/edited/)).toBeInTheDocument();
    expect(document.querySelector('time')).toHaveAttribute('datetime', '2026-12-03T10:00:00.000Z');
  });
});

describe('Turn speaker', () => {
  it('names the speaker in the page’s language inside a Transcript, and leaves a bare turn to its screen', () => {
    const { container } = render(
      <>
        <Transcript>
          <Turn speaker="participant" speakerLabel="Vous">J’enseigne la chimie.</Turn>
        </Transcript>
        <Turn speaker="interviewer">
          <span className="sr-only">Intervieweur : </span>Bonjour.
        </Turn>
      </>
    );
    expect(screen.getByRole('listitem')).toHaveTextContent(/^Vous: J’enseigne la chimie\.$/);
    expect(container.lastElementChild).toHaveTextContent(/^Intervieweur : Bonjour\.$/);
  });
});
