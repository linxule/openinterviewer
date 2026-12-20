import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DemoSimulation from '@/components/DemoSimulation';

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function place(name: string) {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Study' })).getByRole('button', { name }));
}

function openAsResearcher() {
  render(<DemoSimulation />);
  fireEvent.click(screen.getByTestId('demo-open-researcher'));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DemoSimulation from the researcher’s side', () => {
  it('opens Teachers at its Overview on the researcher side, with a way to every stage worth a first look', () => {
    openAsResearcher();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Researcher side', current: 'page' })).toBeInTheDocument();
    expect(screen.getAllByText('Teachers bringing generative AI into their lessons').length).toBeGreaterThan(0);

    click('Interviewer model and thinking');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview protocol' })).toHaveFocus();
    expect(document.getElementById('demo-interviewer')).toHaveAttribute('data-stage', 'open');

    place('Overview');
    click('Ask about whole transcripts');
    expect(screen.getByRole('heading', { level: 1, name: 'Analysis' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Ask about whole transcripts' })).toBeChecked();
  });

  it('edits the guide in place and goes straight from a settled stage to its model or thinking control', () => {
    openAsResearcher();
    place('Interview protocol');

    click('+ Add question');
    const added = screen.getByRole('textbox', { name: 'Follow-up 3' });
    expect(added).toHaveFocus();
    fireEvent.change(added, { target: { value: 'What would you tell a new teacher?' } });
    expect(screen.getByText(/asks only the first 3 questions/)).toBeInTheDocument();

    click('Move Follow-up 3 up');
    expect(screen.getByRole('textbox', { name: 'Follow-up 2' })).toHaveValue('What would you tell a new teacher?');
    expect(screen.getByRole('button', { name: 'Move Follow-up 2 up' })).toHaveFocus();
    click('Remove Follow-up 2');
    expect(screen.getByRole('textbox', { name: 'Follow-up 2' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Follow-up 2' })).toHaveValue('Where do you now draw the line on using it in your teaching?');
    expect(screen.queryByText(/asks only the first 3 questions/)).not.toBeInTheDocument();

    click('Change interviewer thinking level (Low thinking)');
    expect(document.getElementById('demo-interviewer')).toHaveAttribute('data-stage', 'open');
    expect(document.getElementById('demo-interviewer-effort')).toHaveFocus();
    fireEvent.keyDown(document.getElementById('demo-interviewer-effort')!, { key: 'Escape' });
    click('Change interviewer model (gemini-4-hydrogen)');
    expect(document.getElementById('demo-interviewer-model')).toHaveFocus();
  });

  it('imports the sample transcript, reads it, compares two models’ readings, and adds a proposed code to the codebook', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const read = vi.spyOn(Storage.prototype, 'getItem');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const { container } = render(<DemoSimulation />);
    fireEvent.click(screen.getByTestId('demo-open-researcher'));

    place('Interviews');
    expect(screen.getByText('dept-chair-interview.docx')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('demo-import-sample'));
    expect(screen.getByText('Imported Interview 5 · English department chair (dept-chair-interview.docx). No reading yet.')).toHaveFocus();
    const row = within(screen.getByRole('list', { name: 'Interviews' })).getByRole('button', { name: /Interview 5 · English department chair/ });
    expect(row).toHaveTextContent('Imported');
    expect(row).toHaveTextContent('No reading yet');
    expect(screen.queryByTestId('demo-import-sample')).not.toBeInTheDocument();

    place('Overview');
    expect(screen.getByText(/No reading yet: 1\./)).toBeInTheDocument();

    place('Interviews');
    click(/Interview 5 · English department chair/);
    expect(screen.getByText('No reading yet.')).toBeInTheDocument();
    click('Get pre-written reading');
    expect(screen.getByRole('heading', { level: 3, name: 'One hallway needed shared habits, not one rule' })).toHaveFocus();
    expect(within(document.getElementById('demo-reading')!).getByText('gemini-4-hydrogen')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('demo-compare-reading'));
    const comparison = screen.getByRole('heading', { level: 3, name: 'Compared with claude-sonnet-5-5' });
    expect(comparison).toHaveFocus();
    const marks = within(screen.getByRole('list', { name: 'Passages each reading suggested' })).getAllByRole('listitem');
    expect(marks.map((mark) => mark.textContent)).toEqual([
      'Only claude-sonnet-5-5 · t.4 · Professional discretion',
      'Only gemini-4-hydrogen · t.6 · Department norm · proposed',
    ]);
    fireEvent.click(within(marks[0]).getByRole('button', { name: 't.4, trace in transcript' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 5' })).toBeInTheDocument();
    expect(screen.getByTestId('demo-evidence-turn')).toHaveFocus();
    expect(screen.getByTestId('demo-evidence-turn')).toHaveTextContent('Drafting one rule for every grade fell apart');

    // Adding the proposed code saves it as a version; Keep stays the researcher's separate decision.
    click('Add to codebook');
    expect(screen.getByText('Added “Department norm” to the codebook. Saved as version 2.')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to codebook' })).not.toBeInTheDocument();
    place('Overview');
    expect(screen.getByText('Version 2')).toBeInTheDocument();

    expect(container.querySelector('svg')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('gets readings for imported interviews from the Interviews list in one step', () => {
    openAsResearcher();
    place('Interviews');
    fireEvent.click(screen.getByTestId('demo-import-sample'));
    fireEvent.click(screen.getByTestId('demo-run-unread'));
    expect(screen.getByText('Interview 5 now has a reading, pre-written for this demo.')).toHaveFocus();
    expect(screen.queryByTestId('demo-run-unread')).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Interviews' })).getByRole('button', { name: /Interview 5/ }))
      .not.toHaveTextContent('No reading yet');
  });

  it('adds codes proposed by readings from the codebook stage, and splits the analysis models per task', () => {
    openAsResearcher();
    place('Analysis protocol');
    click('Continue');
    // Every code the seeded readings gave is in the codebook already.
    expect(screen.queryByRole('region', { name: 'Proposed by a reading' })).not.toBeInTheDocument();

    place('Interviews');
    fireEvent.click(screen.getByTestId('demo-import-sample'));
    fireEvent.click(screen.getByTestId('demo-run-unread'));
    place('Analysis protocol');
    const proposed = screen.getByRole('region', { name: 'Proposed by a reading' });
    click('Add to codebook: Department norm');
    expect(within(proposed).getByText('Added “Department norm” to the codebook. Saved as version 2.')).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Code 7' })).toHaveValue('Department norm');
    expect(within(proposed).queryByRole('button', { name: /Add to codebook/ })).not.toBeInTheDocument();
    expect(within(document.getElementById('demo-codebook')!).queryByText('Changed')).not.toBeInTheDocument();

    click('Continue');
    const same = screen.getByRole('checkbox', { name: 'Use the same model and thinking level for all analysis tasks' });
    expect(same).toBeChecked();
    fireEvent.click(same);
    expect(same).not.toBeChecked();
    for (const task of ['Interview readings', 'Cross-case comparison', 'Transcript Q&A']) {
      expect(screen.getByRole('group', { name: task })).toBeInTheDocument();
    }
    fireEvent.change(document.getElementById('demo-analysis-explore-effort')!, { target: { value: 'high' } });
    click('Save');
    expect(document.getElementById('demo-analysis-models')).toHaveAttribute('data-stage', 'settled');
    click('Change Transcript Q&A thinking level (High thinking)');
    expect(document.getElementById('demo-analysis-explore-effort')).toHaveFocus();

    // The question's answer names the model the saved version set for questions.
    place('Analysis');
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    click('How do teachers decide where generative AI stops in their classes?');
    expect(screen.getByRole('heading', { level: 3, name: 'How do teachers decide where generative AI stops in their classes?' })).toHaveFocus();
    expect(screen.getByText(/High thinking/)).toBeInTheDocument();
  });

  it('answers only the questions it holds, cites the imported interview too, and traces each citation to its turn', () => {
    openAsResearcher();
    place('Interviews');
    fireEvent.click(screen.getByTestId('demo-import-sample'));
    place('Analysis');
    expect(screen.getAllByText('Supporting passages from 2 of 4 interviews')).toHaveLength(3);
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    expect(screen.queryByRole('table', { name: 'Codes across interviews' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    const question = 'How do teachers decide where generative AI stops in their classes?';
    click(question);
    expect(screen.getByRole('button', { name: question })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/No model answered this question/)).toBeInTheDocument();
    const citations = within(screen.getByRole('list', { name: `Citations: ${question}` }));
    expect(citations.getAllByRole('button', { name: /^Interview \d · t\.\d$/ }).map((button) => button.textContent))
      .toEqual(['Interview 1 · t.6', 'Interview 2 · t.6', 'Interview 3 · t.6', 'Interview 5 · t.6']);

    fireEvent.click(citations.getByRole('button', { name: 'Interview 5 · t.6' }));
    click('Trace in interview');
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 5' })).toBeInTheDocument();
    expect(screen.getByTestId('demo-evidence-turn')).toHaveFocus();
  });
});
