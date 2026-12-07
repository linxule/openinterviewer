import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import StudiesPage from '@/app/(researcher)/studies/page';
import { CHEN, DANA_EMAIL, fixturePorts } from '@/app/dev/shell/fixtures';
import type { ResearcherPorts } from '@/components/shell/ports';
import { navigation } from './navigation';
import { renderPage, SHELL_LOGOUT_URL } from './render';

vi.mock('next/navigation', async () => (await import('./navigation')).navigationMock());

const project = (name: string) => screen.findByRole('region', { name });
const open = (ports: ResearcherPorts) => renderPage(<StudiesPage />, ports);

beforeEach(() => {
  // The root layout gives every page this title; a place keeps its own over it.
  document.title = 'OpenInterviewer';
  navigation.pathname = '/studies';
  navigation.push.mockReset();
});

describe('the Studies list', () => {
  it('shows one study under its project’s name, which links to the project, with a way to its people', async () => {
    open(fixturePorts('one', 'owner'));
    const teachers = await project('Teachers and AI');
    expect(within(teachers).getByRole('link', { name: 'Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai');
    expect(within(teachers).getByRole('link', { name: 'People in Teachers and AI' })).toHaveAttribute('href', '/projects/teachers-and-ai#people');
    const row = within(teachers).getByRole('link', { name: /Classroom AI, spring/ });
    expect(row).toHaveAttribute('href', '/studies/study-classroom');
    expect(row).toHaveTextContent('Taking participants · 3 in progress · 59 interviews');

    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Studies' })).toHaveFocus());
    expect(document.title).toBe('Studies · OpenInterviewer');
  });

  it('offers "New study" where the person can edit, and tells a reader once that they can read', async () => {
    open(fixturePorts('three'));
    const own = await project('Teachers and AI');
    const edited = await project('Doctoral supervision');
    const read = await project('Night-shift nursing');

    expect(within(own).getByRole('link', { name: 'New study in Teachers and AI' })).toHaveAttribute('href', '/studies/new?project=teachers-and-ai');
    expect(within(own).queryByText(/Owner:/)).not.toBeInTheDocument();
    expect(within(edited).getByRole('link', { name: 'New study in Doctoral supervision' })).toBeInTheDocument();
    expect(within(edited).getByText('Owner: Ben Okafor')).toBeInTheDocument();

    expect(read).toHaveTextContent('Owner: Chen Wei · You can read this project');
    expect(within(read).queryByRole('link', { name: /New study/ })).not.toBeInTheDocument();
    expect(within(read).getByRole('link', { name: /Handover on the ward/ })).toHaveTextContent('Paused · No interviews yet');
    expect(within(edited).getByRole('link', { name: /Supervision meetings, year one/ })).toHaveTextContent('Taking participants · No interviews yet');

    // Not an installation owner: nothing offers a project.
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
    for (const button of screen.getAllByRole('button')) expect(button).toBeEnabled();
  });

  it('lets an installation owner with no project create one, then start a study in it', async () => {
    open(fixturePorts('none'));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Project name' }), { target: { value: '  Teachers and AI ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    const created = await project('Teachers and AI');
    // Said once, where focus lands, and never also spoken by a live region.
    expect(document.activeElement).toHaveTextContent('Created the project Teachers and AI.');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(within(created).getByRole('link', { name: 'Teachers and AI' })).toBeInTheDocument();
    expect(within(created).getByText('No study in this project yet.')).toBeInTheDocument();
    expect(within(created).getByRole('link', { name: 'New study in Teachers and AI' })).toHaveAttribute('href', '/studies/new?project=project-1');
    // A second project is one more action, not a form standing open.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create project' })).toBeInTheDocument();
  });

  it('shows "New study" to an editor of a project with no study, and only the sentence to a reader', async () => {
    const { unmount } = open(fixturePorts('empty', 'editor'));
    const asEditor = await project('Teachers and AI');
    expect(within(asEditor).getByText('No study in this project yet.')).toBeInTheDocument();
    expect(within(asEditor).getByRole('link', { name: 'New study in Teachers and AI' })).toBeInTheDocument();
    unmount();

    open(fixturePorts('empty', 'reader'));
    const asReader = await project('Teachers and AI');
    expect(within(asReader).getByText('No study in this project yet.')).toBeInTheDocument();
    expect(within(asReader).queryByRole('link', { name: /New study/ })).not.toBeInTheDocument();
  });

  it('shows an installation owner a project they are not in by its name and owner only', async () => {
    const ports = fixturePorts('one', 'owner');
    const listStudies = vi.fn(ports.studies.listStudies);
    const listProjects: ResearcherPorts['studies']['listProjects'] = async () => {
      const listed = await ports.studies.listProjects();
      if (listed.status !== 'projects') return listed;
      const theirs = { id: 'night-shift-nursing', name: 'Night-shift nursing', owner: CHEN, role: null, createdAt: 0, updatedAt: 0 };
      return { status: 'projects', projects: [...listed.projects, theirs] };
    };
    open({ ...ports, studies: { ...ports.studies, listProjects, listStudies } });
    const theirs = await project('Night-shift nursing');
    expect(within(theirs).getByRole('link', { name: 'Night-shift nursing' })).toHaveAttribute('href', '/projects/night-shift-nursing');
    expect(theirs).toHaveTextContent('Owner: Chen Wei · You are not a member of this project');
    expect(within(theirs).getAllByRole('link')).toHaveLength(1);
    expect(listStudies.mock.calls.map(([input]) => input.projectId)).toEqual(['teachers-and-ai']);
  });

  it('says a sign-in has ended in those words, never as a storage fault', async () => {
    const ports = fixturePorts('one', 'owner');
    open({ ...ports, studies: { ...ports.studies, listProjects: async () => ({ status: 'signed-out' }) } });
    expect(await screen.findByText('You’ve been signed out.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(navigation.push).toHaveBeenCalledWith('/studies');
    expect(screen.queryByText(/Storage Not Configured|could not be loaded/i)).not.toBeInTheDocument();
    // The bar no longer claims anyone is signed in.
    expect(within(screen.getByRole('banner')).queryByText('Ana Silva')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('tells someone with no project which address to give an owner, and asks them for nothing', async () => {
    open(fixturePorts('stranger'));
    expect(await screen.findByText(`You’re signed in as ${DANA_EMAIL}; ask the project owner to add that address.`)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Use another account' })).toHaveAttribute('href', SHELL_LOGOUT_URL);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create project' })).not.toBeInTheDocument();
  });

  it('says when the studies could not be loaded, and loads them on "Try again"', async () => {
    const ports = fixturePorts('one', 'owner');
    const listProjects = vi.fn(ports.studies.listProjects).mockResolvedValueOnce({ status: 'unavailable' });
    open({ ...ports, studies: { ...ports.studies, listProjects } });
    expect(await screen.findByText('Your studies could not be loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await project('Teachers and AI')).toBeInTheDocument();
  });

  it('checks, and never sends again, when a project may or may not have been created', async () => {
    const ports = fixturePorts('none');
    const createProject = vi.fn(async (input: { name: string }) => {
      await ports.studies.createProject(input);
      return { status: 'ambiguous' as const };
    });
    open({ ...ports, studies: { ...ports.studies, createProject } });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Project name' }), { target: { value: 'Teachers and AI' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText('We couldn’t confirm whether the project was created.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create project' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await project('Teachers and AI')).toBeInTheDocument();
    expect(createProject).toHaveBeenCalledTimes(1);
  });
});
