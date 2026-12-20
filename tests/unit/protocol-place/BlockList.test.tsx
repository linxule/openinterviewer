import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BlockList } from '@/components/protocol/BlockList';
import { Announcer } from '@/components/ui';

function Harness({ initial, canEdit = true }: { initial: string[]; canEdit?: boolean }) {
  const [items, setItems] = useState(initial);
  return (
    <Announcer>
      <BlockList
        name="clauses"
        label="Clauses"
        items={items}
        onChange={setItems}
        canEdit={canEdit}
        describe={(_item, index) => `clause ${index + 1}`}
        renderView={(item) => <span>{item}</span>}
        renderEditor={({ item, index, update }) => (
          <label>
            {`Clause ${index + 1}`}
            <textarea value={item} onChange={(event) => update(event.target.value)} />
          </label>
        )}
      />
      <div data-testid="order">{items.join('|')}</div>
    </Announcer>
  );
}

const order = () => screen.getByTestId('order').textContent;
const live = () => screen.getByRole('status').textContent;

describe('BlockList', () => {
  it('renders every row directly editable in place with zero Done buttons and reveals controls only on the focused row', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    expect(screen.getAllByRole('textbox')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Move up/ })).toBeNull();

    const second = screen.getByRole('textbox', { name: 'Clause 2' });
    fireEvent.focus(second);
    expect(screen.getAllByRole('button', { name: /Move up/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Move up, clause 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move down, clause 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove, clause 2' })).toBeInTheDocument();

    // Moving focus to row 3 hides row 2's controls and reveals row 3's controls.
    const third = screen.getByRole('textbox', { name: 'Clause 3' });
    fireEvent.blur(second, { relatedTarget: third });
    fireEvent.focus(third);
    expect(screen.queryByRole('button', { name: 'Move up, clause 2' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move up, clause 3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Move down/ })).toBeNull();
  });

  it('moves a row by keyboard, keeps focus on it, and announces its new position', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    fireEvent.focus(screen.getByRole('textbox', { name: 'Clause 2' }));
    const up = screen.getByRole('button', { name: 'Move up, clause 2' });
    up.focus();
    fireEvent.click(up);
    expect(order()).toBe('Second|First|Third');
    expect(live()).toBe('Moved to position 1 of 3.');
    // At the top there is no "Move up"; focus lands synchronously on the moved row's input.
    expect(screen.queryByRole('button', { name: /Move up/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Clause 1' }));
    expect(screen.getByRole('textbox', { name: 'Clause 1' })).toHaveValue('Second');

    fireEvent.click(screen.getByRole('button', { name: 'Move down, clause 1' }));
    expect(order()).toBe('First|Second|Third');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move down, clause 2' }));
    expect(live()).toBe('Moved to position 2 of 3.');
  });

  it('removes a row, focuses the neighboring row synchronously, and restores it with Undo', () => {
    render(<Harness initial={['First', 'Second', 'Third']} />);
    fireEvent.focus(screen.getByRole('textbox', { name: 'Clause 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, clause 2' }));
    expect(order()).toBe('First|Third');
    expect(live()).toBe('Removed clause 2. Undo brings it back.');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Clause 2' }));
    expect(screen.getByRole('textbox', { name: 'Clause 2' })).toHaveValue('Third');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(order()).toBe('First|Second|Third');
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Clause 2' }));
    expect(screen.getByRole('textbox', { name: 'Clause 2' })).toHaveValue('Second');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('offers Undo only until the next edit', () => {
    render(<Harness initial={['First', 'Second']} />);
    fireEvent.focus(screen.getByRole('textbox', { name: 'Clause 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove, clause 1' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Clause 1' }), { target: { value: 'Second, edited' } });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('shows a reader the words with no controls (Law 6)', () => {
    render(<Harness initial={['First', 'Second']} canEdit={false} />);
    expect(screen.getByText('First')).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
