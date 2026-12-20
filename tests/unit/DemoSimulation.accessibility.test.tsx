import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DemoSimulation from '@/components/DemoSimulation';

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function place(name: string) {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Study' })).getByRole('button', { name }));
}

function choose(id: string) {
  fireEvent.click(screen.getByTestId(`demo-choice-${id}`));
}

function switchSide(side: 'participant' | 'researcher') {
  fireEvent.click(screen.getByTestId(`demo-side-${side}`));
}

function select(name: string) {
  fireEvent.click(screen.getByRole('radio', { name }));
}

function pick(study: RegExp) {
  fireEvent.click(within(screen.getByRole('list', { name: 'Studies in this demo' })).getByRole('button', { name: study }));
}

const READING_LISTS = /Reading lists people actually return to/;
const TEACHERS = /Teachers bringing generative AI into their lessons/;

function kept() {
  return screen.getByRole('region', { name: 'What the researcher keeps' });
}

function beginInterview() {
  pick(READING_LISTS);
  click('I agree — start interview');
}

describe('DemoSimulation', () => {
  it('opens on a choice of two studies and says once that it is scripted', () => {
    render(<DemoSimulation />);
    expect(screen.getByRole('heading', { level: 1, name: /see an interview from both sides/i })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Studies in this demo' })).getAllByRole('button').map((button) => button.textContent))
      .toEqual([
        expect.stringMatching(/^Teachers bringing generative AI into their lessonsYou answer as Noor/),
        expect.stringMatching(/^Reading lists people actually return toYou answer as Maya/),
      ]);
    expect(screen.getByText(/No model runs here/)).toBeInTheDocument();
    expect(screen.getByText('Scripted demo · nothing leaves this tab')).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Demo perspective' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset demo' })).not.toBeInTheDocument();
  });

  it.each([
    { study: TEACHERS, name: 'Teachers bringing generative AI into their lessons', ground: 'marigold', participant: 'Noor', clause: /本研究想了解中学教师/ },
    { study: READING_LISTS, name: 'Reading lists people actually return to', ground: 'teal', participant: 'Maya', clause: /本研究想了解人们为什么收藏文章/ },
  ])('goes straight from $name to its consent page, with nothing kept yet', ({ study, name, ground, participant, clause }) => {
    const { container } = render(<DemoSimulation />);
    pick(study);
    expect(screen.getByRole('heading', { level: 1, name })).toHaveFocus();
    expect(container.querySelector('[data-participant]')).toHaveAttribute('data-ground', ground);
    expect(screen.getByRole('button', { name: 'I agree — start interview' })).toBeInTheDocument();
    expect(kept()).toHaveTextContent(`Nothing is kept yet. The record starts when ${participant} agrees on the consent page.`);
    expect(screen.getByRole('group', { name: 'Demo perspective' })).toContainElement(
      screen.getByRole('button', { name: 'Participant side', current: 'page' }),
    );

    select('简体中文');
    expect(screen.getByText(clause)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '我同意，开始访谈' })).toBeInTheDocument();
    select('Español');
    expect(screen.getByText(/Participar es tu decisión/)).toBeInTheDocument();
    click('Acepto — iniciar la entrevista');

    expect(screen.getByRole('status')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByRole('group', { name: `Choose ${participant}’s answer` })).toHaveFocus();
    expect(kept()).toHaveTextContent('Consent in Spanish');
    expect(screen.queryByTestId('demo-finish-early')).not.toBeInTheDocument();

    click('Reset demo');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('See an interview from both sides');
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    pick(study);
    expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
  });

  it.each([
    {
      path: 'project', second: 'project-context-lost', third: 'project-own-note', label: 'Project context',
      probe: /saved it for a specific future use/i, quote: /forgotten which project/i, theme: 'Lost context creates re-entry work',
    },
    {
      path: 'recommendation', second: 'recommendation-obligation', third: 'recommendation-dismiss', label: 'Borrowed relevance',
      probe: /recommendation carried someone else’s judgment/i, quote: /felt like an obligation/i, theme: 'Borrowed relevance decays without a reason',
    },
    {
      path: 'curiosity', second: 'curiosity-crowded-list', third: 'curiosity-expire', label: 'Fading curiosity',
      probe: /curiosity was enough to save it/i, quote: /dozens of saved pieces/i, theme: 'Saved curiosity becomes undifferentiated backlog',
    },
  ])('keeps the $path branch and its actual turn 4 together across sides', ({ path, second, third, label, probe, quote, theme }) => {
    render(<DemoSimulation />);
    beginInterview();

    choose(path);
    expect(screen.getByRole('status')).toHaveTextContent(`Question 2 of 3 · Path: ${label}`);
    expect(within(screen.getByRole('log')).getByText(probe)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
    choose(second);
    expect(screen.getByRole('status')).toHaveTextContent('Question 3 of 3');
    choose(third);

    expect(screen.getByTestId('demo-progress')).toHaveTextContent('Interview complete');
    expect(screen.getAllByTestId('demo-message-ai')).toHaveLength(4);

    // The reading appears beside the interview, said once to be pre-written, citing Maya's turn 4.
    expect(within(kept()).getByRole('heading', { name: 'Reading' })).toHaveFocus();
    expect(within(kept()).getAllByRole('listitem').filter((item) => item.matches('[data-speaker]'))).toHaveLength(7);
    expect(kept()).toHaveTextContent('Pre-written for this demo. No model wrote this reading.');
    expect(within(kept()).getByRole('heading', { name: theme })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(quote);
    expect(screen.queryByTestId('demo-own-words-note')).not.toBeInTheDocument();

    click('Continue to thank-you page');
    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toHaveFocus();
    expect(screen.getAllByText('4f8a2c91')).toHaveLength(2);
    click('Trace the quotation to turn 4');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 4' })).toBeInTheDocument();
    expect(screen.getByTestId('demo-evidence-turn')).toHaveFocus();
    expect(screen.getByTestId('demo-evidence-turn')).toHaveTextContent(quote);
  });

  it('keeps a partial interview when Maya chooses Finish, but does not invent later evidence', () => {
    render(<DemoSimulation />);
    pick(READING_LISTS);
    select('Español');
    click('Acepto — iniciar la entrevista');
    choose('recommendation');
    click('Finish');

    expect(screen.getByRole('heading', { level: 1, name: 'Gracias' })).toHaveFocus();
    expect(screen.getByText(/Gracias por contarnos/)).toBeInTheDocument();
    expect(screen.getAllByText('4f8a2c91')).toHaveLength(2);
    expect(screen.getAllByText(/Participant chose Finish$/)).toHaveLength(2);
    expect(kept()).toHaveTextContent('No reading: the interview ended before Maya’s second answer.');
    expect(within(kept()).queryByRole('button', { name: /Trace the quotation/ })).not.toBeInTheDocument();
    switchSide('researcher');
    place('Interviews');
    click(/Interview 4 · Maya/);
    expect(within(screen.getByRole('list', { name: 'Transcript' })).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('No reading yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 't.4' })).not.toBeInTheDocument();
    place('Overview');
    expect(screen.getByText(/1 ended with Finish/)).toBeInTheDocument();
  });

  it('deletes the attempt rather than keeping it, then offers a clean start', () => {
    render(<DemoSimulation />);
    beginInterview();
    choose('project');
    choose('project-context-lost');
    click('Leave and delete');

    expect(screen.getByRole('heading', { name: 'Answers deleted from this demo.' })).toHaveFocus();
    expect(screen.queryByRole('log')).not.toBeInTheDocument();
    expect(kept()).toHaveTextContent('Maya’s answers were deleted. The study keeps nothing from this interview.');
    switchSide('researcher');
    place('Interviews');
    expect(within(screen.getByRole('list', { name: 'Interviews' })).getAllByRole('button')).toHaveLength(3);
    place('Files');
    expect(screen.getByLabelText('transcripts.md preview')).not.toHaveTextContent('4f8a2c91');

    switchSide('participant');
    click('Start again');
    click('I agree — start interview');
    expect(screen.getByRole('status')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByRole('status')).not.toHaveTextContent('Path:');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
  });

  it('offers the six places, toggles collection, and opens an example participant link in memory', () => {
    render(<DemoSimulation />);
    pick(READING_LISTS);
    switchSide('researcher');
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toHaveFocus();
    expect(within(screen.getByRole('navigation', { name: 'Study' })).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['Overview', 'Interview protocol', 'Interviews', 'Analysis protocol', 'Analysis', 'Files']);
    expect(screen.getByText('Version 1')).toBeInTheDocument();
    expect(screen.getByText(/3 complete/)).toBeInTheDocument();
    expect(screen.getByText('Taking participants')).toBeInTheDocument();

    click('Pause new interviews');
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('New interviews are paused.')).toHaveFocus();
    click('Take participants again');
    expect(screen.getByText('Taking participants again.')).toHaveFocus();

    click('Take Interview 4 as participant');
    expect(screen.getByRole('button', { name: 'I agree — start interview' })).toBeInTheDocument();
    switchSide('researcher');
    expect(screen.getByText('Reader panel')).toBeInTheDocument();
    click('Make a link');
    expect(screen.getByDisplayValue('https://demo.example/p/reader-panel-2')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /copy this participant link now/i })).toHaveFocus();
    click('Open as participant');
    expect(screen.getByRole('button', { name: 'I agree — start interview' })).toBeInTheDocument();
    switchSide('researcher');
    click('Done');
    expect(screen.queryByDisplayValue('https://demo.example/p/reader-panel-2')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Make a link' })).toHaveFocus();
    expect(screen.getByText('Reader panel 2')).toBeInTheDocument();
  });

  it('shares consent, color, guide edits, and thank-you text across progressive stages without losing an open interview', () => {
    const { container } = render(<DemoSimulation />);
    pick(READING_LISTS);
    switchSide('researcher');
    place('Interview protocol');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview protocol' })).toHaveFocus();

    // Stage 1 (Interview guide) starts open; Continue advances through Stage 2 to Stage 3 with synchronous heading focus.
    click('Continue');
    expect(screen.getByRole('heading', { level: 2, name: /Live AI interviewer/ })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Thinking'), { target: { value: 'high' } });
    expect(screen.getByLabelText('Thinking')).toHaveValue('high');
    click('Continue');
    expect(screen.getByRole('heading', { level: 2, name: /Participant consent and ending/ })).toHaveFocus();
    expect(within(document.getElementById('demo-interviewer')!).getByText('Changed')).toBeInTheDocument();

    const preview = screen.getByRole('region', { name: 'What a participant reads' });
    select('简体中文');
    expect(preview).toHaveTextContent('我同意，开始访谈');
    select('English');

    // Direct inline editing without row Change/Done buttons.
    const clause = screen.getByRole('textbox', { name: 'Consent clause 1' });
    const newClause = 'We are studying how people find a saved article again.';
    fireEvent.change(clause, { target: { value: newClause } });
    expect(preview).toHaveTextContent(newClause);
    select('Cobalt');
    expect(container.querySelector('[data-study]')).toHaveAttribute('data-ground', 'cobalt');
    click('Save');
    expect(screen.getByText('Saved as version 2. Anyone opening the participant link now will see this version.')).toHaveFocus();
    expect(document.getElementById('demo-consent-editor')).toHaveAttribute('data-stage', 'settled');
    expect(within(document.getElementById('demo-interviewer')!).queryByText('Changed')).not.toBeInTheDocument();

    switchSide('participant');
    expect(screen.getByText(newClause)).toBeInTheDocument();
    expect(container.querySelector('[data-participant]')).toHaveAttribute('data-ground', 'cobalt');
    click('I agree — start interview');
    choose('project');
    switchSide('researcher');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview protocol' })).toHaveFocus();
    click('Change Participant consent and ending');
    fireEvent.change(screen.getByRole('textbox', { name: 'Thank-you text' }), { target: { value: 'Thanks for sharing your reading habits.' } });
    click('Change Interview guide');
    expect(screen.getByRole('heading', { level: 2, name: /Interview guide/ })).toHaveFocus();
    expect(within(document.getElementById('demo-consent-editor')!).getByText('Changed')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up 2' }), { target: { value: 'What would help you open it next week?' } });
    place('Overview');
    expect(screen.getByText('Version 2')).toBeInTheDocument();
    switchSide('participant');
    expect(screen.getByRole('status')).toHaveTextContent('Question 2 of 3 · Path: Project context');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
    choose('project-moved-on');
    expect(within(screen.getByRole('log')).getByText('What would help you open it next week?')).toBeInTheDocument();
    // An edited guide question is asked as written, so the record shows no guide question beside it.
    expect(within(kept()).getByTestId('demo-kept-turn-5')).toHaveTextContent(/^t\. 5\s*Interviewer: What would help you open it next week\?$/);
    choose('project-question');
    click('Continue to thank-you page');
    expect(screen.getByText('Thanks for sharing your reading habits.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/could not remember why i had saved it/i);
    expect(screen.getByText(/reconstructing why the link was saved becomes part of the cost/i)).toBeInTheDocument();
  });

  it('loads the sample, searches by reference and words, and carries keeps, memos, and codes into analysis and files', () => {
    render(<DemoSimulation />);
    pick(READING_LISTS);
    switchSide('researcher');
    place('Analysis');
    expect(screen.getAllByText('Supporting passages from 2 of 3 interviews')).toHaveLength(3);
    place('Overview');
    click('Complete Interview 4 with sample answers');
    expect(screen.getByRole('button', { name: /Interview 4 · Maya/ })).toHaveFocus();
    expect(screen.getByText(/4 complete/)).toBeInTheDocument();

    place('Analysis protocol');
    expect(screen.getByRole('heading', { level: 1, name: 'Analysis protocol' })).toHaveFocus();
    fireEvent.change(screen.getByRole('textbox', { name: 'Reading focus' }), {
      target: { value: 'Pay attention to what made an article feel like work to reopen.' },
    });
    click('Continue');
    expect(screen.getByRole('heading', { level: 2, name: /Codebook/ })).toHaveFocus();
    expect(within(document.getElementById('demo-reading-focus')!).getByText('Changed')).toBeInTheDocument();
    click('+ Add code');
    const newCodeInput = screen.getByRole('textbox', { name: 'Code 7' });
    expect(newCodeInput).toHaveFocus();
    fireEvent.change(newCodeInput, { target: { value: 'Reading cue' } });

    // Reordering keeps focus on the active Move up / Move down button, falling back to the input at list bounds.
    const moveUpFrom7 = screen.getByRole('button', { name: 'Move Reading cue up' });
    moveUpFrom7.focus();
    fireEvent.click(moveUpFrom7);
    expect(screen.getByRole('textbox', { name: 'Code 6' })).toHaveValue('Reading cue');
    expect(screen.getByRole('button', { name: 'Move Reading cue up' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Move Reading cue down' }));
    expect(screen.getByRole('textbox', { name: 'Code 7' })).toHaveValue('Reading cue');
    // At the bottom bound (Code 7 of 7), Move down unmounts and focus falls back to the Code 7 input.
    expect(screen.getByRole('textbox', { name: 'Code 7' })).toHaveFocus();

    click('Continue');
    expect(screen.getByRole('heading', { level: 2, name: /Analysis models/ })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Thinking'), { target: { value: 'xhigh' } });
    expect(screen.getByLabelText('Thinking')).toHaveValue('xhigh');
    click('Save');
    expect(screen.getByText('Saved as version 2.')).toHaveFocus();
    expect(document.getElementById('demo-analysis-models')).toHaveAttribute('data-stage', 'settled');

    place('Interviews');
    const search = screen.getByRole('searchbox', { name: 'Search interviews' });
    for (const query of ['4', 'Interview 4', 'Maya', '4f8a2c91', 'which project it was for']) {
      fireEvent.change(search, { target: { value: query } });
      const matches = within(screen.getByRole('list', { name: 'Interviews' })).getAllByRole('button');
      expect(matches).toHaveLength(1);
      expect(matches[0]).toHaveTextContent('Interview 4 · Maya');
    }
    click(/Interview 4 · Maya/);
    expect(screen.getByText('Marked by Ana Silva:')).toBeInTheDocument();
    expect(screen.getByText('Suggested passage:')).toBeInTheDocument();
    click('Keep');
    expect(screen.getByText('Kept by Ana Silva:')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo keep' })).toHaveFocus();
    const text = 'Compare this note with the engineer’s incident cue.';
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: text } });
    switchSide('participant');
    expect(screen.getByTestId('demo-progress')).toHaveTextContent('Interview complete');
    switchSide('researcher');
    expect(screen.getByRole('textbox', { name: 'Memo' })).toHaveValue(text);
    click('Add a memo');
    expect(screen.getByText('Memo saved.')).toHaveFocus();
    expect(screen.getByText(text)).toBeInTheDocument();

    place('Analysis');
    expect(screen.getByText('Supporting passages from 3 of 4 interviews')).toBeInTheDocument();
    expect(screen.getAllByText('Supporting passages from 2 of 4 interviews')).toHaveLength(2);
    const matrix = screen.getByRole('table', { name: 'Codes across interviews' });
    expect(within(matrix).getByRole('rowheader', { name: 'Reading cue' })).toBeInTheDocument();
    const proposed = within(matrix).getByRole('row', { name: /Intent at save time/ });
    expect(within(proposed).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['0', '0', '0', '1']);

    place('Files');
    expect(screen.getByLabelText('transcripts.md preview')).toHaveTextContent(text);
    expect(screen.getByLabelText('transcripts.md preview')).toHaveTextContent('4f8a2c91');
    select('interview-protocol.md');
    expect(screen.getByLabelText('interview-protocol.md preview')).toHaveTextContent(
      '# Reading lists people actually return to — interview protocol',
    );
    expect(screen.getByLabelText('interview-protocol.md preview')).toHaveTextContent(
      '1. Question: Think about the last article you saved but did not finish.',
    );
    select('analysis-protocol.md');
    expect(screen.getByLabelText('analysis-protocol.md preview')).toHaveTextContent(
      '# Reading lists people actually return to — analysis protocol',
    );
    expect(screen.getByLabelText('analysis-protocol.md preview')).toHaveTextContent(
      'Pay attention to what made an article feel like work to reopen.',
    );
    expect(screen.getByLabelText('analysis-protocol.md preview')).toHaveTextContent('**Reading cue**');
    expect(screen.getByLabelText('analysis-protocol.md preview')).toHaveTextContent('xhigh reasoning');
    select('passages.csv');
    expect(screen.getByLabelText('passages.csv preview')).toHaveTextContent(/4f8a2c91.*Intent at save time/);
    select('interviews.csv');
    expect(screen.getByLabelText('interviews.csv preview')).toHaveTextContent('4f8a2c91');
    select('study.json');
    expect(JSON.parse(screen.getByLabelText('study.json preview').textContent!)).toMatchObject({
      protocol: { codebook: expect.arrayContaining(['Reading cue']) },
      interviews: expect.arrayContaining([expect.objectContaining({ number: 4, memos: [expect.objectContaining({ text })] })]),
    });
    select('consent-en.md');
    expect(screen.getByLabelText('consent-en.md preview')).toHaveTextContent('I agree — start interview');

    place('Interviews');
    click(/Interview 4 · Maya/);
    click('Undo keep');
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    expect(screen.getByText('Suggested passage:')).toBeInTheDocument();
    place('Analysis');
    expect(screen.queryByRole('rowheader', { name: /Intent at save time/ })).not.toBeInTheDocument();
    place('Files');
    select('passages.csv');
    expect(screen.getByLabelText('passages.csv preview')).not.toHaveTextContent('Intent at save time');
  });

  it('uses in-memory Night only on the researcher side and never accesses browser storage', () => {
    localStorage.clear();
    const read = vi.spyOn(Storage.prototype, 'getItem');
    const write = vi.spyOn(Storage.prototype, 'setItem');

    const { container } = render(<DemoSimulation />);
    pick(READING_LISTS);
    switchSide('researcher');
    place('Interview protocol');
    click('Change Participant consent and ending');
    const scope = container.querySelector('[data-researcher-scope]');
    const preview = screen.getByRole('region', { name: 'What a participant reads' });
    expect(scope).toHaveAttribute('data-theme', 'paper');
    expect(scope?.querySelector('script')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Night' }));
    expect(scope).toHaveAttribute('data-theme', 'night');
    expect(screen.getByRole('radio', { name: 'Night' })).toBeChecked();
    expect(preview).toHaveAttribute('data-theme', 'paper');
    // The demo's own bar is in the same Night as the researcher's pages under it.
    expect(screen.getByRole('link', { name: 'OpenInterviewer' }).closest('[data-theme]')).toHaveAttribute('data-theme', 'night');

    switchSide('participant');
    expect(container.querySelector('[data-participant]')).toHaveAttribute('data-theme', 'paper');
    // What the researcher keeps, beside the participant's page, is in the researcher's Night.
    expect(kept().closest('[data-researcher-scope]')).toHaveAttribute('data-theme', 'night');
    expect(screen.queryByRole('radio', { name: 'Night' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'OpenInterviewer' }).closest('[data-theme]')).toHaveAttribute('data-theme', 'paper');
    switchSide('researcher');
    expect(container.querySelector('[data-researcher-scope]')).toHaveAttribute('data-theme', 'night');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem('oi-theme')).toBeNull();
  });

  it('keeps a last answer in the visitor’s own words exactly, and nothing claims to have read it', () => {
    render(<DemoSimulation />);
    pick(TEACHERS);
    click('I agree — start interview');
    choose('planning');
    choose('planning-checked');

    // Under the conversation the saved turns wait behind a button; beside it (from 1024 px) they are always shown.
    const toggle = within(kept()).getByRole('button', { name: 'Show the saved turns' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(kept()).toHaveTextContent('5 turns saved');
    fireEvent.click(toggle);
    expect(within(kept()).getByRole('button', { name: 'Hide the saved turns' })).toHaveAttribute('aria-expanded', 'true');

    // Each question says the guide question it came from when the interviewer adapted it.
    expect(within(kept()).getByTestId('demo-kept-turn-1')).not.toHaveTextContent('Guide question');
    expect(within(kept()).getByTestId('demo-kept-turn-3')).toHaveTextContent('Guide question 2: What happened when it met your students?');
    expect(within(kept()).getByTestId('demo-kept-turn-4')).toHaveTextContent('I checked every step.');

    // The record keeps the guide question as it read when the question was asked; a later edit does not rewrite it.
    switchSide('researcher');
    place('Interview protocol');
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up 1' }), { target: { value: 'What did your students make of it?' } });
    switchSide('participant');
    expect(within(kept()).getByTestId('demo-kept-turn-3')).toHaveTextContent('Guide question 2: What happened when it met your students?');

    expect(screen.getByRole('button', { name: 'Send this answer' })).toBeDisabled();
    const words = 'Only for drafts I check first, and   never for <grading>.';
    fireEvent.change(screen.getByRole('textbox', { name: /Or answer in your own words/ }), { target: { value: words } });
    click('Send this answer');

    expect(within(screen.getByRole('log')).getByText(words, { normalizer: (text) => text })).toBeInTheDocument();
    expect(within(kept()).getByTestId('demo-kept-turn-6').textContent).toBe(`t. 6Noor: ${words}`);
    expect(screen.getByTestId('demo-own-words-note')).toHaveTextContent(
      'In a live study the reading would cover Noor’s last answer too, but in this demo no model reads what you type.',
    );
    // The pane says it once; the stored reading rests on the first two answers and says nothing about the demo.
    expect(kept()).toHaveTextContent('Noor turned to the tool to save planning time and checked what it produced before it reached the class.');
    expect(kept()).not.toHaveTextContent('Follow-up question to test');
    expect(screen.getAllByText(/own words|no model/i)).toHaveLength(2);

    click('Find Noor’s words in transcripts.md');
    expect(screen.getByText('## Interview 4')).toHaveFocus();
    expect(screen.getByLabelText('transcripts.md preview').textContent).toContain(`### Turn 6 · Participant\n\n> ${words}`);
    select('study.json');
    const record = JSON.parse(screen.getByLabelText('study.json preview').textContent!).interviews
      .find((interview: { number: number }) => interview.number === 4);
    expect(record.turns[5].text).toBe(words);
    expect(record.reading).not.toHaveProperty('hypothesis');
    expect(record.reading.summary).toBe('Noor turned to the tool to save planning time and checked what it produced before it reached the class.');

    place('Interviews');
    click(/Interview 4 · Noor/);
    expect(screen.getByText(words, { normalizer: (text) => text })).toBeInTheDocument();
    expect(screen.queryByText('Suggested passage:')).not.toBeInTheDocument();
    // No second reading is offered either: none was written for words the visitor typed.
    expect(screen.queryByTestId('demo-compare-reading')).not.toBeInTheDocument();
  });

  it('compares the visitor’s interview with the others in Analysis in one click', () => {
    render(<DemoSimulation />);
    pick(TEACHERS);
    click('I agree — start interview');
    choose('students');
    choose('students-talk');
    choose('students-open');

    click('Compare this interview with the others in Analysis');
    expect(screen.getByRole('heading', { level: 1, name: 'Analysis' })).toHaveFocus();
    expect(screen.getByText('Supporting passages from 3 of 4 interviews')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Interview 4 · t.4' })).toBeInTheDocument();
  });

  it('makes no network request and touches no browser storage across both studies', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const open = vi.spyOn(XMLHttpRequest.prototype, 'open');
    const read = vi.spyOn(Storage.prototype, 'getItem');
    const write = vi.spyOn(Storage.prototype, 'setItem');

    render(<DemoSimulation />);
    for (const [study, answers] of [[TEACHERS, ['department', 'department-levels', 'department-choose']], [READING_LISTS, ['curiosity', 'curiosity-crowded-list', 'curiosity-expire']]] as const) {
      pick(study);
      click('I agree — start interview');
      for (const answer of answers) choose(answer);
      click('Explore the whole workspace');
      for (const name of ['Overview', 'Interview protocol', 'Interviews', 'Analysis protocol', 'Analysis', 'Files']) place(name);
      click('Reset demo');
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('starts a fresh interview on every consent, and shows nothing kept while consent is open', () => {
    render(<DemoSimulation />);
    beginInterview();
    choose('project');
    switchSide('researcher');
    click('Make a link');
    click('Open as participant');
    expect(kept()).toHaveTextContent('Nothing is kept yet.');
    select('Español');
    click('Acepto — iniciar la entrevista');
    expect(screen.getByRole('status')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByRole('status')).not.toHaveTextContent('Path:');
    expect(kept()).toHaveTextContent('Consent in Spanish · 1 turn saved');

    choose('recommendation');
    choose('recommendation-why');
    choose('recommendation-dismiss');
    switchSide('researcher');
    click('Make a link');
    click('Open as participant');
    expect(within(kept()).queryByRole('listitem')).not.toBeInTheDocument();
    expect(kept()).not.toHaveTextContent('Complete');
    expect(within(kept()).queryByRole('heading', { name: 'Reading' })).not.toBeInTheDocument();
    expect(kept()).toHaveTextContent('Nothing is kept yet.');
  });

  it('opens Teachers directly on the researcher side, switches to its consent page, and resets cleanly to the chooser', () => {
    render(<DemoSimulation />);
    click('Or open a study as its researcher');

    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toHaveFocus();
    expect(screen.getAllByText('Teachers bringing generative AI into their lessons').length).toBeGreaterThan(0);
    expect(screen.getByRole('group', { name: 'Demo perspective' })).toContainElement(
      screen.getByRole('button', { name: 'Researcher side', current: 'page' }),
    );
    expect(screen.getByRole('button', { name: 'Reset demo' })).toBeVisible();

    switchSide('participant');
    expect(screen.getByRole('heading', { level: 1, name: 'Teachers bringing generative AI into their lessons' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'I agree — start interview' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Studies in this demo' })).not.toBeInTheDocument();

    click('Reset demo');
    expect(screen.getByRole('heading', { level: 1, name: 'See an interview from both sides' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Reset demo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Demo perspective' })).not.toBeInTheDocument();
  });

  it('imports the sample .docx transcript and gets its unread reading with synchronous Outcome focus', () => {
    render(<DemoSimulation />);
    click('Or open a study as its researcher');
    place('Interviews');

    click('Import sample transcript (.docx)');
    const importOutcome = screen.getByText('Imported Interview 5 · English department chair (dept-chair-interview.docx). No reading yet.');
    expect(importOutcome).toHaveAttribute('data-outcome', 'done');
    expect(importOutcome).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    click('Get reading for 1 unread interview');
    const readingOutcome = screen.getByText('Interview 5 now has a reading, pre-written for this demo.');
    expect(readingOutcome).toHaveAttribute('data-outcome', 'done');
    expect(readingOutcome).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.queryByRole('button', { name: 'Get reading for 1 unread interview' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Interviews' })).getByRole('button', { name: /Interview 5 · English department chair/ }))
      .not.toHaveTextContent('No reading yet');
  });

  it('compares two readings and promotes a proposed code explicitly without dropping focus', () => {
    render(<DemoSimulation />);
    click('Or open a study as its researcher');
    place('Interviews');
    click('Import sample transcript (.docx)');
    click('Get reading for 1 unread interview');
    click(/Interview 5 · English department chair/);

    click('Compare with claude-sonnet-5-5');
    expect(screen.getByRole('heading', { level: 3, name: 'Compared with claude-sonnet-5-5' })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getAllByText('Pre-written for this demo. No model wrote this reading.')).toHaveLength(2);
    expect(screen.getByRole('list', { name: 'Passages each reading suggested' })).toHaveTextContent('Department norm · proposed');

    // Keeping the suggested passage puts the code in the matrix as proposed, without altering the codebook.
    click('Keep');
    expect(screen.getByRole('button', { name: 'Undo keep' })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);

    place('Analysis');
    const beforeMatrix = screen.getByRole('table', { name: 'Codes across interviews' });
    const proposedHeader = within(beforeMatrix).getByRole('rowheader', { name: /Department norm.*proposed/ });
    expect(proposedHeader).toHaveTextContent('Department norm · proposed');
    expect(proposedHeader.querySelector('span')).toHaveClass('text-ink-500');

    // Explicit promotion removes the proposed styling in both the comparison and matrix, and records it in analysis-protocol.md.
    place('Interviews');
    click(/Interview 5 · English department chair/);
    click('Add to codebook');
    const promotedOutcome = screen.getByText('Added “Department norm” to the codebook. Saved as version 2.');
    expect(promotedOutcome).toHaveAttribute('data-outcome', 'done');
    expect(promotedOutcome).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.queryByRole('button', { name: 'Add to codebook' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Passages each reading suggested' })).not.toHaveTextContent('· proposed');

    place('Analysis');
    const afterMatrix = screen.getByRole('table', { name: 'Codes across interviews' });
    expect(within(afterMatrix).queryByRole('rowheader', { name: /· proposed/ })).not.toBeInTheDocument();
    const promotedHeader = within(afterMatrix).getByRole('rowheader', { name: 'Department norm' });
    expect(promotedHeader.querySelector('span')).toHaveClass('font-bold', 'text-ink-900');
    expect(within(promotedHeader.closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['0', '0', '0', '1']);

    place('Files');
    select('analysis-protocol.md');
    expect(screen.getByLabelText('analysis-protocol.md preview')).toHaveTextContent('- **Department norm** (added by Kofi Mensah)');
    select('readings.csv');
    const readingsCsv = screen.getByLabelText('readings.csv preview').textContent!;
    expect(readingsCsv).toContain(
      '"interview","reference","source","requested_provider","requested_model","requested_effort","theme","evidence_turn"',
    );
    expect(readingsCsv).toContain(
      '"5","b47c1e93","imported","gemini","gemini-4-hydrogen","medium","One hallway needed shared habits, not one rule","4"',
    );
    expect(readingsCsv).toContain(
      '"5","b47c1e93","imported","claude","claude-sonnet-5-5","high","Assignment-level expectations replace blanket policy","6"',
    );
  });

  it('splits analysis models per task without nested Change/Done buttons and exports each thinking level in analysis-protocol.md', () => {
    render(<DemoSimulation />);
    click('Or open a study as its researcher');
    place('Analysis protocol');
    click('Change Analysis models');
    expect(screen.getByRole('heading', { level: 2, name: /Analysis models/ })).toHaveFocus();

    const openModelsStage = document.getElementById('demo-analysis-models')!;
    expect(within(openModelsStage).queryByRole('button', { name: /^(Change|Done)/ })).not.toBeInTheDocument();

    const sameCheckbox = screen.getByRole('checkbox', { name: 'Use the same model and thinking level for all analysis tasks' });
    expect(sameCheckbox).toBeChecked();
    fireEvent.click(sameCheckbox);
    expect(sameCheckbox).not.toBeChecked();

    fireEvent.change(document.getElementById('demo-analysis-reading-effort')!, { target: { value: 'high' } });
    fireEvent.change(document.getElementById('demo-analysis-crosscase-effort')!, { target: { value: 'xhigh' } });
    fireEvent.change(document.getElementById('demo-analysis-explore-effort')!, { target: { value: 'low' } });
    expect(within(openModelsStage).queryByRole('button', { name: /^(Change|Done)/ })).not.toBeInTheDocument();

    click('Save');
    expect(screen.getByText('Saved as version 2.')).toHaveFocus();

    place('Files');
    select('analysis-protocol.md');
    const preview = screen.getByLabelText('analysis-protocol.md preview').textContent!;
    expect(preview).toContain('- Reading model: gemini:gemini-4-hydrogen (high reasoning)');
    expect(preview).toContain('- Comparison model: gemini:gemini-4-hydrogen (xhigh reasoning)');
    expect(preview).toContain('- Explore model: gemini:gemini-4-hydrogen (low reasoning)');
  });
});
