import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InterviewPage } from '@/components/interviews/InterviewPage';
import type { InterviewsPort } from '@/components/interviews/port';
import { positionsOf } from '@/lib/reading/positions';
import { ANA, BEN, ROLES, shellFor, STUDIES, type As, type StudyName } from '@/app/dev/interviews/fixtures';
import { memoryPort, type MemoryStudy } from '@/app/dev/interviews/memoryPort';
import { focusWhenDrawn } from '../../fixtures/focus';

const HREF = '/studies/study-classroom/interviews';

/** How often the page asked the shell to read the study again. */
let refreshed = 0;

async function open(studyName: StudyName, number: number, as: As = 'owner', wrap: (port: InterviewsPort, study: MemoryStudy) => InterviewsPort = (port) => port) {
  const study = STUDIES[studyName]();
  const port = wrap(memoryPort(study, { person: ROLES[as].me, role: ROLES[as].role }), study);
  refreshed = 0;
  render(<InterviewPage {...shellFor(study, as, number)} refresh={() => { refreshed += 1; }} port={port} href={HREF} number={number} />);
  await screen.findByRole('list', { name: 'Transcript' });
  // The passages and readings arrive after the transcript.
  await screen.findByRole('heading', { name: 'Reading' });
  return study;
}

const live = () => screen.getByRole('status').textContent;
/** Words shown on the page, apart from the copy the live region speaks. */
const shown = async (text: string | RegExp) => (await screen.findAllByText(text)).find((element) => element.getAttribute('role') !== 'status')!;
const words = (turn: number) => screen.getByRole('listbox', { name: `Words of turn ${turn}` });
const word = (turn: number, text: string, occurrence = 1) => within(words(turn)).getAllByRole('option', { name: text })[occurrence - 1];
const chosen = (turn: number) => within(words(turn)).getAllByRole('option', { selected: true }).map((option) => option.textContent!.trim()).join(' ');
const note = (name: RegExp) => screen.getByRole('group', { name });
const turnText = (study: MemoryStudy, number: number, turn: number) =>
  positionsOf(study.interviews.find((entry) => entry.item.number === number)!.transcript)[turn - 1].text;

function press(turn: number, key: string, shiftKey = false, times = 1) {
  for (let count = 0; count < times; count += 1) fireEvent.keyDown(words(turn), { key, shiftKey });
}

describe('the interview page', () => {
  it('marks part of an answer by keyboard with no reading, says the chosen words, then takes a new code and a memo', async () => {
    const study = await open('day10', 7);
    expect(screen.getByText('No reading yet.')).toBeInTheDocument();
    expect(study.readings).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 4' }));
    expect(document.activeElement).toBe(words(4));
    expect(screen.getByText('No words chosen yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark passage' })).toBeDisabled();

    // To the next sentence, then its first word to its last: "My mentor uses it for practice questions and handed me a set she’d made."
    press(4, 'ArrowDown');
    press(4, ' ');
    press(4, 'ArrowDown', true);
    expect(chosen(4)).toBe('My mentor uses it for practice questions and handed me a set she’d made.');
    // Back two words with Shift, as in any text.
    press(4, 'ArrowLeft', true, 2);
    expect(chosen(4)).toBe('My mentor uses it for practice questions and handed me a set');
    await waitFor(() => expect(live()).toBe('Chosen: “My mentor uses it for practice questions and handed me a set”'));

    // No code until one is chosen or typed; the codebook's codes are there to choose from.
    expect(screen.getByRole('radio', { name: 'No code' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Origin of use/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'A new code' }), { target: { value: 'Handed down' } });
    expect(screen.getByText('“Handed down” is not in the codebook yet. It is added with this passage.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'No code' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Mark passage' }));

    const marked = await screen.findByRole('group', { name: /^Passage in turn 4: “My mentor uses it/ });
    expect(document.activeElement).toBe(marked);
    expect(within(marked).getByText('Handed down')).toBeInTheDocument();
    expect(within(marked).getByText('Ana Silva')).toBeInTheDocument();
    expect(live()).toBe('Marked in turn 4, coded Handed down.');

    const text = turnText(study, 7, 4);
    const start = text.indexOf('My mentor');
    expect(study.passages).toEqual([expect.objectContaining({
      source: 'person', by: ANA.id, text: 'My mentor uses it for practice questions and handed me a set',
      span: { turn: 4, start, end: start + 'My mentor uses it for practice questions and handed me a set'.length },
    })]);
    expect(study.codebook.map((code) => code.label)).toContain('Handed down');
    // The study has a new version: the shell is asked to read it again, once.
    expect(refreshed).toBe(1);
    // Still no reading: nothing was asked of a model.
    expect(study.readings).toHaveLength(0);

    fireEvent.click(within(marked).getByRole('button', { name: 'Memo' }));
    expect(document.activeElement).toBe(await within(marked).findByRole('textbox', { name: 'Memo' }));
    fireEvent.change(within(marked).getByRole('textbox', { name: 'Memo' }), { target: { value: 'Compare with interview 3.' } });
    fireEvent.click(within(marked).getByRole('button', { name: 'Save memo' }));
    expect(await within(marked).findByText('Compare with interview 3.', { selector: 'p' })).toBeInTheDocument();
    expect(study.memos).toEqual([expect.objectContaining({ by: ANA.id, target: { kind: 'passage', passageId: study.passages[0].id } })]);
    // Focus lands on the sentence that says so, inside the note.
    expect(document.activeElement).toHaveTextContent('Memo saved.');
    expect(marked.contains(document.activeElement)).toBe(true);
  });

  it('moves focus to a new passage and to what a saved memo says in the change that draws them, never leaving it on the page', async () => {
    await open('day10', 7);
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 4' }));
    press(4, ' ');
    press(4, 'ArrowDown', true);
    const passage = () => document.querySelector<HTMLElement>('[data-passage]');
    expect(await focusWhenDrawn(() => passage() !== null, () => fireEvent.click(screen.getByRole('button', { name: 'Mark passage' })))).toBe(passage());

    const marked = passage()!;
    fireEvent.click(within(marked).getByRole('button', { name: 'Memo' }));
    fireEvent.change(await within(marked).findByRole('textbox', { name: 'Memo' }), { target: { value: 'Compare with interview 3.' } });
    const saved = () => within(marked).queryByText('Compare with interview 3.', { selector: 'p' }) !== null;
    expect(await focusWhenDrawn(saved, () => fireEvent.click(within(marked).getByRole('button', { name: 'Save memo' }))))
      .toHaveTextContent('Memo saved.');
  });

  it('takes words selected with a pointer in the transcript into the same action', async () => {
    await open('day10', 7);
    const markButton = screen.getByRole('button', { name: 'Mark a passage in turn 2' });
    expect(markButton.closest('li')).toHaveClass('group/turn', 'outline-offset-4');
    expect(markButton.className).toContain('[@media(hover:hover)]:opacity-0');
    expect(markButton.className).toContain('[@media(hover:hover)]:group-hover/turn:opacity-100');
    expect(markButton.className).toContain('focus-visible:opacity-100');
    expect(markButton.className).toContain('group-focus-within/turn:opacity-100');

    const answer = document.querySelector('[data-turn-words="2"] [data-offset]')!.firstChild!;
    const from = answer.textContent!.indexOf('eleven to sixteen');
    window.getSelection()!.setBaseAndExtent(answer, from + 3, answer, from + 'eleven to sixteen'.length - 2);
    fireEvent(document, new Event('selectionchange'));
    const selectedButton = await screen.findByRole('button', { name: 'Mark the selected words in turn 2' });
    expect(selectedButton.className).not.toContain('opacity-0');
    fireEvent.click(selectedButton);
    // Part of a word was selected at each end: the passage is whole words.
    expect(chosen(2)).toBe('eleven to sixteen');
    expect(window.getSelection()!.isCollapsed).toBe(true);
  });

  it('moves focus synchronously when opening Mark a passage and Change on a passage note, and frames the open marking form with a 6px bar', async () => {
    await open('day60', 12);
    const focusedOnMark = await focusWhenDrawn(
      () => screen.queryByRole('listbox', { name: 'Words of turn 10' }) !== null,
      () => fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 10' })),
    );
    expect(focusedOnMark).toBe(words(10));
    const formGroup = screen.getByRole('group', { name: 'Mark a passage in turn 10' });
    expect(formGroup).toHaveClass('border-l-[6px]', 'border-ink-900');
    expect(formGroup).not.toHaveClass('border-l-2');
    fireEvent.click(within(formGroup).getByRole('button', { name: 'Cancel' }));

    const ana = note(/^Passage in turn 4: “It was for marking essays, honestly/);
    const focusedOnChange = await focusWhenDrawn(
      () => within(ana).queryByRole('radio', { name: /^Origin of use/ }) !== null,
      () => fireEvent.click(within(ana).getByRole('button', { name: 'Change' })),
    );
    expect(focusedOnChange).toBe(within(ana).getByRole('radio', { name: /^Origin of use/ }));
  });

  it('puts a phrase said twice where it was chosen, by the first word and then the last', async () => {
    const study = await open('day60', 12);
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 10' }));
    // "I was not sure" is said twice in this answer: choose the second.
    fireEvent.click(word(10, 'was', 3));
    fireEvent.click(word(10, 'sure', 2));
    expect(chosen(10)).toBe('was not sure');
    fireEvent.click(screen.getByRole('radio', { name: /^What students noticed/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark passage' }));
    await screen.findByRole('group', { name: 'Passage in turn 10: “was not sure”' });

    const text = turnText(study, 12, 10);
    const added = study.passages[study.passages.length - 1];
    expect(added.span).toEqual({ turn: 10, start: text.lastIndexOf('was not sure'), end: text.lastIndexOf('was not sure') + 12 });
    expect(added.span!.start).not.toBe(text.indexOf('was not sure'));
    expect(added.code).toEqual({ codeId: 'code-students' });
  });

  it('draws the marks an answer already has in the word list, and says where each starts and ends', async () => {
    await open('day60', 12);
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 4' }));
    const list = words(4);
    const marks = [...list.querySelectorAll('mark')].map((mark) => mark.textContent);
    // Ana's mark runs from "It" to "all."; the model's suggestion from "my" to "first".
    expect(marks.filter((text) => text?.startsWith('Marked by Ana Silva: ')).map((text) => text!.replace('Marked by Ana Silva: ', '')).join(''))
      .toBe('It was for marking essays, honestly. I hadn’t planned it at all.');
    // A word inside a mark is underlined with the space after it, as one line.
    expect(marks).toContain('Suggested passage: rubric ');
    expect(within(list).getByRole('option', { name: 'It, start of a passage marked by Ana Silva' })).toBeInTheDocument();
    expect(within(list).getByRole('option', { name: 'all., end of that passage' })).toBeInTheDocument();
    expect(within(list).getByRole('option', { name: 'my, start of a suggested passage' })).toBeInTheDocument();
    // The suggestion ends inside "first.": the word says so, and only its marked letters are underlined.
    expect(within(list).getByRole('option', { name: 'first., end of that passage' })).toBeInTheDocument();
    expect(marks).toContain('Suggested passage: first');
    // A word inside a mark is said as the word alone.
    expect(within(list).getByRole('option', { name: 'essays,' })).toBeInTheDocument();
  });

  it('draws a person’s mark with their name and the model’s as suggested, and never underlines words it did not find', async () => {
    await open('day60', 12);
    const ana = note(/^Passage in turn 4: “It was for marking essays, honestly/);
    expect(within(ana).getByText('Origin of use')).toBeInTheDocument();
    expect(within(ana).getAllByText('Ana Silva')[0]).toBeInTheDocument();
    expect(await within(ana).findByText('She names the head of department twice; compare with interview 19.')).toBeInTheDocument();

    const suggested = note(/^Passage in turn 4: “my colleague showed me/);
    expect(within(suggested).getByText('Suggested')).toBeInTheDocument();
    expect(within(suggested).getByText(/Collegial route/)).toHaveTextContent('Collegial route · proposed');
    expect(within(suggested).getByRole('button', { name: 'Keep' })).toBeInTheDocument();

    expect(within(note(/^Passage in turn 6/)).getByText('Kept by Ben Okafor')).toBeInTheDocument();
    expect(within(note(/^Passage in turn 12/)).getByText('Removed by Ana Silva')).toBeInTheDocument();

    const marks = [...document.querySelectorAll('mark')].map((mark) => mark.textContent);
    expect(marks).toContain('Marked by Ana Silva: It was for marking essays, honestly. I hadn’t planned it at all.');
    expect(marks.some((text) => text?.startsWith('Suggested passage: my colleague showed me'))).toBe(true);
    // A removed suggestion draws nothing; one that was not found is the model's claim, outside the transcript.
    expect(marks.some((text) => text?.includes('she wants to know it saves time'))).toBe(false);
    const unlocated = note(/^Suggested passage not found in the transcript/);
    expect(within(unlocated).getByText('Not found in the transcript')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Transcript' })).queryByText(/I never have time to mark properly/)).toBeNull();
    // The earlier reading's passages are not shown beside the open one.
    expect(screen.queryByText('States what the tool was first used for.')).toBeNull();
  });

  it('shows a reader the marks, notes and memos, and nothing that writes', async () => {
    await open('day60', 12, 'reader');
    expect(screen.getByText(/You can read this project$/)).toBeInTheDocument();
    expect(await screen.findByText('Read 4 and 6 together: the colleague is both the route in and the check.')).toBeInTheDocument();
    expect(note(/^Passage in turn 4: “my colleague showed me/)).toBeInTheDocument();
    for (const name of [/^Mark a passage/, 'Keep', 'Change', 'Remove', 'Restore', 'Memo', 'Add a memo', 'Edit', 'Delete', 'Get a new reading', 'Delete interview 12']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps a suggestion whose code the model proposed by adding the code, and names the person', async () => {
    const study = await open('day60', 12, 'editor');
    const suggested = note(/^Passage in turn 4: “my colleague showed me/);
    fireEvent.click(within(suggested).getByRole('button', { name: 'Keep' }));
    expect(await within(suggested).findByText('Kept by Ben Okafor')).toBeInTheDocument();
    expect(within(suggested).queryByText(/proposed/)).toBeNull();
    const code = study.codebook.find((entry) => entry.label === 'Collegial route');
    expect(code?.addedBy).toBe(BEN.id);
    expect(study.decisions).toContainEqual(expect.objectContaining({
      by: BEN.id, version: 1, target: { kind: 'passage', passageId: 'passage-m2-1' }, change: { kind: 'set-code', code: { codeId: code!.id } },
    }));
    expect(document.activeElement).toHaveTextContent('Kept');
    expect(suggested.contains(document.activeElement)).toBe(true);
  });

  it('says who changed a passage first and shows it as they left it', async () => {
    const study = await open('day60', 12);
    // Ben removes the suggestion in turn 8 while Ana still sees it as suggested.
    await memoryPort(study, { person: BEN, role: 'write' }).setDecision({
      target: { kind: 'passage', passageId: 'passage-m2-3' }, change: { kind: 'exclude' }, expectedVersion: 0,
    });
    const suggested = note(/^Passage in turn 8/);
    fireEvent.click(within(suggested).getByRole('button', { name: 'Keep' }));
    expect(await within(suggested).findByText('Ben Okafor changed this passage a moment ago. It is shown as they left it.')).toBeInTheDocument();
    expect(within(suggested).getByText('Removed by Ben Okafor')).toBeInTheDocument();
    expect(within(suggested).getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    expect(study.decisions.filter((decision) => decision.target.kind === 'passage' && decision.target.passageId === 'passage-m2-3')).toHaveLength(1);
  });

  it('opens a citation on the exact words and the question that drew them out, and leads back to the turn', async () => {
    await open('day60', 12);
    const index = screen.getByRole('region', { name: 'Passages in this interview' });
    const [first] = within(index).getAllByRole('button', { name: 't.4' });
    fireEvent.click(first);
    const cited = within(index).getByRole('region', { name: 't.4' });
    expect(within(cited).getByText('How did you first come to use an AI tool in a lesson?')).toBeInTheDocument();
    expect(within(cited).getByText('It was for marking essays, honestly. I hadn’t planned it at all.')).toBeInTheDocument();
    expect(within(cited).getByText('Interview 12 · turn 4')).toBeInTheDocument();

    fireEvent.click(within(cited).getByRole('button', { name: 'Show in the transcript' }));
    const turn = document.getElementById('turn-4')!;
    expect(document.activeElement).toBe(turn);
    expect(turn.querySelector('.trace-draw')).not.toBeNull();
  });

  it('opens on the turn its address names, a question as well as an answer', async () => {
    // A search match in what the interviewer asked leads here.
    window.location.hash = '#turn-3';
    await open('day60', 12);
    const question = document.getElementById('turn-3')!;
    expect(question).toHaveTextContent('How did you first come to use an AI tool in a lesson?');
    expect(document.activeElement).toBe(question);
    expect(question.querySelector('.trace-draw')).not.toBeNull();
    window.location.hash = '';
  });

  it('shows a 5.x interview as recorded, says unknown where nothing was stored, and marks a passage at its own turn', async () => {
    const study = await open('day60', 3);
    expect(screen.getByText('How it ended: unknown')).toBeInTheDocument();
    expect(screen.getByText(/^Interviewer model: unknown/).closest('p')).toHaveTextContent('Interviewer model: unknown · the study asked for gemini-3.8-flash');
    expect(screen.getByText(/^Consent page shown: unknown/).closest('p')).toHaveTextContent(/accepted .*2026/);
    expect(screen.getByRole('heading', { name: '5.x synthesis' })).toBeInTheDocument();
    // The shell's heading is the page's one h1.
    expect(screen.getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent)).toEqual(['Interview 3']);
    // The record's system message is not shown, and still counts: the answer after it is turn 5.
    expect(screen.queryByText('Moved to core questions.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Whole answer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark passage' }));
    await screen.findByRole('group', { name: /^Passage in turn 5/ });
    expect(study.passages[study.passages.length - 1]).toEqual(expect.objectContaining({
      span: { turn: 5, start: 0, end: turnText(study, 3, 5).length }, text: turnText(study, 3, 5), code: null,
    }));
  });

  it('checks a mark that may or may not have been stored, and never stores it twice', async () => {
    const study = await open('day10', 7, 'owner', (port) => ({
      ...port,
      // The passage is stored, and the reply is lost.
      addPassage: async (input) => { await port.addPassage(input); return { status: 'ambiguous' }; },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark a passage in turn 2' }));
    fireEvent.click(word(2, 'Chemistry,'));
    fireEvent.click(screen.getByRole('button', { name: 'Mark passage' }));
    expect(await shown(/^We couldn’t confirm whether the passage was marked\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByRole('group', { name: 'Passage in turn 2: “Chemistry,”' })).toBeInTheDocument();
    expect(study.passages).toHaveLength(1);
  });

  it('asks for a new reading and shows what it suggests beside the person’s own marks', async () => {
    const study = await open('day10', 7);
    fireEvent.click(screen.getByRole('button', { name: 'Get a new reading' }));
    expect(await shown(/^A new reading was asked for\./)).toBeInTheDocument();
    expect(screen.getByText(/^A reading is being made\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Get a new reading' })).toBeNull();
    expect(study.readings).toEqual([expect.objectContaining({ generation: 1, specRevision: 5 })]);
    fireEvent.click(screen.getByRole('button', { name: 'Check for it' }));
    expect(await screen.findByText(/A chemistry teacher in her second year/)).toBeInTheDocument();
    const suggested = note(/^Passage in turn 4: “I only found out because a student told me”/);
    expect(within(suggested).getByText('Suggested')).toBeInTheDocument();
  });

  it('deletes an interview where it was asked, and says so', async () => {
    const study = await open('day60', 12);
    fireEvent.click(screen.getByRole('button', { name: 'Delete interview 12' }));
    expect(screen.getByText(/Its transcript, passages, readings and memos are deleted/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete interview 12' }));
    expect(await shown(/^Interview 12 was deleted\./)).toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent('Interview 12 was deleted.');
    expect(screen.getByRole('link', { name: 'All interviews' })).toHaveAttribute('href', HREF);
    expect(study.interviews.some((entry) => entry.item.number === 12)).toBe(false);
    expect(study.memos).toHaveLength(0);
  });

  it('names the model that made the reading and when, and shows another reading’s suggestions when it is chosen', async () => {
    await open('day60', 12, 'reader');
    const reading = screen.getByRole('region', { name: 'Reading' });
    const made = () => within(reading).getByText(/^Reading by/).closest('p');
    expect(made()).toHaveTextContent(/^Reading by claude:claude-sonnet-5-5, .*2026.* · served as claude-sonnet-5-5-20261015 · codebook of version 7$/);
    fireEvent.change(within(reading).getByRole('combobox', { name: 'Reading shown' }), { target: { value: 'reading-12-1' } });
    expect(made()).toHaveTextContent(/codebook of version 4$/);
    expect(await screen.findByText('States what the tool was first used for.')).toBeInTheDocument();
    // A person's passage belongs to the interview, whichever reading is shown.
    expect(note(/^Passage in turn 10: “a student spotted it/)).toBeInTheDocument();
    expect(screen.queryByText('Names a colleague as the way in, not training.')).toBeNull();
  });

  it('reads the interview’s memos and its passages’ in one call, and names a former member from the reply', async () => {
    let reads = 0;
    await open('day60', 12, 'owner', (port) => ({ ...port, listMemos: (input) => { reads += 1; return port.listMemos(input); } }));
    expect(await screen.findByText('First of the interviews from the second school.')).toBeInTheDocument();
    expect(screen.getByText('Students catching the tool out. Worth a code of its own?')).toBeInTheDocument();
    // Carla is no longer in the project: her name comes with her memo.
    expect(within(screen.getByRole('region', { name: 'Memos on this interview' })).getByText('Carla Mendes')).toBeInTheDocument();
    expect(reads).toBe(1);
  });

  it('says so when an interview’s record cannot be read: nothing to mark, no reading to ask for, and memos still work', async () => {
    const study = STUDIES.day60();
    render(<InterviewPage {...shellFor(study, 'owner', 2)} port={memoryPort(study, { person: ANA, role: 'owner' })} href={HREF} number={2} />);
    expect(await screen.findByText('This interview’s record could not be read.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Transcript' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Mark a passage/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Get a new reading' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a memo' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: 'Ask the operator about this record.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save memo' }));
    expect(await screen.findByText('Ask the operator about this record.', { selector: 'p' })).toBeInTheDocument();
    expect(study.memos).toContainEqual(expect.objectContaining({ target: { kind: 'interview', interviewId: study.interviews.find((entry) => entry.item.number === 2)!.item.id } }));
  });

  it('goes to the interviews on either side by their numbers, across one that was deleted', async () => {
    await open('day60', 8);
    // Interview 7 was deleted: the one before 8 is 6.
    expect(screen.getByRole('link', { name: 'Previous: Interview 6' })).toHaveAttribute('href', `${HREF}/6`);
    expect(screen.getByRole('link', { name: 'Next: Interview 9' })).toHaveAttribute('href', `${HREF}/9`);
  });
});
