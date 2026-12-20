import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import OverviewPage from '@/app/(researcher)/studies/[id]/page';
import AnalysisPage from '@/app/(researcher)/studies/[id]/analysis/page';
import FilesPage from '@/app/(researcher)/studies/[id]/files/page';
import InterviewPage from '@/app/(researcher)/studies/[id]/interviews/[n]/page';
import InterviewsPage from '@/app/(researcher)/studies/[id]/interviews/page';
import { ANA, fixturePorts } from '@/app/dev/shell/fixtures';
import { NewStudy } from '@/components/shell/NewStudy';
import { StudyPlace } from '@/components/shell/Study';
import { StudyFrame, TextLink } from '@/components/ui';
import { nextGround } from '@/lib/protocol/ground';
import { navigation } from './navigation';
import { inStudy, renderPage, renderStudyPage, SHELL_LOGOUT_URL } from './render';

vi.mock('next/navigation', async () => (await import('./navigation')).navigationMock());

const interview = (n: string) => (
  <Suspense>
    <InterviewPage params={Promise.resolve({ n })} />
  </Suspense>
);
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
/** The place has opened: its heading is there and has taken focus. A place may draw its frame again once its data arrives. */
const landedOn = (name: string) => vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name })).toHaveFocus());

const ALL_PLACE_LABELS = [
  'Overview',
  'Interview protocol',
  'Interviews',
  'Analysis protocol',
  'Analysis',
  'Files',
];

beforeEach(() => {
  // The root layout gives every page this title; a place keeps its own over it.
  document.title = 'OpenInterviewer';
  navigation.pathname = '/studies/study-classroom';
  navigation.search = '';
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('a study’s places', () => {
  it.each<[string, ReactNode, string]>([
    ['Overview', <OverviewPage key="overview" />, 'Overview'],
    ['Interview protocol', <StudyPlace key="interview-protocol" place="interview-protocol" />, 'Interview protocol'],
    ['Interviews', <InterviewsPage key="interviews" />, 'Interviews'],
    ['Interview 12', interview('12'), 'Interviews'],
    ['Analysis protocol', <StudyPlace key="analysis-protocol" place="analysis-protocol" />, 'Analysis protocol'],
    ['Analysis', <AnalysisPage key="analysis" />, 'Analysis'],
    ['Files', <FilesPage key="files" />, 'Files'],
  ])('%s has its own title and heading, focus lands on the heading, and its link is the current one', async (name, page, link) => {
    await act(async () => {
      renderStudyPage('study-classroom', page, fixturePorts('one', 'owner'));
    });
    await landedOn(name);
    expect(document.title).toBe(`${name} · Classroom AI, spring`);
    const places = within(screen.getByRole('navigation', { name: 'Study' })).getAllByRole('link');
    expect(places.map((place) => place.textContent)).toEqual(ALL_PLACE_LABELS);
    expect(places.filter((place) => place.getAttribute('aria-current') === 'page').map((place) => place.textContent)).toEqual([link]);
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('reads the study once for all of its places', async () => {
    const ports = fixturePorts('one', 'owner');
    const readStudy = vi.fn(ports.shell.readStudy);
    const counted = { ...ports, shell: { ...ports.shell, readStudy } };
    const { rerender } = renderStudyPage('study-classroom', <OverviewPage key="overview" />, counted);
    await heading('Overview');
    rerender(inStudy('study-classroom', <FilesPage key="files" />, counted));
    await landedOn('Files');
    expect(readStudy).toHaveBeenCalledTimes(1);
  });

  it('tells a reader once that they can read, shows the study’s state in words, and draws no control that writes', async () => {
    renderStudyPage('ward-handover', <OverviewPage />, fixturePorts('three'));
    await heading('Overview');
    expect(await screen.findByRole('region', { name: 'Participant links' })).toBeInTheDocument();
    expect(screen.getByText(/^Paused · You can read this project$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit|Save|Pause|Take participants|Make a link/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('lets an editor change the study’s name on Overview, updating the frame and browser title across places', async () => {
    const ports = fixturePorts('one', 'owner');
    const { rerender } = renderStudyPage('study-classroom', <OverviewPage key="overview" />, ports);
    await screen.findByRole('region', { name: 'Participant links' });

    const framing = screen.getByRole('region', { name: 'Study framing' });
    fireEvent.click(within(framing).getByRole('button', { name: 'Edit Study framing' }));
    fireEvent.change(within(framing).getByRole('textbox', { name: 'Study name' }), {
      target: { value: 'Classroom AI, summer' },
    });
    fireEvent.click(within(framing).getByRole('button', { name: 'Save' }));

    await screen.findByText('Study framing saved.');
    await vi.waitFor(() => expect(document.title).toBe('Overview · Classroom AI, summer'));

    rerender(inStudy('study-classroom', <FilesPage key="files" />, ports));
    await landedOn('Files');
    expect(document.title).toBe('Files · Classroom AI, summer');
  });

  it('previews a picked colour on Overview immediately, keeps the saved colour on other places until saved, and updates every place after Save', async () => {
    const ports = fixturePorts('one', 'owner');
    const { rerender } = renderStudyPage('study-classroom', <OverviewPage key="overview" />, ports);
    await screen.findByRole('region', { name: 'Participant links' });

    const frameEl = () => document.querySelector('[data-study]');
    const initialGround = frameEl()?.getAttribute('data-ground');
    const picked = initialGround === 'cobalt' ? { label: 'Marigold', value: 'marigold' } : { label: 'Cobalt', value: 'cobalt' };

    const framing = () => screen.getByRole('region', { name: 'Study framing' });
    fireEvent.click(within(framing()).getByRole('button', { name: 'Edit Study framing' }));
    fireEvent.click(within(framing()).getByRole('radio', { name: picked.label }));
    expect(frameEl()).toHaveAttribute('data-ground', picked.value);

    rerender(inStudy('study-classroom', <FilesPage key="files-unsaved" />, ports));
    await landedOn('Files');
    expect(frameEl()).toHaveAttribute('data-ground', initialGround!);

    rerender(inStudy('study-classroom', <OverviewPage key="overview-save" />, ports));
    await screen.findByRole('region', { name: 'Participant links' });
    fireEvent.click(within(framing()).getByRole('button', { name: 'Edit Study framing' }));
    fireEvent.click(within(framing()).getByRole('radio', { name: picked.label }));
    fireEvent.click(within(framing()).getByRole('button', { name: 'Save' }));
    await screen.findByText('Study framing saved.');

    rerender(inStudy('study-classroom', <FilesPage key="files-saved" />, ports));
    await landedOn('Files');
    await vi.waitFor(() => expect(frameEl()).toHaveAttribute('data-ground', picked.value));
  });

  it('shows the Files place inside the study’s frame', async () => {
    renderStudyPage('study-classroom', <FilesPage />, fixturePorts('one', 'owner'));
    await heading('Files');
    expect(screen.getByRole('button', { name: 'Download study archive' })).toBeInTheDocument();
    expect(screen.getByText('Taking participants')).toBeInTheDocument();
  });

  it('shows the Overview place, and a study paused there is "Paused" on the frame of its other places', async () => {
    const ports = fixturePorts('one', 'owner');
    const { rerender } = renderStudyPage('study-classroom', <OverviewPage key="overview" />, ports);
    const pause = await screen.findByRole('button', { name: 'Pause new interviews' });
    await vi.waitFor(() => expect(pause).toBeEnabled());
    fireEvent.click(pause);
    await screen.findByRole('button', { name: 'Take participants again' });
    rerender(inStudy('study-classroom', <FilesPage key="files" />, ports));
    await landedOn('Files');
    const frame = screen.getByRole('navigation', { name: 'Study' }).closest('header') as HTMLElement;
    await vi.waitFor(() => expect(within(frame).getByText('Paused')).toBeInTheDocument());
  });

  it('shows the Interviews place and one interview in the study’s frame, each at its own address', async () => {
    const ports = fixturePorts('one', 'reader');
    const { rerender } = renderStudyPage('study-classroom', <InterviewsPage key="interviews" />, ports);
    expect((await screen.findByText('Interview 12')).closest('a')).toHaveAttribute('href', '/studies/study-classroom/interviews/12');
    await act(async () => {
      rerender(inStudy('study-classroom', interview('12'), ports));
    });
    await landedOn('Interview 12');
    expect(await screen.findByText(/I teach English at a secondary school/)).toBeInTheDocument();
    expect(screen.getByText(/^Taking participants · You can read this project$/)).toBeInTheDocument();
  });

  it('shows the study’s memos on its Overview, with "Add a memo" only for someone who can edit', async () => {
    const { unmount } = renderStudyPage('study-classroom', <OverviewPage />, fixturePorts('one', 'editor'));
    const memos = (await screen.findByText('Memos on this study')).closest('section') as HTMLElement;
    expect(within(memos).getByText('Over to you for coding 13 to 20. I’ve done 1 to 12.')).toBeInTheDocument();
    expect(within(memos).getByRole('button', { name: 'Add a memo' })).toBeInTheDocument();
    unmount();

    renderStudyPage('study-classroom', <OverviewPage />, fixturePorts('one', 'reader'));
    const read = (await screen.findByText('Memos on this study')).closest('section') as HTMLElement;
    expect(within(read).getByText('Over to you for coding 13 to 20. I’ve done 1 to 12.')).toBeInTheDocument();
    expect(within(read).queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps its title when the page’s title is written again after it', async () => {
    renderStudyPage('study-classroom', <FilesPage />, fixturePorts('one', 'owner'));
    await landedOn('Files');
    document.title = 'OpenInterviewer';
    await vi.waitFor(() => expect(document.title).toBe('Files · Classroom AI, spring'));
  });

  it('supports a version-dependent heading callback on StudyPlace', async () => {
    renderStudyPage(
      'study-classroom',
      <StudyPlace
        place="interview-protocol"
        heading={(current) => `Interview protocol, version ${current.revision - 2}`}
      >
        {({ frame }) => (
          <StudyFrame {...frame}>
            <TextLink href="/studies/study-classroom/interview-protocol">Back to the current version</TextLink>
          </StudyFrame>
        )}
      </StudyPlace>,
      fixturePorts('one', 'owner'),
    );
    await landedOn('Interview protocol, version 3');
    expect(document.title).toBe('Interview protocol, version 3 · Classroom AI, spring');
    expect(await screen.findByRole('link', { name: 'Back to the current version' })).toHaveAttribute(
      'href',
      '/studies/study-classroom/interview-protocol',
    );
  });

  it('gives the same sentence for a study that is not there and one in a project the person is not in, naming neither', async () => {
    const ports = fixturePorts('three');
    const { unmount } = renderStudyPage('ward-handover', <InterviewsPage />, fixturePorts('one', 'editor'));
    await heading('Interviews');
    const sentence = `You’re signed in as ${ANA.email}, and no study at this address is open to that account.`;
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Studies' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Use another account' })).toHaveAttribute('href', SHELL_LOGOUT_URL);
    expect(screen.queryByRole('navigation', { name: 'Study' })).not.toBeInTheDocument();
    expect(document.title).toBe('Interviews · OpenInterviewer');
    unmount();

    renderStudyPage('no-such-study', <InterviewsPage />, ports);
    await heading('Interviews');
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByText(/Handover|Night-shift/)).not.toBeInTheDocument();
  });

  it('says when a study could not be loaded, and loads it on "Try again"', async () => {
    const ports = fixturePorts('one', 'owner');
    const readStudy = vi.fn(ports.shell.readStudy).mockResolvedValueOnce({ status: 'unavailable' });
    renderStudyPage('study-classroom', <OverviewPage />, { ...ports, shell: { ...ports.shell, readStudy } });
    expect(await screen.findByText('This study could not be loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await landedOn('Overview');
    expect(screen.getByRole('navigation', { name: 'Study' })).toBeInTheDocument();
  });
});

describe('a new study', () => {
  it('opens the doorway, creates the study at version 1 (paused), and hands off the chosen starting path', async () => {
    const ports = fixturePorts('empty', 'editor');
    const onSaved = vi.fn();
    renderPage(<NewStudy projectId="teachers-and-ai" onSaved={onSaved} />, ports);
    await landedOn('New study');
    expect(document.title).toBe('New study · OpenInterviewer');
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(screen.getByRole('radio', { name: 'Vermilion' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Cobalt' }));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(await ports.studies.listStudies({ projectId: 'teachers-and-ai' })).toEqual({ status: 'studies', studies: [] });

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Marking with AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Design interview protocol' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    const [createdId, destinationPath] = onSaved.mock.calls[0] as [string, string];
    expect(destinationPath).toBe(`/studies/${createdId}/interview-protocol`);
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    expect(
      listed.status === 'studies'
        && listed.studies.map((study) => [study.id, study.name, study.revision, study.ground, study.collecting]),
    ).toEqual([[createdId, 'Marking with AI', 1, 'cobalt', 'paused']]);
  });

  it('starts on a colour no other study in the project stands on', async () => {
    const ports = fixturePorts('one', 'owner');
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    if (listed.status !== 'studies') throw new Error(listed.status);
    const taken = listed.studies.map((study) => study.ground);
    renderPage(<NewStudy projectId="teachers-and-ai" onSaved={() => {}} />, ports);
    await landedOn('New study');
    const checked = within(screen.getByRole('group', { name: 'Color' })).getAllByRole('radio').filter((radio) => (radio as HTMLInputElement).checked);
    expect(checked.map((radio) => (radio as HTMLInputElement).value)).toEqual([nextGround(taken)]);
    expect(taken).not.toContain(nextGround(taken));
  });

  it('is not offered to a reader, or for a project the person is not in', async () => {
    const sentence = `You’re signed in as ${ANA.email}, and that account cannot start a study in a project at this address.`;
    const { unmount } = renderPage(<NewStudy projectId="teachers-and-ai" onSaved={() => {}} />, fixturePorts('empty', 'reader'));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Teachers and AI')).not.toBeInTheDocument();
    unmount();

    renderPage(<NewStudy projectId="someone-elses" onSaved={() => {}} />, fixturePorts('empty', 'editor'));
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });
});
