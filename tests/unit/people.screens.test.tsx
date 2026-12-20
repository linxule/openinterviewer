import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import ResearcherLayout from '@/app/(researcher)/layout';
import {
  ANA,
  DANA,
  DEV_ORIGIN,
  DEV_TEAM_DOMAIN,
  createPeopleMemoryFixture,
  type PeopleAs,
  type PeopleFixture,
} from '@/app/dev/people/fixtures';
import { fixturePorts as shellFixturePorts } from '@/app/dev/shell/fixtures';
import OverviewPage from '@/app/(researcher)/studies/[id]/page';
import InterviewProtocolPage from '@/app/(researcher)/studies/[id]/interview-protocol/page';
import AnalysisProtocolPage from '@/app/(researcher)/studies/[id]/analysis-protocol/page';
import InterviewsPage from '@/app/(researcher)/studies/[id]/interviews/page';
import InterviewPage from '@/app/(researcher)/studies/[id]/interviews/[n]/page';
import AnalysisPage from '@/app/(researcher)/studies/[id]/analysis/page';
import FilesPage from '@/app/(researcher)/studies/[id]/files/page';
import { NotAMemberScreen, PeoplePortProvider, ProjectPage } from '@/components/people';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { StudyProvider } from '@/components/shell/Study';
import { PortsProvider } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import { ACCESS_TEAM_DOMAIN_ENV } from '@/lib/accessUrls';
import { clearInvocation, installInvocation } from '../fixtures/workerRuntime';
import { navigation } from './shell/navigation';

vi.mock('next/navigation', async () => (await import('./shell/navigation')).navigationMock());

const LOGOUT_URL = `https://${DEV_TEAM_DOMAIN}/cdn-cgi/access/logout`;

function renderPeople(fixture: PeopleFixture = 'project', as: PeopleAs = 'owner') {
  const { projectId, shellPorts, peoplePort } = createPeopleMemoryFixture(fixture, as);
  return render(
    <AccessSessionProvider teamDomain={DEV_TEAM_DOMAIN}>
      <PortsProvider value={shellPorts}>
        <PeoplePortProvider value={peoplePort}>
          <ResearcherShell>
            {fixture === 'no-project' ? (
              <NotAMemberScreen email={DANA.email} />
            ) : fixture === 'create-project' ? (
              <NotAMemberScreen
                email={ANA.email}
                installationOwner={ANA}
                port={peoplePort}
              />
            ) : (
              <ProjectPage projectId={projectId} port={peoplePort} origin={DEV_ORIGIN} />
            )}
          </ResearcherShell>
        </PeoplePortProvider>
      </PortsProvider>
    </AccessSessionProvider>,
  );
}

beforeEach(() => {
  document.title = 'OpenInterviewer';
  navigation.pathname = '/projects/teachers-and-ai';
  navigation.push.mockReset();
  localStorage.clear();
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

describe('Projects & People screens (Slice 17)', () => {
  it('never reveals a project name or owner to a non-member, and links sign-out to Cloudflare Access logout', async () => {
    const { unmount } = renderPeople('project', 'stranger');
    expect(await screen.findByRole('heading', { level: 1, name: 'Project' })).toBeInTheDocument();
    expect(
      await screen.findByText(
        'You’re signed in as outsider@uni.example, and no project at this address is open to that account.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Teachers and AI/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ana Silva/)).not.toBeInTheDocument();
    // Never asks a non-member for a display name.
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    const logoutLinks = screen.getAllByRole('link', { name: 'Sign out' });
    expect(logoutLinks.length).toBeGreaterThan(0);
    for (const link of logoutLinks) {
      expect(link).toHaveAttribute('href', LOGOUT_URL);
    }
    unmount();

    // Dedicated "no project yet" screen for an unknown signed-in email.
    renderPeople('no-project');
    expect(
      await screen.findByText(`You’re signed in as ${DANA.email}; ask the project owner to add that address.`),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Sign out' })[0]).toHaveAttribute('href', LOGOUT_URL);
  });

  it('prompts signed-in first-visit members for a display name on a sheet surface without placing h2 before h1', async () => {
    renderPeople('first-visit', 'editor');
    expect(await screen.findByRole('heading', { level: 1, name: 'Teachers and AI' })).toBeInTheDocument();
    const promptRegion = screen.getByRole('region', { name: 'Choose how your name appears' });
    expect(promptRegion.closest('[data-surface="sheet"]')).not.toBeNull();
    // h1 (PageHeading) remains the very first heading inside main.
    const mainHeadings = within(screen.getByRole('main')).getAllByRole('heading');
    expect(mainHeadings[0].tagName).toBe('H1');

    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: '  Dana Al-Mansoor ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));

    const outcome = await screen.findByText('Saved your name as Dana Al-Mansoor.');
    expect(outcome).toHaveFocus();
    const banner = screen.getByRole('banner');
    expect(await within(banner).findByRole('button', { name: 'Dana Al-Mansoor' })).toBeInTheDocument();
  });

  it('offers "Create project" to installation owners with no project yet', async () => {
    renderPeople('create-project', 'owner');
    fireEvent.change(await screen.findByLabelText('Project name'), {
      target: { value: 'Fieldwork 2027' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));

    const outcome = await screen.findByText('Created the project Fieldwork 2027.');
    expect(outcome).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Fieldwork 2027' })).toBeInTheDocument();
  });

  it('supports inviting on demand with LinkMade, changing roles, removing members, and atomic ownership handover inside folded settings', async () => {
    renderPeople('project', 'owner');
    const heading = await screen.findByRole('heading', { level: 1, name: 'Teachers and AI' });
    expect(heading).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download project' })).toHaveAttribute(
      'href',
      '/api/export/projects/teachers-and-ai',
    );
    // Quiet at rest: no redundant "Owner" caption under h1, no open admin inputs, no Law-5 lectures.
    expect(screen.getAllByText('Owner')).toHaveLength(1);
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('New owner')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move study' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Hand over ownership to another person before leaving/)).not.toBeInTheDocument();
    expect(screen.queryByText(/To delete this project, delete or move/)).not.toBeInTheDocument();

    // 1. Open "Add a person" on demand, verify cancel returns focus, then invite by email + role ("Can read").
    fireEvent.click(screen.getByRole('button', { name: 'Add a person' }));
    expect(screen.getByLabelText('Email address')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add a person' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Add a person' }));
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: '  Colleague@Uni.EDU ' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Can read' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add person' }));

    const expectedCopy =
      'Send colleague@uni.edu this address. They sign in with that email address.';
    expect(await screen.findByText(expectedCopy)).toBeInTheDocument();
    const inviteGroup = screen.getByRole('group', { name: expectedCopy });
    expect(inviteGroup).toHaveFocus();
    expect(within(inviteGroup).getByRole('textbox')).toHaveValue('https://study.uni.example/projects/teachers-and-ai');
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
    fireEvent.click(within(inviteGroup).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Add a person' })).toHaveFocus();

    // 2. Change Ben Okafor from Can edit to Can read (explicit visible text).
    const roleButton = screen.getByRole('button', { name: 'Change to Can read for Ben Okafor' });
    expect(roleButton).toHaveTextContent('Change to Can read');
    fireEvent.click(roleButton);
    const roleOutcome = await screen.findByText('Ben Okafor now has can read access.');
    expect(roleOutcome).toHaveFocus();

    // 3. Remove Chen Wei in place (no browser dialog).
    fireEvent.click(screen.getByRole('button', { name: 'Remove Chen Wei' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove access' }));
    const removeOutcome = await screen.findByText('Chen Wei’s project access was removed.');
    expect(removeOutcome).toHaveFocus();
    expect(screen.queryByText('Chen Wei')).not.toBeInTheDocument();

    // 4. Open folded Project settings: move a study, then transfer ownership to Ben Okafor.
    fireEvent.click(screen.getByRole('button', { name: 'Show Project settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move study' }));
    const moveButtons = screen.getAllByRole('button', { name: 'Move study' });
    fireEvent.click(moveButtons[moveButtons.length - 1]);
    expect(await screen.findByText('Moved Classroom AI, spring to Doctoral supervision.')).toHaveFocus();

    fireEvent.change(screen.getByLabelText('New owner'), { target: { value: 'person-ben' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make them owner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make owner' }));

    const handoverOutcome = await screen.findByText('Ben Okafor is now the owner. You can edit.');
    expect(handoverOutcome).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Add a person' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Project settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave this project' })).toBeInTheDocument();
  });

  it('renames a project and deletes an empty project in place inside folded settings', async () => {
    renderPeople('empty', 'owner');
    expect(await screen.findByRole('heading', { level: 1, name: 'Teachers and AI' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show Project settings' }));
    fireEvent.change(screen.getByLabelText('Project name'), {
      target: { value: 'Teachers and AI, autumn' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Renamed project to Teachers and AI, autumn.')).toHaveFocus();
    expect(screen.getByRole('heading', { level: 1, name: 'Teachers and AI, autumn' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete empty project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    expect(await screen.findByText('Deleted Teachers and AI, autumn.')).toHaveFocus();
  });

  it('lets an installation owner assign a new owner (including self-assignment) without dropping focus', async () => {
    const { unmount } = renderPeople('recovery', 'owner');
    expect(await screen.findByRole('heading', { level: 1, name: 'Night-shift nursing' })).toBeInTheDocument();
    expect(screen.getByText(/Owner: Chen Wei/)).toBeInTheDocument();
    expect(screen.getByText(/You are not a member of this project/)).toBeInTheDocument();
    // No studies, no download link, and no member list are shown.
    expect(screen.queryByRole('link', { name: 'Download project' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Studies' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'People' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('New owner’s email address'), {
      target: { value: 'successor@uni.example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Assign new owner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign owner' }));

    const assigned = await screen.findByText('successor@uni.example is now the owner of this project.');
    expect(assigned).toHaveFocus();
    unmount();

    // Self-assignment flips role to 'owner', hides the recovery section, and keeps focus on the outcome.
    renderPeople('recovery', 'owner');
    expect(await screen.findByRole('heading', { level: 1, name: 'Night-shift nursing' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New owner’s email address'), {
      target: { value: ANA.email },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Assign new owner' }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign owner' }));

    const selfAssigned = await screen.findByText('Ana Silva is now the owner of this project.');
    expect(selfAssigned).toHaveFocus();
    expect(screen.queryByRole('region', { name: 'Assign a project owner' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'People' })).toBeInTheDocument();
  });

  it('wires ResearcherLayout to runtime CF_ACCESS_TEAM_DOMAIN and renders Account menu on a sheet surface', async () => {
    const { projectId, shellPorts, peoplePort } = createPeopleMemoryFixture('project', 'owner');
    installInvocation(
      { [ACCESS_TEAM_DOMAIN_ENV]: 'uni-runtime.cloudflareaccess.com' },
      { kind: 'address', address: '203.0.113.10' },
    );

    const { unmount } = render(
      <PortsProvider value={shellPorts}>
        <PeoplePortProvider value={peoplePort}>
          <ResearcherLayout>
            <ProjectPage projectId={projectId} port={peoplePort} origin={DEV_ORIGIN} />
          </ResearcherLayout>
        </PeoplePortProvider>
      </PortsProvider>,
    );

    const banner = screen.getByRole('banner');
    const accountTrigger = await within(banner).findByRole('button', { name: 'Ana Silva' });
    // Registered people reach Sign out inside AccountMenu instead of duplicating it in TopBar.
    expect(within(banner).queryByRole('link', { name: 'Sign out' })).not.toBeInTheDocument();

    fireEvent.click(accountTrigger);
    const accountRegion = screen.getByRole('region', { name: 'Account' });
    expect(accountRegion).toHaveAttribute('data-surface', 'sheet');
    expect(within(accountRegion).getByRole('link', { name: 'Sign out' })).toHaveAttribute(
      'href',
      'https://uni-runtime.cloudflareaccess.com/cdn-cgi/access/logout',
    );
    unmount();

    // Without CF_ACCESS_TEAM_DOMAIN, no sign-out link or fallback button is rendered.
    vi.stubEnv('NODE_ENV', 'production');
    installInvocation({}, { kind: 'address', address: '203.0.113.10' });
    render(
      <PortsProvider value={shellPorts}>
        <ResearcherLayout>
          <div>unconfigured logout fixture</div>
        </ResearcherLayout>
      </PortsProvider>,
    );
    const unconfiguredTrigger = await within(screen.getByRole('banner')).findByRole('button', { name: 'Ana Silva' });
    fireEvent.click(unconfiguredTrigger);
    expect(screen.queryByRole('link', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('renders Installation once in the top bar for installation owners and never duplicates it in Account menu', async () => {
    const { unmount } = renderPeople('project', 'owner');
    const banner = screen.getByRole('banner');
    const accountTrigger = await within(banner).findByRole('button', { name: 'Ana Silva' });
    expect(within(banner).getByRole('link', { name: 'Installation' })).toHaveAttribute(
      'href',
      '/installation',
    );
    fireEvent.click(accountTrigger);

    const accountRegion = screen.getByRole('region', { name: 'Account' });
    expect(within(accountRegion).getByText(`Signed in as ${ANA.email}`)).toBeInTheDocument();
    expect(within(accountRegion).queryByRole('link', { name: 'Installation' })).not.toBeInTheDocument();
    expect(within(accountRegion).getByRole('link', { name: 'Sign out' })).toHaveAttribute(
      'href',
      LOGOUT_URL,
    );
    unmount();

    // Non-installation owner (editor) sees zero Installation links in bar or account menu.
    renderPeople('project', 'editor');
    const editorBanner = screen.getByRole('banner');
    const editorTrigger = await within(editorBanner).findByRole('button', { name: 'Ben Okafor' });
    expect(screen.queryByRole('link', { name: 'Installation' })).not.toBeInTheDocument();
    fireEvent.click(editorTrigger);
    expect(screen.queryByRole('link', { name: 'Installation' })).not.toBeInTheDocument();
  });

  it('shows zero write controls to Can read on the project page and across all study places, while allowing leaveProject', async () => {
    const { unmount } = renderPeople('project', 'reader');
    expect(await screen.findByRole('heading', { level: 1, name: 'Teachers and AI' })).toBeInTheDocument();
    expect(screen.getByText(/You can read this project/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download project' })).toBeInTheDocument();

    // Zero project/study/member write controls for Can read:
    expect(screen.queryByRole('link', { name: /New study/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Move study/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add a person/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add person/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change to Can/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make them owner/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Project settings' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Project name')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete empty project/i })).not.toBeInTheDocument();

    // Reader can leave the project (`leaveProject`).
    fireEvent.click(screen.getByRole('button', { name: 'Leave this project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave project' }));
    expect(await screen.findByText('You’ve left Teachers and AI.')).toHaveFocus();
    unmount();

    // Walk every study place as a reader: zero write buttons and zero paid-question boxes.
    const readerShellPorts = shellFixturePorts('one', 'reader');
    const studyPlaces = [
      { label: 'Overview', node: <OverviewPage /> },
      { label: 'Interview protocol', node: <InterviewProtocolPage /> },
      { label: 'Interviews', node: <InterviewsPage /> },
      {
        label: 'Interview 12',
        node: (
          <Suspense fallback={null}>
            <InterviewPage params={Promise.resolve({ n: '12' })} />
          </Suspense>
        ),
      },
      { label: 'Analysis protocol', node: <AnalysisProtocolPage /> },
      { label: 'Analysis', node: <AnalysisPage /> },
      { label: 'Files', node: <FilesPage /> },
    ];
    for (const place of studyPlaces) {
      let rendered!: ReturnType<typeof render>;
      await act(async () => {
        rendered = render(
          <PortsProvider value={readerShellPorts}>
            <ResearcherShell>
              <StudyProvider studyId="study-classroom">{place.node}</StudyProvider>
            </ResearcherShell>
          </PortsProvider>,
        );
      });
      expect(await screen.findByRole('heading', { level: 1, name: place.label })).toBeInTheDocument();
      expect(screen.getByText(/You can read this project/)).toBeInTheDocument();
      for (const forbidden of [
        /Save/i,
        /Try it/i,
        /Try interview/i,
        /Run test reading/i,
        /Pause/i,
        /End .* in progress/i,
        /Make a link/i,
        /Revoke/i,
        /Delete/i,
        /Get a new reading/i,
        /Add memo/i,
        /Mark a passage/i,
      ]) {
        expect(screen.queryByRole('button', { name: forbidden }), `${place.label}: ${forbidden}`).not.toBeInTheDocument();
      }
      rendered.unmount();
    }
  });

  it('guards moveStudy across folding Project settings and reopens to focus the outcome when it settles', async () => {
    const { projectId, shellPorts, peoplePort } = createPeopleMemoryFixture('project', 'owner');
    let releaseMove!: () => void;
    let moveCalls = 0;
    const baseMove = peoplePort.moveStudy.bind(peoplePort);
    vi.spyOn(peoplePort, 'moveStudy').mockImplementation(async (input) => {
      moveCalls += 1;
      await new Promise<void>((resolve) => {
        releaseMove = resolve;
      });
      return baseMove(input);
    });

    render(
      <AccessSessionProvider teamDomain={DEV_TEAM_DOMAIN}>
        <PortsProvider value={shellPorts}>
          <PeoplePortProvider value={peoplePort}>
            <ResearcherShell>
              <ProjectPage projectId={projectId} port={peoplePort} origin={DEV_ORIGIN} />
            </ResearcherShell>
          </PeoplePortProvider>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Teachers and AI' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Project settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move study' }));
    const confirmButtons = screen.getAllByRole('button', { name: 'Move study' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    expect(moveCalls).toBe(1);

    // Fold and reopen Project settings while the first move is still pending: a second attempt is ignored.
    fireEvent.click(screen.getByRole('button', { name: 'Hide Project settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show Project settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move study' }));
    const secondConfirm = screen.getAllByRole('button', { name: 'Move study' });
    fireEvent.click(secondConfirm[secondConfirm.length - 1]);
    expect(moveCalls).toBe(1);

    // Fold again before the pending move settles; settling reopens Project settings and focuses the outcome.
    fireEvent.click(screen.getByRole('button', { name: 'Hide Project settings' }));
    releaseMove();
    const outcome = await screen.findByText('Moved Classroom AI, spring to Doctoral supervision.');
    expect(outcome).toHaveFocus();
  });
});
