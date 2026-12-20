import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DemoSimulation from '@/components/DemoSimulation';

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function place(name: string) {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Study' })).getByRole('button', { name }));
}

function pickReadingLists() {
  click(/Reading lists people actually return to/);
}

function completeProjectPath() {
  fireEvent.click(screen.getByTestId('demo-choice-project'));
  fireEvent.click(screen.getByTestId('demo-choice-project-context-lost'));
  fireEvent.click(screen.getByTestId('demo-choice-project-own-note'));
}

describe('DemoSimulation trace grammar', () => {
  it('unfolds Maya’s exact turn 4 and its question beside the interview, and returns focus to the citation on Escape', () => {
    render(<DemoSimulation />);
    pickReadingLists();
    click('I agree — start interview');
    completeProjectPath();

    const kept = screen.getByRole('region', { name: 'What the researcher keeps' });
    expect(within(kept).getByRole('heading', { name: 'Reading' })).toHaveFocus();
    const trigger = screen.getByRole('button', { name: 't.4' });
    const note = screen.getByRole('region', { name: 't.4' });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(note).toHaveTextContent('I had forgotten which project it was for, so opening it felt like work before the reading even started.');
    expect(note).toHaveTextContent(/when you came back, what got in the way/i);
    expect(note).toHaveTextContent('Scripted demo · Maya · turn 4');
    expect(screen.getByText(/^Reconstructing why the link was saved becomes part of the cost of reading it/)).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 't.4' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 't.4' })).toHaveTextContent(/forgotten which project it was for/i);
  });

  it('keeps status and log as siblings and never shows coordinates or marks during the participant interview', () => {
    const { container } = render(<DemoSimulation />);
    pickReadingLists();
    click('I agree — start interview');
    fireEvent.click(screen.getByTestId('demo-choice-project'));
    fireEvent.click(screen.getByTestId('demo-choice-project-context-lost'));

    const statuses = screen.getAllByRole('status');
    const logs = screen.getAllByRole('log');
    expect(statuses).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(statuses[0].parentElement).toBe(logs[0].parentElement);
    expect(within(logs[0]).getByText(/forgotten which project it was for/i)).toBeInTheDocument();
    expect(within(logs[0]).queryByText(/^t\. \d+$/)).not.toBeInTheDocument();
    expect(container.querySelector('mark')).toBeNull();
  });

  it('lands directly on the traced words from a reading or comparison and can replay Maya’s interview', () => {
    render(<DemoSimulation />);
    pickReadingLists();
    fireEvent.click(screen.getByTestId('demo-side-researcher'));
    click('Complete Interview 4 with sample answers');
    click(/Interview 4 · Maya/);

    click('Trace in transcript');
    const turn = screen.getByTestId('demo-evidence-turn');
    expect(turn).toHaveFocus();
    expect(turn.querySelector('.trace-draw')).toBeInTheDocument();
    expect(turn).toHaveTextContent('t. 4');
    expect(turn).toHaveTextContent(/forgotten which project/i);

    place('Analysis');
    click('Interview 3 · t.4');
    const citation = screen.getByRole('region', { name: 'Interview 3 · t.4' });
    fireEvent.click(within(citation).getByRole('button', { name: 'Trace in interview' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Interview 3' })).toBeInTheDocument();
    const engineerTurn = screen.getByTestId('demo-evidence-turn');
    expect(engineerTurn).toHaveFocus();
    expect(engineerTurn.querySelector('.trace-draw')).toBeInTheDocument();
    expect(engineerTurn).toHaveTextContent('I had to open five that looked alike');

    click('All interviews');
    expect(screen.getByRole('heading', { level: 1, name: 'Interviews' })).toHaveFocus();
    click(/Interview 4 · Maya/);
    click('Replay another path');
    expect(screen.getByTestId('demo-progress')).toHaveTextContent('Question 1 of 3');
    expect(screen.getByTestId('demo-progress')).not.toHaveTextContent('Path:');
    expect(screen.getByRole('group', { name: 'Choose Maya’s answer' })).toHaveFocus();
    expect(screen.queryByTestId('demo-evidence-turn')).not.toBeInTheDocument();
  });

  it('renders no icon SVGs in participant or researcher views', () => {
    const { container } = render(<DemoSimulation />);
    const noIcons = () => expect(container.querySelectorAll('svg')).toHaveLength(0);

    noIcons();
    pickReadingLists();
    noIcons();
    click('I agree — start interview');
    noIcons();
    completeProjectPath();
    noIcons();
    click('Continue to thank-you page');
    noIcons();
    click('Trace the quotation to turn 4');
    noIcons();
    for (const name of ['Overview', 'Interview protocol', 'Interviews', 'Analysis protocol', 'Analysis', 'Files']) {
      place(name);
      noIcons();
    }
  });

  it('traces citations from Ask about whole transcripts straight to the cited turn with synchronous focus', () => {
    render(<DemoSimulation />);
    click('Or open a study as its researcher');
    place('Interviews');
    click('Import sample transcript (.docx)');

    place('Analysis');
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    const question = 'How do teachers decide where generative AI stops in their classes?';
    click(question);

    expect(screen.getByRole('heading', { level: 3, name: question })).toHaveFocus();
    expect(screen.getByText(/Pre-written for this demo\. No model answered this question\./)).toBeInTheDocument();

    click('Interview 5 · t.6');
    const citation = screen.getByRole('region', { name: 'Interview 5 · t.6' });
    expect(citation).toHaveTextContent(/every teacher states on the assignment sheet what is allowed/i);
    fireEvent.click(within(citation).getByRole('button', { name: 'Trace in interview' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Interview 5' })).toBeInTheDocument();
    const traced = screen.getByTestId('demo-evidence-turn');
    expect(traced).toHaveFocus();
    expect(traced.querySelector('.trace-draw')).toBeInTheDocument();
    expect(traced).toHaveTextContent('t. 6');
    expect(traced).toHaveTextContent(/shared habit mattered more than a single department rule/i);
  });

  it('traces contrasting-reading turns to the transcript and renders zero SVGs across researcher-first v6.10 screens', () => {
    const { container } = render(<DemoSimulation />);
    const noIcons = () => expect(container.querySelectorAll('svg')).toHaveLength(0);

    click('Or open a study as its researcher');
    noIcons();
    place('Interviews');
    click('Import sample transcript (.docx)');
    noIcons();
    click('Get reading for 1 unread interview');
    noIcons();
    click(/Interview 5 · English department chair/);
    click('Compare with claude-sonnet-5-5');
    noIcons();
    click('t.4, trace in transcript');

    const traced = screen.getByTestId('demo-evidence-turn');
    expect(traced).toHaveFocus();
    expect(traced.querySelector('.trace-draw')).toBeInTheDocument();
    expect(traced).toHaveTextContent('t. 4');
    expect(traced).toHaveTextContent(/Drafting one rule for every grade fell apart/i);
    noIcons();

    place('Analysis protocol');
    click('Change Analysis models');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use the same model and thinking level for all analysis tasks' }));
    noIcons();
    place('Analysis');
    fireEvent.click(screen.getByRole('radio', { name: 'Ask about whole transcripts' }));
    click('Where did checking AI output create extra work for teachers?');
    noIcons();
    place('Files');
    fireEvent.click(screen.getByRole('radio', { name: 'readings.csv' }));
    noIcons();
  });
});
