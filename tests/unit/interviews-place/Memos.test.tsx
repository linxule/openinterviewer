import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Memos } from '@/components/memos/Memos';
import type { MemosPort } from '@/components/interviews/port';
import { Announcer } from '@/components/protocol/Announcer';
import type { Person } from '@/lib/people/types';
import { MAX_MEMO_CHARS, type MemoTarget } from '@/lib/reading/types';
import { ANA, BEN, DANA, STUDIES, STUDY_ID } from '@/app/dev/interviews/fixtures';
import { memoryPort, type MemoryStudy } from '@/app/dev/interviews/memoryPort';

const ON_PASSAGE: MemoTarget = { kind: 'passage', passageId: 'passage-ana-1' };
const TITLE = 'Memos on this passage';

function open(me: Person, role: 'read' | 'write' | 'owner', wrap: (port: MemosPort, study: MemoryStudy) => MemosPort = (port) => port, target = ON_PASSAGE) {
  const study = STUDIES.day60();
  // Ben has written on the passage Ana already wrote on.
  study.memos.push({ id: 'memo-ben-same', studyId: STUDY_ID, target: ON_PASSAGE, by: BEN.id, at: Date.UTC(2026, 10, 1), editedAt: null, text: 'She says it twice, yes.' });
  let clock = Date.UTC(2026, 11, 2);
  const port = wrap(memoryPort(study, { person: me, role }, () => (clock += 1000)), study);
  render(
    <Announcer>
      <Memos port={port} studyId={STUDY_ID} target={target} person={me} canWrite={role !== 'read'} layout={{ kind: 'section', id: 'memos', title: TITLE }} />
    </Announcer>,
  );
  return study;
}

const section = () => screen.findByRole('region', { name: TITLE });
const live = () => screen.getByRole('status').textContent;
const onPassage = (study: MemoryStudy) => study.memos.filter((memo) => memo.target.kind === 'passage' && memo.target.passageId === 'passage-ana-1');

describe('memos', () => {
  it('keeps two people’s memos on one passage, each under its author’s name, and lets only the author change theirs', async () => {
    open(ANA, 'owner');
    const memos = await section();
    expect(within(memos).getByText('She names the head of department twice; compare with interview 19.')).toBeInTheDocument();
    expect(within(memos).getByText('She says it twice, yes.')).toBeInTheDocument();
    expect(within(memos).getByText('Ana Silva')).toBeInTheDocument();
    expect(within(memos).getByText('Ben Okafor')).toBeInTheDocument();
    // Ana sees the controls of her own memo only.
    expect(within(memos).getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    expect(within(memos).getAllByRole('button', { name: 'Delete' })).toHaveLength(1);
  });

  it('shows a reader the memos and no box', async () => {
    open(DANA, 'read');
    const memos = await section();
    expect(within(memos).getByText('She says it twice, yes.')).toBeInTheDocument();
    expect(within(memos).queryByRole('button')).toBeNull();
    expect(within(memos).queryByRole('textbox')).toBeNull();
  });

  it('shows a reader nothing where nobody has written', async () => {
    const study = open(DANA, 'read', (port) => port, { kind: 'study' });
    await waitFor(() => expect(study.memos.length).toBeGreaterThan(0));
    expect(screen.queryByRole('region', { name: TITLE })).toBeNull();
  });

  it('adds a memo, stops at the length a memo can have, and returns focus to where the person was', async () => {
    const study = open(BEN, 'write');
    const memos = await section();
    fireEvent.click(within(memos).getByRole('button', { name: 'Add a memo' }));
    const box = within(memos).getByRole('textbox', { name: 'Memo' });
    expect(document.activeElement).toBe(box);
    expect(box).toHaveAttribute('maxlength', String(MAX_MEMO_CHARS));
    expect(within(memos).getByRole('button', { name: 'Save memo' })).toBeDisabled();
    fireEvent.change(box, { target: { value: '  Ask her about the rubric.  ' } });
    fireEvent.click(within(memos).getByRole('button', { name: 'Save memo' }));
    expect(await within(memos).findByText('Ask her about the rubric.', { selector: 'p' })).toBeInTheDocument();
    expect(live()).toBe('Memo saved.');
    expect(document.activeElement).toBe(within(memos).getByRole('button', { name: 'Add a memo' }));
    expect(onPassage(study).map((memo) => memo.by)).toEqual([ANA.id, BEN.id, BEN.id]);
  });

  it('edits the person’s own memo; when it changed elsewhere, shows it as it stands and keeps their words', async () => {
    const study = open(BEN, 'write');
    const memos = await section();
    fireEvent.click(within(memos).getByRole('button', { name: 'Edit' }));
    // The same memo is saved from another window first.
    await memoryPort(study, { person: BEN, role: 'write' }, () => Date.UTC(2026, 11, 3)).editMemo({
      memoId: 'memo-ben-same', text: 'She says it three times.', expectedAt: Date.UTC(2026, 10, 1),
    });
    fireEvent.change(within(memos).getByRole('textbox', { name: 'Memo' }), { target: { value: 'She says it twice, and means it.' } });
    fireEvent.click(within(memos).getByRole('button', { name: 'Save memo' }));
    expect(await within(memos).findByText(/^This memo was changed somewhere else while you were editing\./)).toBeInTheDocument();
    expect(within(memos).getByRole('textbox', { name: 'Memo' })).toHaveValue('She says it twice, and means it.');

    // The next save is against the memo as it now stands.
    fireEvent.click(within(memos).getByRole('button', { name: 'Save memo' }));
    expect(await within(memos).findByText('She says it twice, and means it.', { selector: 'p' })).toBeInTheDocument();
    expect(within(memos).getByText(/edited/)).toBeInTheDocument();
    expect(document.activeElement).toBe(within(memos).getByRole('button', { name: 'Edit' }));
  });

  it('deletes a memo only after saying what that does, in place', async () => {
    const study = open(BEN, 'write');
    const memos = await section();
    fireEvent.click(within(memos).getByRole('button', { name: 'Delete' }));
    expect(document.activeElement).toHaveTextContent('Delete this memo?');
    expect(within(memos).getByText('It is deleted for everyone in the project and cannot be brought back.')).toBeInTheDocument();
    fireEvent.click(within(memos).getByRole('button', { name: 'Keep it' }));
    expect(document.activeElement).toBe(within(memos).getByRole('button', { name: 'Delete' }));
    expect(onPassage(study)).toHaveLength(2);

    fireEvent.click(within(memos).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(memos).getByRole('button', { name: 'Delete memo' }));
    await waitFor(() => expect(within(memos).queryByText('She says it twice, yes.')).toBeNull());
    expect(live()).toBe('Memo deleted.');
    expect(onPassage(study).map((memo) => memo.by)).toEqual([ANA.id]);
  });

  it('checks a save that may or may not have been stored instead of saving twice', async () => {
    const study = open(BEN, 'write', (port) => ({
      ...port,
      addMemo: async (input) => { await port.addMemo(input); return { status: 'ambiguous' }; },
    }));
    const memos = await section();
    fireEvent.click(within(memos).getByRole('button', { name: 'Add a memo' }));
    fireEvent.change(within(memos).getByRole('textbox', { name: 'Memo' }), { target: { value: 'Once only.' } });
    fireEvent.click(within(memos).getByRole('button', { name: 'Save memo' }));
    expect(await within(memos).findByText(/^We couldn’t confirm whether that was saved\./)).toBeInTheDocument();
    fireEvent.click(within(memos).getByRole('button', { name: 'Check' }));
    expect(await within(memos).findByText('Once only.', { selector: 'p' })).toBeInTheDocument();
    expect(within(memos).queryByRole('textbox')).toBeNull();
    expect(onPassage(study).filter((memo) => memo.text === 'Once only.')).toHaveLength(1);
  });

  it('says in place when the store refuses, and keeps the words in the box', async () => {
    open(BEN, 'write', (port) => ({ ...port, addMemo: async () => ({ status: 'forbidden' }) }));
    const memos = await section();
    fireEvent.click(within(memos).getByRole('button', { name: 'Add a memo' }));
    fireEvent.change(within(memos).getByRole('textbox', { name: 'Memo' }), { target: { value: 'Not lost.' } });
    fireEvent.click(within(memos).getByRole('button', { name: 'Save memo' }));
    expect(await within(memos).findByText('Your role in this project does not let you write memos. Nothing was saved.')).toBeInTheDocument();
    expect(within(memos).getByRole('textbox', { name: 'Memo' })).toHaveValue('Not lost.');
  });
});
