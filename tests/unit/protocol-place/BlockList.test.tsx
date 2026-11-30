import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { BlockList } from '@/components/protocol/BlockList';
import { Announcer } from '@/components/protocol/Announcer';

function Harness({ initial, canEdit = true }: { initial: string[]; canEdit?: boolean }) {
  const [items, setItems] = useState(initial);
  const [active, setActive] = useState<number | null>(null);
  return (
    <Announcer>
      <BlockList
        name="clauses"
        label="Clauses"
        items={items}
        onChange={setItems}
        canEdit={canEdit}
        active={active}
        onActive={setActive}
        describe={(_item, index) => `clause ${index + 1}`}
        renderView={(item) => <span>{item}</span>}
        renderEditor={({ item, update }) => (
          <label>Clause text<textarea value={item} onChange={(event) => update(event.target.value)} /></label>
        )}
      />
      <div data-testid="order">{items.join('|')}</div>
    </Announcer>
  );
}

const order = () => screen.getByTestId('order').textContent;
const live = () => screen.getByRole('status').textContent;

describe('BlockList', () => {
  it('opens one row at a time, with its controls only', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    expect(screen.queryByRole('button', { name: /Move up/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    expect(screen.getAllByRole('button', { name: /Move up/ })).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Clause text' }));
  });

  it('moves a row by keyboard, keeps focus on it and announces its new position', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    const up = screen.getByRole('button', { name: 'Move up, clause 2' });
    up.focus();
    fireEvent.click(up);
    expect(order()).toBe('Second|First|Third');
    expect(live()).toBe('Moved to position 1 of 3.');
    // At the top there is no "Move up"; focus lands on the moved row itself.
    expect(screen.queryByRole('button', { name: /Move up/ })).toBeNull();
    const row = within(document.activeElement!.closest('li')!);
    expect(row.getByRole('textbox')).toHaveValue('Second');

    fireEvent.click(screen.getByRole('button', { name: 'Move down, clause 1' }));
    expect(order()).toBe('First|Second|Third');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move down, clause 2' }));
    expect(live()).toBe('Moved to position 2 of 3.');
  });

  it('removes a row and puts it back where it was with Undo', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, clause 2' }));
    expect(order()).toBe('First|Third');
    expect(live()).toBe('Removed clause 2. Undo brings it back.');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Third/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(order()).toBe('First|Second|Third');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Second/ }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('offers Undo only until the next edit', () => {
    render(<Harness initial={['First', 'Second']} />);
    fireEvent.click(screen.getByRole('button', { name: /First/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, clause 1' }));
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Second, edited' } });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('shows a reader the words with no controls', () => {
    render(<Harness initial={['First', 'Second']} canEdit={false} />);
    expect(screen.getByText('First')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
