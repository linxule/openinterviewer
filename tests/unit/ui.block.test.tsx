import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Block, BlockList, Button, EditRow } from '@/components/ui';

describe('BlockList and Block', () => {
  it('opens a row from the whole paragraph, and shows controls on the open row only', () => {
    const onOpen = vi.fn();
    render(
      <BlockList label="Consent page">
        <Block position={1} count={2} onOpen={onOpen}>Consentement à la recherche</Block>
        <Block position={2} count={2} onOpen={vi.fn()} open controls={<Button variant="text">Move up</Button>}>
          <textarea aria-label="Block text" defaultValue="Vous pouvez arrêter à tout moment." />
        </Block>
      </BlockList>
    );

    const list = screen.getByRole('list', { name: 'Consent page' });
    const first = within(list).getByRole('button', { name: /^Block 1 of 2,\s*Consentement à la recherche$/ });
    expect(first).toHaveAttribute('aria-expanded', 'false');
    const open = within(list).getByRole('group', { name: 'Block 2 of 2' });
    expect(within(open).getByRole('textbox', { name: 'Block text' })).toBeInTheDocument();
    expect(within(list).getAllByRole('button', { name: 'Move up' })).toHaveLength(1);

    fireEvent.click(first);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('is text only for a reader: no button, no control', () => {
    render(
      <BlockList label="Interview guide">
        <Block position={1} count={1}>Invite them to describe their situation.</Block>
      </BlockList>
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('listitem')).toHaveTextContent('Invite them to describe their situation.');
  });

  it('announces what happened to the list when it owns the status line', () => {
    const { rerender } = render(
      <BlockList label="Interview guide" status="">
        <Block position={1} count={1} onOpen={vi.fn()}>Opening</Block>
      </BlockList>
    );
    const status = screen.getByRole('status');
    rerender(
      <BlockList label="Interview guide" status="Moved to position 1 of 1.">
        <Block position={1} count={1} onOpen={vi.fn()}>Opening</Block>
      </BlockList>
    );
    expect(status).toHaveTextContent('Moved to position 1 of 1.');
  });

  it('opens a single EditRow from its closed button into a labelled group with controls', () => {
    const onOpen = vi.fn();
    const { rerender } = render(
      <EditRow label="Page label" open={false} onOpen={onOpen}>
        <span>Research consent</span>
      </EditRow>
    );
    const trigger = screen.getByRole('button', { name: 'Research consent' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(onOpen).toHaveBeenCalledOnce();

    rerender(
      <EditRow label="Page label" open={true} onOpen={onOpen} controls={<Button variant="text">Done</Button>}>
        <input aria-label="Page label" defaultValue="Research consent" />
      </EditRow>
    );
    const group = screen.getByRole('group', { name: 'Page label' });
    expect(within(group).getByRole('textbox', { name: 'Page label' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});
