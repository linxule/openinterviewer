import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Announcer, Button, Outcome, useOutcome } from '@/components/ui';

function Place() {
  const { said, say, ref } = useOutcome<{ words: string; failed?: boolean }>();
  return (
    <>
      <Button onClick={() => say({ words: 'Memo saved.' })}>Save</Button>
      <Button onClick={() => say({ words: 'The memo was not saved.', failed: true })}>Fail</Button>
      {said ? <Outcome ref={ref} failed={said.failed}>{said.words}</Outcome> : null}
    </>
  );
}

describe('Outcome', () => {
  it('takes focus in the commit that draws it and is said once, never also spoken by a live region', () => {
    render(<Announcer><Place /></Announcer>);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    const done = screen.getByText('Memo saved.');
    expect(done).toHaveFocus();
    expect(done.closest('[role=status],[role=alert],[aria-live]')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(done.querySelector('svg')).toBeNull();
  });

  it('draws a failure with the alert sign before its words, so it reads without colour', () => {
    render(<Place />);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Fail' })));
    const failed = screen.getByText('The memo was not saved.');
    expect(failed).toHaveFocus();
    expect(failed.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });
});
