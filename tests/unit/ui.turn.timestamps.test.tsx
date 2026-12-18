import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Transcript, Turn } from '@/components/ui';

const coordinate = (text: string) => screen.getByText(text);

describe('Turn in a recording', () => {
  it('sets the offset as a plain mono coordinate under the turn’s own, and as nothing to press', () => {
    render(
      <Turn speaker="participant" turnIndex={4} showCoordinate timestamp="14:32">Answer text</Turn>,
    );
    const turn = coordinate('t. 4');
    const offset = coordinate('14:32');
    expect(offset.tagName).toBe('SPAN');
    expect(offset.className).toContain('font-mono');
    // Stacked: the offset follows the turn's coordinate in the same column cell.
    expect(offset.parentElement).toBe(turn.parentElement);
    expect(turn.nextElementSibling).toBe(offset);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('makes the offset the action that plays from the turn, named for a screen reader, and says which one is playing', () => {
    const seek = vi.fn();
    const { rerender } = render(
      <Turn speaker="participant" turnIndex={4} showCoordinate timestamp="14:32" onSeekTimestamp={seek} seekLabel="Play from 14:32, turn 4" seeking={false}>
        Answer text
      </Turn>,
    );
    const play = screen.getByRole('button', { name: 'Play from 14:32, turn 4' });
    expect(play).toHaveTextContent('14:32');
    expect(play).toHaveAttribute('type', 'button');
    expect(play).toHaveAttribute('aria-pressed', 'false');
    // The turn's own coordinate stays words to read, not an action.
    expect(coordinate('t. 4').closest('button')).toBeNull();
    fireEvent.click(play);
    expect(seek).toHaveBeenCalledTimes(1);

    rerender(
      <Turn speaker="participant" turnIndex={4} showCoordinate timestamp="14:32" onSeekTimestamp={seek} seekLabel="Play from 14:32, turn 4" seeking>
        Answer text
      </Turn>,
    );
    expect(screen.getByRole('button', { name: 'Play from 14:32, turn 4' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('is named by its offset when no other label is given, and is a plain button when it is not a toggle', () => {
    render(<Turn speaker="interviewer" turnIndex={7} showCoordinate timestamp="1:04:32" onSeekTimestamp={() => {}}>What next?</Turn>);
    const play = screen.getByRole('button', { name: '1:04:32' });
    expect(play).not.toHaveAttribute('aria-pressed');
    expect(play.className).toContain('font-mono');
  });

  it('draws nothing for a turn with no place in the recording, and never in the participant’s live view', () => {
    const { rerender } = render(<Turn speaker="participant" turnIndex={4} showCoordinate timestamp={null}>Answer text</Turn>);
    expect(coordinate('t. 4').nextElementSibling).toBeNull();
    rerender(<Turn speaker="participant" turnIndex={4} timestamp="14:32" onSeekTimestamp={() => {}}>Answer text</Turn>);
    expect(screen.queryByText('14:32')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the turn’s words in their column inside a transcript, timed or not', () => {
    render(
      <Transcript>
        <Turn speaker="interviewer" turnIndex={3} showCoordinate timestamp="0:12" notes={null}>Question</Turn>
        <Turn speaker="participant" turnIndex={4} showCoordinate notes={null}>Answer</Turn>
      </Transcript>,
    );
    const [first, second] = screen.getAllByRole('listitem');
    // The coordinate cell, the words and the margin: the same three children with or without an offset.
    expect(first.children).toHaveLength(2);
    expect(second.children).toHaveLength(2);
    expect(first.children[1]).toHaveTextContent('Question');
    expect(second.children[1]).toHaveTextContent('Answer');
  });
});
