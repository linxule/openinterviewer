import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmInPlace, LinkLine, LinkMade, Notice, PersonLine } from '@/components/ui';

describe('Row controls', () => {
  it('name a row’s action with the row, for a screen reader, and keep the short word for the eye', () => {
    render(
      <ul>
        <LinkLine
          name="Panel A"
          facts={['Made 20 Nov']}
          controls={<ConfirmInPlace trigger="Revoke" triggerVariant="text" question="Revoke Panel A?" confirm="Revoke Panel A" cancel="Keep it" onConfirm={vi.fn()}>Anyone opening it is turned away.</ConfirmInPlace>}
        />
        <PersonLine
          name="Ben Okafor"
          email="ben@uni.example"
          role="write"
          controls={<ConfirmInPlace trigger="Remove" triggerVariant="text" question="Remove Ben?" confirm="Remove Ben" cancel="Keep" onConfirm={vi.fn()}>Ben loses access to this project.</ConfirmInPlace>}
        />
      </ul>
    );
    expect(screen.getByRole('button', { name: 'Revoke Panel A' })).toHaveTextContent(/^Revoke$/);
    expect(screen.getByRole('button', { name: 'Remove Ben Okafor' })).toHaveTextContent(/^Remove$/);
  });
});

describe('ConfirmInPlace after confirming', () => {
  it('says the outcome where it was asked, and moves focus to it', async () => {
    render(<ConfirmInPlace trigger="End all interviews now" question="End 3?" confirm="End them now" cancel="Keep them going" onConfirm={() => 'Ended 3: 1 kept as unfinished, 2 deleted.'} defaultOpen>They end mid-conversation.</ConfirmInPlace>);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'End them now' }));
    });
    expect(screen.getByText('Ended 3: 1 kept as unfinished, 2 deleted.')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'End all interviews now' })).toBeInTheDocument();
  });

  it('moves focus to the row when the confirmed action took the trigger away', async () => {
    function Links() {
      const [revoked, setRevoked] = useState(false);
      return (
        <ul>
          <LinkLine
            name="Panel A"
            facts={[revoked ? 'Revoked 2 Dec' : 'no expiry']}
            controls={revoked ? undefined : (
              <ConfirmInPlace trigger="Revoke" triggerVariant="text" question="Revoke Panel A?" confirm="Revoke Panel A" cancel="Keep it" onConfirm={() => setRevoked(true)} defaultOpen>Anyone opening it is turned away.</ConfirmInPlace>
            )}
          />
        </ul>
      );
    }
    render(<Links />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Revoke Panel A' }));
    });
    await waitFor(() => expect(screen.getByRole('listitem')).toHaveFocus());
    expect(screen.getByRole('listitem')).toHaveTextContent('Revoked 2 Dec');
  });
});

describe('ConfirmInPlace when the place says the outcome', () => {
  it('leaves focus where the place put it', async () => {
    function Place() {
      const [said, setSaid] = useState<string | null>(null);
      const ref = useRef<HTMLParagraphElement>(null);
      useEffect(() => { if (said) ref.current?.focus(); }, [said]);
      return (
        <ul>
          {said ? <p ref={ref} tabIndex={-1}>{said}</p> : null}
          <LinkLine
            name="Panel A"
            facts={['no expiry']}
            controls={<ConfirmInPlace trigger="Revoke" triggerVariant="text" question="Revoke Panel A?" confirm="Revoke Panel A" cancel="Keep it" onConfirm={async () => { setSaid('That didn’t go through. Nothing was changed.'); }} defaultOpen>Anyone opening it is turned away.</ConfirmInPlace>}
          />
        </ul>
      );
    }
    render(<Place />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Revoke Panel A' }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('That didn’t go through. Nothing was changed.')).toHaveFocus();
  });
});

describe('LinkMade', () => {
  it('is said in place, never as a second notice, takes focus, and can be put away', () => {
    const onDismiss = vi.fn();
    render(
      <>
        <Notice role="status">Add French text for 2 blocks, or stop offering French.</Notice>
        <LinkMade name="Panel B" url="https://interviews.example/p/abc123" onDismiss={onDismiss} />
      </>
    );
    const made = screen.getByRole('group', { name: 'Copy this participant link now; its address won’t be shown again.' });
    expect(made).toHaveFocus();
    expect(made.className).not.toContain('bg-paper-2');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe('TextLink', () => {
  it('goes somewhere, in the words of a row action', async () => {
    const { TextLink } = await import('@/components/ui');
    render(<TextLink href="/studies/s1/interviews">All interviews</TextLink>);
    expect(screen.getByRole('link', { name: 'All interviews' })).toHaveAttribute('href', '/studies/s1/interviews');
  });
});

describe('ActionBar after an action', () => {
  it('puts focus on the sentence that says what happened, and says it once', async () => {
    const { ActionBar, Button } = await import('@/components/ui');
    function Bar() {
      const [outcome, setOutcome] = useState<string | null>(null);
      return (
        <ActionBar status="Changes to 1 block, not saved" outcome={outcome}>
          <Button onClick={() => setOutcome('Saved as version 2.')}>Save</Button>
        </ActionBar>
      );
    }
    render(<Bar />);
    expect(screen.getByRole('status')).toHaveTextContent('Changes to 1 block, not saved');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const said = screen.getByText('Saved as version 2.');
    expect(said).toHaveFocus();
    expect(said.closest('[role="status"], [aria-live]')).toBeNull();
    expect(screen.getByRole('status')).not.toHaveTextContent('Saved as version 2.');
  });

  it('keeps its own height clear of whatever takes focus, however many lines it wraps to, and only while it is shown', async () => {
    const { ActionBar } = await import('@/components/ui');
    let resized: (() => void) | null = null;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback; }
      observe() {}
      disconnect() {}
    });
    const { container, unmount } = render(<ActionBar status="Your browser could not keep a copy of these changes.">{null}</ActionBar>);
    const bar = container.querySelector<HTMLElement>('[data-action-bar]')!;
    const root = document.documentElement;
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 128 });
    act(() => resized?.());
    expect(root.style.getPropertyValue('--action-bar-height')).toBe('128px');
    unmount();
    expect(root.style.getPropertyValue('--action-bar-height')).toBe('');
    vi.unstubAllGlobals();
  });
});
