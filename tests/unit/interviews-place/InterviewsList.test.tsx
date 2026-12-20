import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import type { InterviewsPort } from '@/components/interviews/port';
import { ROLES, shellFor, STUDIES, type StudyName } from '@/app/dev/interviews/fixtures';
import { memoryPort } from '@/app/dev/interviews/memoryPort';

const HREF = '/studies/study-classroom/interviews';

function open(studyName: StudyName, wrap: (port: InterviewsPort) => InterviewsPort = (port) => port) {
  const study = STUDIES[studyName]();
  const asked: { words: string; afterNumber?: number }[] = [];
  const port = memoryPort(study, { person: ROLES.reader.me, role: 'read' });
  const counted: InterviewsPort = { ...port, searchInterviews: (input) => { asked.push({ words: input.words, afterNumber: input.afterNumber }); return port.searchInterviews(input); } };
  render(<InterviewsList frame={shellFor(study, 'reader', null).frame} port={wrap(counted)} href={HREF} />);
  return asked;
}

function search(words: string) {
  const form = screen.getByRole('search', { name: 'Search interviews' });
  fireEvent.change(within(form).getByRole('searchbox', { name: 'Search interviews' }), { target: { value: words } });
  fireEvent.click(within(form).getByRole('button', { name: 'Search' }));
}
const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('link');
const said = () => within(screen.getByRole('search')).getByRole('status');

describe('the Interviews list', () => {
  it('shows every kept interview as a link with its date and how it ended, newest first', async () => {
    open('day60');
    await screen.findByRole('list', { name: 'Interviews' });
    const links = rows('Interviews');
    // Sixty were kept and interview 7 was deleted: its number is not given to another.
    expect(links).toHaveLength(59);
    expect(screen.getByText('59 interviews')).toBeInTheDocument();
    expect(links[0]).toHaveAttribute('href', `${HREF}/60`);
    expect(links[0]).toHaveTextContent(/^Interview 60.*2026.*(Complete|Participant chose Finish|Time limit reached|Ended from the study page|Link revoked)$/);
    expect(links.map((link) => link.getAttribute('href'))).not.toContain(`${HREF}/7`);
    // A 5.x interview's record does not say how it ended.
    expect(links[links.length - 1]).toHaveTextContent(/^Interview 1.*Ending unknown$/);
    // The shell's heading is the page's one h1.
    expect(screen.getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent)).toEqual(['Interviews']);
  });

  it('says so when there is no interview yet', async () => {
    open('day1');
    expect(await screen.findByText('No interviews yet.')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('finds an interview by its number without asking the store for words', async () => {
    const asked = open('day60');
    await screen.findByRole('list', { name: 'Interviews' });
    search('12');
    expect(rows('Matching interviews').map((link) => link.getAttribute('href'))).toEqual([`${HREF}/12`]);
    expect(rows('Matching interviews')[0]).toHaveTextContent('by number');
    expect(said()).toHaveTextContent('1 interview matches “12”.');
    expect(asked).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Show all interviews' }));
    expect(rows('Interviews')).toHaveLength(59);
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('shows both interviews that share a participant reference and picks neither', async () => {
    open('day60');
    await screen.findByRole('list', { name: 'Interviews' });
    search('3F9A2C1E');
    expect(await screen.findByText('2 interviews match “3F9A2C1E”.')).toBeInTheDocument();
    const links = rows('Matching interviews');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([`${HREF}/31`, `${HREF}/12`]);
    expect(links[0]).toHaveTextContent('reference 3f9a2c1e');
    expect(links[1]).toHaveTextContent('reference 3f9a2c1e');
  });

  it('finds words that were said, through the store, and leads to the turn they were said in', async () => {
    const calls = open('day60');
    await screen.findByRole('list', { name: 'Interviews' });
    search('fed the rubric');
    const found = await screen.findByRole('link', { name: /fed the rubric/ });
    expect(found).toHaveAttribute('href', `${HREF}/12#turn-4`);
    // Cut before, where the turn has more; not after, where the excerpt reaches the turn's end.
    expect(found).toHaveTextContent(/^t\. 4… and my colleague showed me on a Friday afternoon how she fed the rubric in first\. By Monday I’d tried it on a set of thirty\.$/);
    // The participant's words keep their voice; the interviewer's stay in the interface's.
    expect(within(found).getByText('fed the rubric').closest('.font-serif')).not.toBeNull();
    search('talk to when');
    const asked = await screen.findAllByRole('link', { name: /talk to when/ });
    expect(within(asked[0]).getByText('talk to when').closest('.font-serif')).toBeNull();
    search('fed the rubric');
    await screen.findByRole('link', { name: /fed the rubric/ });
    expect(rows('Matching interviews')[0]).toHaveAttribute('href', `${HREF}/12`);
    expect(said()).toHaveTextContent('1 interview matches “fed the rubric”.');
    // Fifty-nine interviews, fifty to a call: the second call starts after the last interview of the first.
    expect(calls.filter((call) => call.words === 'fed the rubric').slice(0, 2)).toEqual([{ words: 'fed the rubric', afterNumber: undefined }, { words: 'fed the rubric', afterNumber: 51 }]);
  });

  it('shows the matches by number and reference when the words cannot be searched', async () => {
    open('day60', (port) => ({ ...port, searchInterviews: async () => ({ status: 'unavailable' }) }));
    await screen.findByRole('list', { name: 'Interviews' });
    search('3f9a');
    expect(await screen.findByText(/^What was said could not be searched\./)).toBeInTheDocument();
    expect(rows('Matching interviews').map((link) => link.getAttribute('href'))).toEqual([`${HREF}/31`, `${HREF}/12`]);
  });

  it('says how long a search for words can be, with nothing to try again', async () => {
    open('day60');
    await screen.findByRole('list', { name: 'Interviews' });
    search('rubric '.repeat(40));
    expect(await screen.findByText('Words to search for can be at most 200 characters. Matches by number and reference are shown.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('says in place when the interviews cannot be shown', async () => {
    open('day60', (port) => ({ ...port, listInterviews: async () => ({ status: 'held', reason: 'maintenance' }) }));
    expect(await screen.findByText(/^The installation is not showing interviews at the moment\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('follows nextCursor across pages of interviews', async () => {
    const cursors: Array<string | undefined> = [];
    open('day60', (port) => ({
      ...port,
      async listInterviews({ studyId, cursor }) {
        cursors.push(cursor);
        const full = await port.listInterviews({ studyId });
        if (full.status !== 'interviews') return full;
        if (!cursor) return { status: 'interviews', interviews: full.interviews.slice(0, 25), nextCursor: '25' };
        return { status: 'interviews', interviews: full.interviews.slice(25) };
      },
    }));
    await screen.findByRole('list', { name: 'Interviews' });
    expect(screen.getByText('59 interviews')).toBeInTheDocument();
    expect(cursors).toEqual([undefined, '25']);
  });

  it('opens Import transcript immediately on arrival with initialImportOpen when the person can edit, and keeps it absent for readers', async () => {
    const study = STUDIES.day1();
    const editorPort = memoryPort(study, { person: ROLES.editor.me, role: 'write' });
    const { unmount } = render(
      <InterviewsList
        frame={shellFor(study, 'editor', null).frame}
        port={editorPort}
        href={HREF}
        initialImportOpen
      />,
    );
    const importRegion = await screen.findByRole('region', { name: 'Import a transcript' });
    expect(importRegion).toBeInTheDocument();
    fireEvent.click(within(importRegion).getByRole('button', { name: 'Cancel' }));
    const openBtn = await screen.findByRole('button', { name: 'Import transcript' });
    expect(openBtn).toHaveFocus();
    unmount();

    const readerPort = memoryPort(study, { person: ROLES.reader.me, role: 'read' });
    render(
      <InterviewsList
        frame={shellFor(study, 'reader', null).frame}
        port={readerPort}
        href={HREF}
        initialImportOpen
      />,
    );
    expect(await screen.findByText('No interviews yet.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Import a transcript' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Import transcript' })).toBeNull();
  });

  it('displays quiet reading readiness facts and queues sequential readings for unread interviews with pending progress, rate-limit stop, and Outcome focus', async () => {
    const study = STUDIES.day10();
    const items = study.interviews.slice(0, 4).map((entry, idx) => ({
      ...entry.item,
      readingStatus: (['ready', 'failed', 'none', 'none'] as const)[idx],
    }));

    const requested: Array<{ interviewId: string; expectedGeneration: number; idempotencyKey: string }> = [];
    let releaseFirst: (() => void) | null = null;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let limitSecond = true;

    const basePort = memoryPort(study, { person: ROLES.editor.me, role: 'write' });
    const port: InterviewsPort = {
      ...basePort,
      listInterviews: async () => ({ status: 'interviews', interviews: items }),
      requestReading: async (input) => {
        requested.push({
          interviewId: input.interviewId,
          expectedGeneration: input.expectedGeneration,
          idempotencyKey: input.idempotencyKey,
        });
        if (requested.length === 1) {
          await firstGate;
          return { status: 'accepted', runId: 'run-1', generation: 1 };
        }
        if (limitSecond) {
          return { status: 'limited', retryAfterSeconds: 120 };
        }
        return { status: 'accepted', runId: 'run-2', generation: 1 };
      },
    };

    // Readers see the reading facts (including separate unread vs failed counts) but never see the batch request action (Law 6).
    const { unmount: unmountReader } = render(
      <InterviewsList frame={shellFor(study, 'reader', null).frame} port={port} href={HREF} />,
    );
    await screen.findByRole('list', { name: 'Interviews' });
    expect(screen.getByText('4 interviews')).toBeInTheDocument();
    expect(screen.getByText(/1 reading ready/)).toBeInTheDocument();
    expect(screen.getByText(/2 unread/)).toBeInTheDocument();
    expect(screen.getByText(/1 failed/)).toBeInTheDocument();
    const readerLinks = rows('Interviews');
    expect(readerLinks[0]).toHaveTextContent('No reading yet');
    expect(readerLinks[1]).toHaveTextContent('No reading yet');
    expect(readerLinks[2]).toHaveTextContent('Reading failed');
    expect(readerLinks[3]).toHaveTextContent('Reading ready');
    expect(screen.queryByRole('button', { name: /Get reading/ })).toBeNull();
    unmountReader();

    // Editors see "Get readings for 2 unread interviews" (failed interview is never lumped into unread) and sequential pending progress.
    render(<InterviewsList frame={shellFor(study, 'editor', null).frame} port={port} href={HREF} />);
    const batchButton = await screen.findByRole('button', { name: 'Get readings for 2 unread interviews' });
    fireEvent.click(batchButton);

    expect(await screen.findByRole('button', { name: 'Requesting 1 of 2…' })).toHaveAttribute('aria-busy', 'true');
    expect(requested).toHaveLength(1);
    expect(requested[0].expectedGeneration).toBe(0);

    // Release first reading; second hits rate limit and stops cleanly with focused Outcome.
    releaseFirst!();
    const limitedOutcome = await screen.findByText(
      'Asked for 1 reading. The installation’s limit on AI requests was reached, so 1 reading was not started — try again in 2 minutes.',
    );
    expect(limitedOutcome).toHaveFocus();
    expect(requested).toHaveLength(2);

    // First unread row updated to "Reading running"; remaining unread row stays "No reading yet" with singular button!
    const afterLimitLinks = rows('Interviews');
    expect(afterLimitLinks[0]).toHaveTextContent('Reading running');
    expect(afterLimitLinks[1]).toHaveTextContent('No reading yet');

    const singularButton = screen.getByRole('button', { name: 'Get reading for 1 unread interview' });
    const savedSecondKey = requested[1].idempotencyKey;
    limitSecond = false;
    fireEvent.click(singularButton);

    const doneOutcome = await screen.findByText('Asked for a reading for 1 interview.');
    expect(doneOutcome).toHaveFocus();
    expect(requested).toHaveLength(3);
    // Retrying after rate limit reuses the exact idempotencyKey for that unread interview.
    expect(requested[2].idempotencyKey).toBe(savedSecondKey);
    expect(screen.queryByRole('button', { name: /Get reading/ })).toBeNull();
    expect(screen.queryByText(/unread/)).toBeNull();
    expect(screen.getByText(/1 failed/)).toBeInTheDocument();
    expect(rows('Interviews')[1]).toHaveTextContent('Reading running');
  });
});
