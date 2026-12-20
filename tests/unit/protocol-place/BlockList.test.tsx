import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BlockList } from '@/components/protocol/BlockList';
import { ConsentSection, GuideSection } from '@/components/protocol/sections';
import { Announcer, useFocusNext } from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { Protocol } from '@/lib/protocol/types';
import { makeProtocol } from '../../fixtures/protocol';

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

  it('hands focus synchronously to the section add button when transferring the sole remaining item in GuideSection or ConsentSection', () => {
    function TransferHarness() {
      const [draft, setDraft] = useState<Protocol>(() =>
        makeProtocol({
          guide: [{ id: 'q-sole', kind: 'question', text: 'Sole guide question?', probes: [] }],
          consent: {
            label: { en: 'Consent' },
            blocks: [{ text: { en: 'Sole consent block.' } }],
            acceptLabel: { en: 'I consent' },
          },
        }),
      );
      const [consentLang, setConsentLang] = useState<InterviewLanguage>('en');
      const change = (fn: (prev: Protocol) => Protocol) => setDraft((prev) => fn(prev));
      return (
        <Announcer>
          <GuideSection draft={draft} change={change} canEdit consentLanguage={consentLang} />
          <ConsentSection
            draft={draft}
            change={change}
            canEdit
            language={consentLang}
            setLanguage={setConsentLang}
          />
        </Announcer>
      );
    }

    render(<TransferHarness />);

    // Transfer sole guide item -> focus moves synchronously to "+ Add question", never dropping to document.body.
    const guideInput = screen.getByDisplayValue('Sole guide question?');
    fireEvent.focus(guideInput);
    fireEvent.click(screen.getByRole('button', { name: 'Move to the consent page, guide item 1' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Add question' }));

    // Now consent has 2 blocks; transfer both to guide and confirm transferring the last one focuses "+ Add clause".
    const consent1 = screen.getByDisplayValue('Sole consent block.');
    fireEvent.focus(consent1);
    fireEvent.click(screen.getByRole('button', { name: 'Move to the guide, consent block 1' }));
    const remainingConsent = screen.getByDisplayValue('Sole guide question?');
    expect(document.activeElement).toBe(remainingConsent);

    fireEvent.click(screen.getByRole('button', { name: 'Move to the guide, consent block 1' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '+ Add clause' }));
  });

  it('invokes onEmptyFocus synchronously when transferring the last item from a standalone BlockList', () => {
    function EmptyTransferHarness() {
      const [items, setItems] = useState(['Only item']);
      const fallbackRef = useRef<HTMLButtonElement>(null);
      const focusFallback = useFocusNext<true>(() => fallbackRef.current);
      return (
        <Announcer>
          <BlockList
            name="single"
            label="Single"
            items={items}
            onChange={setItems}
            canEdit
            describe={(_item, idx) => `item ${idx + 1}`}
            renderView={(item) => <span>{item}</span>}
            renderEditor={({ item, update }) => (
              <input aria-label="Only input" value={item} onChange={(e) => update(e.target.value)} />
            )}
            transfer={{
              label: 'Send away',
              onTransfer: (idx) => setItems((prev) => prev.filter((_, i) => i !== idx)),
            }}
            onEmptyFocus={() => focusFallback(true)}
          />
          <button ref={fallbackRef} type="button">
            Add item
          </button>
        </Announcer>
      );
    }

    render(<EmptyTransferHarness />);
    fireEvent.focus(screen.getByLabelText('Only input'));
    fireEvent.click(screen.getByRole('button', { name: 'Send away, item 1' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add item' }));
  });
});
