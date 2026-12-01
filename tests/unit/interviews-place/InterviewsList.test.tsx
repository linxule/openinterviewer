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
});
