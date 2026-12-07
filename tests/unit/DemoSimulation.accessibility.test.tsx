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

function beginInterview() {
  click('Begin participant walkthrough');
  click('I agree — start interview');
}

describe('DemoSimulation', () => {
  it('starts on the study ground, discloses the fiction, and enters consent before any answers', () => {
    const { container } = render(<DemoSimulation />);
    expect(container.querySelector('[data-ground="teal"]')).toBeInTheDocument();
    expect(container.querySelector('[data-surface="sheet"]')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: /see an interview from both sides/i })).toBeInTheDocument();
    const disclosure = screen.getByRole('complementary', { name: 'Demo disclosure' });
    expect(disclosure).toHaveTextContent(/maya is fictional/i);
    expect(disclosure).toHaveTextContent(/both sides run in browser memory/i);
    expect(screen.getByRole('group', { name: 'Demo perspective' })).toContainElement(
      screen.getByRole('button', { name: 'Participant side', pressed: true }),
    );
    expect(screen.queryByRole('button', { name: 'Reset demo' })).not.toBeInTheDocument();

    click('Begin participant walkthrough');
    expect(screen.getByRole('heading', { level: 1, name: 'Reading lists people actually return to' })).toHaveFocus();
    expect(screen.getByTestId('demo-consent-accept')).toHaveTextContent('I agree — start interview');
    expect(screen.queryByTestId('demo-progress')).not.toBeInTheDocument();

    select('中文');
    expect(screen.getByText(/本研究想了解/)).toBeInTheDocument();
    expect(screen.getByTestId('demo-consent-accept')).toHaveTextContent('我同意，开始访谈');
    select('Español');
    expect(screen.getByText(/Participar es tu decisión/)).toBeInTheDocument();
    click('Acepto — iniciar la entrevista');

    expect(screen.getByRole('status')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
    expect(screen.queryByTestId('demo-finish-early')).not.toBeInTheDocument();

    click('Reset demo');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('See an interview from both sides');
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    click('Begin participant walkthrough');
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
    expect(screen.getByTestId('demo-finish-complete')).toHaveFocus();
    click('See researcher reading');

    expect(screen.getByRole('heading', { level: 1, name: 'Interview 4' })).toHaveFocus();
    expect(screen.getByTestId('demo-insight-disclosure')).toHaveTextContent('No model analyzed Maya');
    expect(screen.getByRole('heading', { name: theme })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(quote);

    switchSide('participant');
    click('Continue to thank-you page');
    expect(screen.getByRole('heading', { level: 1, name: 'Thank you' })).toHaveFocus();
    expect(screen.getByText('4f8a2c91')).toBeInTheDocument();
    expect(screen.getByText(/\bComplete$/)).toBeInTheDocument();
    click('Open Interview 4 on the researcher side');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 4' })).toHaveFocus();
  });

  it('keeps a partial interview when Maya chooses Finish, but does not invent later evidence', () => {
    render(<DemoSimulation />);
    click('Begin participant walkthrough');
    select('Español');
    click('Acepto — iniciar la entrevista');
    choose('recommendation');
    click('Finish');

    expect(screen.getByRole('heading', { level: 1, name: 'Gracias' })).toHaveFocus();
    expect(screen.getByText(/Gracias por contarnos/)).toBeInTheDocument();
    expect(screen.getByText('4f8a2c91')).toBeInTheDocument();
    expect(screen.getByText(/Participant chose Finish$/)).toBeInTheDocument();
    click('Open Interview 4 on the researcher side');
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
    switchSide('researcher');
    place('Interviews');
    expect(within(screen.getByRole('list', { name: 'Kept interviews' })).getAllByRole('button')).toHaveLength(3);
    place('Files');
    expect(screen.getByLabelText('transcripts.md preview')).not.toHaveTextContent('4f8a2c91');

    switchSide('participant');
    click('Start again');
    click('I agree — start interview');
    expect(screen.getByRole('status')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByRole('status')).not.toHaveTextContent('Path:');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
  });

  it('offers the five places, toggles collection, and opens an example participant link in memory', () => {
    render(<DemoSimulation />);
    click('Open researcher workspace');
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toHaveFocus();
    expect(within(screen.getByRole('navigation', { name: 'Study' })).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['Overview', 'Protocol', 'Interviews', 'Analysis', 'Files']);
    expect(screen.getByText('Version 1')).toBeInTheDocument();
    expect(screen.getByText(/3 complete/)).toBeInTheDocument();
    expect(screen.getByText('Taking participants')).toBeInTheDocument();

    click('Pause collection');
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('Collection paused.')).toHaveFocus();
    click('Resume collection');
    expect(screen.getByText('Collection resumed.')).toHaveFocus();

    click('Take Interview 4 as participant');
    expect(screen.getByTestId('demo-consent-accept')).toBeInTheDocument();
    switchSide('researcher');
    expect(screen.getByText('Reader panel')).toBeInTheDocument();
    click('Create participant link');
    expect(screen.getByDisplayValue('https://demo.example/p/reader-panel-2')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /copy this participant link now/i })).toHaveFocus();
    click('Open as participant');
    expect(screen.getByTestId('demo-consent-accept')).toBeInTheDocument();
    switchSide('researcher');
    click('Done');
    expect(screen.queryByDisplayValue('https://demo.example/p/reader-panel-2')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create participant link' })).toHaveFocus();
    expect(screen.getByText('Reader panel 2')).toBeInTheDocument();
  });

  it('shares consent, color, guide edits, and thank-you text without losing an open interview', () => {
    const { container } = render(<DemoSimulation />);
    click('Begin participant walkthrough');
    switchSide('researcher');
    place('Protocol');
    expect(screen.getByRole('heading', { level: 1, name: 'Protocol' })).toHaveFocus();
    const preview = screen.getByRole('region', { name: 'What a participant reads' });
    select('中文');
    expect(preview).toHaveTextContent('我同意，开始访谈');
    select('English');

    click(/block 1 of 3,\s*this study asks/i);
    const clause = screen.getByRole('textbox', { name: 'Consent clause 1' });
    expect(clause).toHaveFocus();
    const newClause = 'We are studying how people find a saved article again.';
    fireEvent.change(clause, { target: { value: newClause } });
    expect(preview).toHaveTextContent(newClause);
    select('Cobalt');
    expect(container.querySelector('[data-study]')).toHaveAttribute('data-ground', 'cobalt');
    click('Save version');
    expect(screen.getByText('Saved as version 2.')).toHaveFocus();

    switchSide('participant');
    expect(screen.getByText(newClause)).toBeInTheDocument();
    expect(container.querySelector('[data-participant]')).toHaveAttribute('data-ground', 'cobalt');
    click('I agree — start interview');
    choose('project');
    switchSide('researcher');
    expect(screen.getByRole('heading', { level: 1, name: 'Protocol' })).toHaveFocus();
    click(/block 3 of 3,\s*what would help you decide/i);
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up 2' }), { target: { value: 'What would help you open it next week?' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Thank-you text' }), { target: { value: 'Thanks for sharing your reading habits.' } });
    place('Overview');
    expect(screen.getByText('Version 2')).toBeInTheDocument();
    switchSide('participant');
    expect(screen.getByRole('status')).toHaveTextContent('Question 2 of 3 · Path: Project context');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
    choose('project-moved-on');
    expect(within(screen.getByRole('log')).getByText('What would help you open it next week?')).toBeInTheDocument();
    choose('project-question');
    click('Continue to thank-you page');
    expect(screen.getByText('Thanks for sharing your reading habits.')).toBeInTheDocument();
    click('Open Interview 4 on the researcher side');
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/could not remember why i had saved it/i);
    expect(screen.getByText(/reconstructing purpose becomes part of the cost/i)).toBeInTheDocument();
  });

  it('loads the sample, searches by reference and words, and carries keeps, memos, and codes into analysis and files', () => {
    render(<DemoSimulation />);
    switchSide('researcher');
    place('Analysis');
    expect(screen.getAllByText('Supporting passages from 2 of 3 interviews')).toHaveLength(3);
    place('Overview');
    click('Complete Interview 4 with sample answers');
    expect(screen.getByRole('button', { name: /Interview 4 · Maya/ })).toHaveFocus();
    expect(screen.getByText(/4 complete/)).toBeInTheDocument();

    place('Protocol');
    fireEvent.change(screen.getByRole('textbox', { name: 'New code' }), { target: { value: 'Reading cue' } });
    click('Add code');
    expect(screen.getByText('Added “Reading cue” to the codebook.')).toHaveFocus();

    place('Interviews');
    const search = screen.getByRole('searchbox', { name: 'Search interviews' });
    for (const query of ['4', 'Interview 4', 'Maya', '4f8a2c91', 'which project it was for']) {
      fireEvent.change(search, { target: { value: query } });
      const matches = within(screen.getByRole('list', { name: 'Kept interviews' })).getAllByRole('button');
      expect(matches).toHaveLength(1);
      expect(matches[0]).toHaveTextContent('Interview 4 · Maya');
    }
    click(/Interview 4 · Maya/);
    expect(screen.getByText('Marked by Ana Silva:')).toBeInTheDocument();
    expect(screen.getByText('Suggested passage:')).toBeInTheDocument();
    click('Keep suggestion');
    expect(screen.getByText('Kept by Ana Silva:')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo keep' })).toHaveFocus();
    const text = 'Compare this note with the engineer’s incident cue.';
    fireEvent.change(screen.getByRole('textbox', { name: 'Memo' }), { target: { value: text } });
    switchSide('participant');
    expect(screen.getByTestId('demo-progress')).toHaveTextContent('Interview complete');
    switchSide('researcher');
    expect(screen.getByRole('textbox', { name: 'Memo' })).toHaveValue(text);
    click('Add memo');
    expect(screen.getByText('Memo added.')).toHaveFocus();
    expect(screen.getByText(text)).toBeInTheDocument();

    place('Analysis');
    expect(screen.getByText('Supporting passages from 3 of 4 interviews')).toBeInTheDocument();
    expect(screen.getAllByText('Supporting passages from 2 of 4 interviews')).toHaveLength(2);
    const matrix = screen.getByRole('table', { name: 'Code-by-interview matrix' });
    expect(within(matrix).getByRole('rowheader', { name: 'Reading cue' })).toBeInTheDocument();
    const proposed = within(matrix).getByRole('row', { name: /Intent at save time/ });
    expect(within(proposed).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['0', '0', '0', '1']);

    place('Files');
    expect(screen.getByLabelText('transcripts.md preview')).toHaveTextContent(text);
    expect(screen.getByLabelText('transcripts.md preview')).toHaveTextContent('4f8a2c91');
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
    expect(screen.getByRole('button', { name: 'Keep suggestion' })).toHaveFocus();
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
    switchSide('researcher');
    place('Protocol');
    const scope = container.querySelector('[data-researcher-scope]');
    const preview = screen.getByRole('region', { name: 'What a participant reads' });
    expect(scope).toHaveAttribute('data-theme', 'paper');
    expect(scope?.querySelector('script')).toBeNull();
    click('Night');
    expect(scope).toHaveAttribute('data-theme', 'night');
    expect(screen.getByRole('button', { name: 'Night' })).toHaveAttribute('aria-pressed', 'true');
    expect(preview).toHaveAttribute('data-theme', 'paper');
    // The demo's own bar is in the same Night as the researcher's pages under it.
    expect(screen.getByRole('link', { name: 'OpenInterviewer' }).closest('[data-theme]')).toHaveAttribute('data-theme', 'night');

    switchSide('participant');
    click('Begin participant walkthrough');
    expect(container.querySelector('[data-participant]')).toHaveAttribute('data-theme', 'paper');
    expect(screen.queryByRole('button', { name: 'Night' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'OpenInterviewer' }).closest('[data-theme]')).toHaveAttribute('data-theme', 'paper');
    switchSide('researcher');
    expect(container.querySelector('[data-researcher-scope]')).toHaveAttribute('data-theme', 'night');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem('oi-theme')).toBeNull();
  });
});
