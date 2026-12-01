import { Suspense, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import OverviewPage from '@/app/(researcher)/studies/[id]/page.v6';
import AnalysisPage from '@/app/(researcher)/studies/[id]/analysis/page';
import FilesPage from '@/app/(researcher)/studies/[id]/files/page';
import InterviewPage from '@/app/(researcher)/studies/[id]/interviews/[n]/page';
import InterviewsPage from '@/app/(researcher)/studies/[id]/interviews/page';
import ProtocolPage from '@/app/(researcher)/studies/[id]/protocol/page';
import { ANA, fixturePorts } from '@/app/dev/shell/fixtures';
import { NewStudy } from '@/components/shell/NewStudy';
import { nextGround } from '@/lib/protocol/ground';
import { navigation } from './navigation';
import { inStudy, renderPage, renderStudyPage } from './render';

vi.mock('next/navigation', async () => (await import('./navigation')).navigationMock());

const interview = (n: string) => (
  <Suspense>
    <InterviewPage params={Promise.resolve({ n })} />
  </Suspense>
);
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
/** The place has opened: its heading is there and has taken focus. A place may draw its frame again once its data arrives. */
const landedOn = (name: string) => vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name })).toHaveFocus());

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
    ['Protocol', <ProtocolPage key="protocol" />, 'Protocol'],
    ['Interviews', <InterviewsPage key="interviews" />, 'Interviews'],
    ['Interview 12', interview('12'), 'Interviews'],
    ['Analysis', <AnalysisPage key="analysis" />, 'Analysis'],
    ['Files', <FilesPage key="files" />, 'Files'],
  ])('%s has its own title and heading, focus lands on the heading, and its link is the current one', async (name, page, link) => {
    // The interview's page waits for its address inside the render, so the render is awaited.
    await act(async () => {
      renderStudyPage('study-classroom', page, fixturePorts('one', 'owner'));
    });
    await landedOn(name);
    expect(document.title).toBe(`${name} · Classroom AI, spring`);
    const places = within(screen.getByRole('navigation', { name: 'Study' })).getAllByRole('link');
    expect(places.map((place) => place.textContent)).toEqual(['Overview', 'Protocol', 'Interviews', 'Analysis', 'Files']);
    expect(places.filter((place) => place.getAttribute('aria-current') === 'page').map((place) => place.textContent)).toEqual([link]);
    // The study's project is one link away, also for a one-study account.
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
    renderStudyPage('ward-handover', <ProtocolPage />, fixturePorts('three'));
    await heading('Protocol');
    expect(screen.getByText(/^Paused · You can read this project$/)).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Consent page' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows the Protocol place to an editor, and the frame takes the study’s new name when a version is saved', async () => {
    renderStudyPage('study-classroom', <ProtocolPage />, fixturePorts('one', 'owner'));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Study name' }), { target: { value: 'Classroom AI, summer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(document.title).toBe('Protocol · Classroom AI, summer'));
    // The place keeps its screen while the frame re-reads the study: its own words about the save are still there.
    expect(screen.getAllByText(/^Saved as version 6\./).length).toBeGreaterThan(0);
  });

<<<<<<< HEAD
  it('previews a picked colour on Protocol immediately, keeps the saved colour on other places until saved, and updates every place after Save', async () => {
    const ports = fixturePorts('one', 'owner');
    const { rerender } = renderStudyPage('study-classroom', <ProtocolPage key="protocol" />, ports);
    await screen.findByRole('textbox', { name: 'Study name' });
    const frameEl = () => document.querySelector('[data-study]');
    const initialGround = frameEl()?.getAttribute('data-ground');
    const picked = initialGround === 'cobalt' ? { label: 'Marigold', value: 'marigold' } : { label: 'Cobalt', value: 'cobalt' };

    fireEvent.click(screen.getByRole('radio', { name: picked.label }));
    expect(frameEl()).toHaveAttribute('data-ground', picked.value);

    rerender(inStudy('study-classroom', <OverviewPage key="overview" />, ports));
    await landedOn('Overview');
    expect(frameEl()).toHaveAttribute('data-ground', initialGround!);

    rerender(inStudy('study-classroom', <ProtocolPage key="protocol-return" />, ports));
    await screen.findByRole('textbox', { name: 'Study name' });
    expect(frameEl()).toHaveAttribute('data-ground', picked.value);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Saved as version 6\./);

    rerender(inStudy('study-classroom', <OverviewPage key="overview-saved" />, ports));
    await landedOn('Overview');
    await vi.waitFor(() => expect(frameEl()).toHaveAttribute('data-ground', picked.value));
  });

  it('says a place is not built yet inside the study’s frame', async () => {
||||||| parent of 8e6178a (fix(export,files): isolate dev actor outside Worker invocations and add files screenshot script)
  it('says a place is not built yet inside the study’s frame', async () => {
=======
  it('shows the Files place inside the study’s frame', async () => {
>>>>>>> 8e6178a (fix(export,files): isolate dev actor outside Worker invocations and add files screenshot script)
    renderStudyPage('study-classroom', <FilesPage />, fixturePorts('one', 'owner'));
    await heading('Files');
    expect(screen.getByRole('button', { name: 'Download study archive' })).toBeInTheDocument();
    expect(screen.getByText('Taking participants')).toBeInTheDocument();
  });

  it('shows the Overview place, and a study paused there is "Paused" on the frame of its other places', async () => {
    const ports = fixturePorts('one', 'owner');
    const { rerender } = renderStudyPage('study-classroom', <OverviewPage key="overview" />, ports);
    fireEvent.click(await screen.findByRole('button', { name: 'Pause new interviews' }));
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
    // Next writes the layout's title into the document after a navigation, later than the page's own effects.
    document.title = 'OpenInterviewer';
    await vi.waitFor(() => expect(document.title).toBe('Files · Classroom AI, spring'));
  });

  it('opens an earlier version at its own address, under its own title and heading', async () => {
    navigation.search = 'version=3';
    renderStudyPage('study-classroom', <ProtocolPage />, fixturePorts('one', 'owner'));
    await landedOn('Protocol, version 3');
    expect(document.title).toBe('Protocol, version 3 · Classroom AI, spring');
    expect(await screen.findByRole('link', { name: 'Back to the current version' })).toHaveAttribute('href', '/studies/study-classroom/protocol');
  });

  it('gives the same sentence for a study that is not there and one in a project the person is not in, naming neither', async () => {
    const ports = fixturePorts('three');
    // Chen's project, as someone who is not in it, answers as a missing study does.
    const { unmount } = renderStudyPage('ward-handover', <InterviewsPage />, fixturePorts('one', 'editor'));
    await heading('Interviews');
    const sentence = `You’re signed in as ${ANA.email}, and no study at this address is open to that account.`;
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Studies' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use another account' })).toBeInTheDocument();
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
  it('opens in Protocol with a name and the starting words, and its first save puts it in the project', async () => {
    const ports = fixturePorts('empty', 'editor');
    const onSaved = vi.fn();
    renderPage(<NewStudy projectId="teachers-and-ai" onSaved={onSaved} />, ports);
    await landedOn('New study');
    expect(document.title).toBe('New study · OpenInterviewer');
    expect(screen.getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(screen.getByRole('textbox', { name: 'Study name' })).toHaveValue('Untitled study');
    // The project's first study starts on the first colour, which the researcher can change before saving.
    expect(screen.getByRole('radio', { name: 'Vermilion' })).toBeChecked();
    expect(document.querySelector('[data-study]')).toHaveAttribute('data-ground', 'vermilion');
    fireEvent.click(screen.getByRole('radio', { name: 'Cobalt' }));
    expect(document.querySelector('[data-study]')).toHaveAttribute('data-ground', 'cobalt');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    // A study that is not stored has no other place to go to.
    expect(within(screen.getByRole('navigation', { name: 'Study' })).getAllByRole('link').map((link) => link.textContent)).toEqual(['Protocol']);
    // Nothing is stored before the first save.
    expect(await ports.studies.listStudies({ projectId: 'teachers-and-ai' })).toEqual({ status: 'studies', studies: [] });

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Marking with AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    expect(listed.status === 'studies' && listed.studies.map((study) => [study.id, study.name, study.revision, study.ground])).toEqual([
      [onSaved.mock.calls[0][0], 'Marking with AI', 1, 'cobalt'],
    ]);
  });

  it('starts on a colour no other study in the project stands on', async () => {
    const ports = fixturePorts('one', 'owner');
    const listed = await ports.studies.listStudies({ projectId: 'teachers-and-ai' });
    if (listed.status !== 'studies') throw new Error(listed.status);
    const taken = listed.studies.map((study) => study.ground);
    renderPage(<NewStudy projectId="teachers-and-ai" onSaved={() => {}} />, ports);
    await landedOn('New study');
    const checked = screen.getAllByRole('radio').filter((radio) => (radio as HTMLInputElement).checked);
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
