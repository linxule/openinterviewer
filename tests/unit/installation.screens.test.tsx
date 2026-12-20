import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import {
  DEV_INSTALLATION_TEAM_DOMAIN,
  createInstallationMemoryFixture,
  type InstallationFixture,
} from '@/app/dev/installation/fixtures';
import {
  InstallationPage,
  InstallationPortProvider,
  READINESS_ERROR_WORDS,
  describeReadinessError,
} from '@/components/installation';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { PortsProvider } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import type { DeploymentConfigError } from '@/lib/deploymentConfig';
import { navigation } from './shell/navigation';

vi.mock('next/navigation', async () => (await import('./shell/navigation')).navigationMock());

function renderInstallation(fixture: InstallationFixture = 'ready') {
  const created = createInstallationMemoryFixture(fixture);
  const view = render(
    <AccessSessionProvider teamDomain={DEV_INSTALLATION_TEAM_DOMAIN}>
      <PortsProvider value={created.shellPorts}>
        <InstallationPortProvider value={created.installationPort}>
          <ResearcherShell>
            <InstallationPage port={created.installationPort} />
          </ResearcherShell>
        </InstallationPortProvider>
      </PortsProvider>
    </AccessSessionProvider>,
  );
  return { ...created, ...view };
}

beforeEach(() => {
  document.title = 'OpenInterviewer';
  navigation.pathname = '/installation';
  navigation.push.mockReset();
  localStorage.clear();
});

describe('Installation owner page & Copy study (Slice 24)', () => {
  it('blocks non-installation owners from reaching Installation without calling installation ports', async () => {
    const created = createInstallationMemoryFixture('non-owner');
    const readSpy = vi.spyOn(created.installationPort, 'readReadiness');
    const ownersSpy = vi.spyOn(created.installationPort, 'listInstallationOwners');

    render(
      <PortsProvider value={created.shellPorts}>
        <ResearcherShell>
          <InstallationPage port={created.installationPort} />
        </ResearcherShell>
      </PortsProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Installation' })).toBeInTheDocument();
    expect(
      await screen.findByText(
        'You’re signed in as ben.okafor@uni.example, and only an installation owner can open Installation.',
      ),
    ).toBeInTheDocument();
    expect(readSpy).not.toHaveBeenCalled();
    expect(ownersSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Readiness' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Sample study' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Copy a study' })).not.toBeInTheDocument();
  });

  it('renders every readiness error in plain human words and never leaks raw snake_case codes', async () => {
    for (const [code, words] of Object.entries(READINESS_ERROR_WORDS)) {
      expect(describeReadinessError(code as DeploymentConfigError)).toBe(words);
      expect(words).not.toMatch(/_/);
      expect(words.length).toBeGreaterThan(15);
    }

    renderInstallation('not-ready');
    const readiness = await screen.findByRole('region', { name: 'Readiness' });
    expect(within(readiness).getByText('The Cloudflare AI Gateway token is missing.')).toBeInTheDocument();
    expect(within(readiness).getByText('The API key for the default model provider is missing.')).toBeInTheDocument();
    expect(readiness.textContent).not.toContain('missing_cf_ai_gateway_token');
    expect(readiness.textContent).not.toContain('missing_ai_provider_key');
  });

  it('seeds and clears the sample study with inline confirmation and focus movement', async () => {
    renderInstallation('ready');
    const sampleSection = await screen.findByRole('region', { name: 'Sample study' });
    expect(within(sampleSection).getByText('The sample study is not loaded.')).toBeInTheDocument();

    fireEvent.click(within(sampleSection).getByRole('button', { name: 'Load sample study' }));
    const seededOutcome = await screen.findByText('Loaded the sample study into Sample project.');
    expect(seededOutcome).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Open sample study' })).toHaveAttribute(
      'href',
      '/studies/demo-study-adaptive-self',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Remove sample study' }));
    // ConfirmInPlace confirm button
    const confirmButtons = screen.getAllByRole('button', { name: 'Remove sample study' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    const clearedOutcome = await screen.findByText('Removed the sample study.');
    expect(clearedOutcome).toHaveFocus();
    expect(screen.getByText('The sample study is not loaded.')).toBeInTheDocument();
  });

  it('adds installation owners on demand and removes installation owners without a Law-5 lecture when one remains', async () => {
    renderInstallation('ready');
    const ownersSection = await screen.findByRole('region', { name: 'Installation owners' });
    expect(within(ownersSection).getByText('Ana Silva')).toBeInTheDocument();
    expect(within(ownersSection).getByText('Elena Rostova')).toBeInTheDocument();
    expect(within(ownersSection).queryByLabelText('Email address')).not.toBeInTheDocument();

    // Remove Elena Rostova -> only Ana Silva remains, so Remove disappears cleanly.
    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Remove Elena Rostova' }));
    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Remove installation owner' }));

    const removedOutcome = await screen.findByText('Removed Elena Rostova as an installation owner.');
    expect(removedOutcome).toHaveFocus();
    expect(within(ownersSection).queryByRole('button', { name: /Remove/i })).not.toBeInTheDocument();
    expect(within(ownersSection).queryByText('At least one installation owner is kept.')).not.toBeInTheDocument();

    // Open "Add an installation owner" on demand, verify cancel returns focus, then add by email.
    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Add an installation owner' }));
    expect(within(ownersSection).getByLabelText('Email address')).toHaveFocus();
    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Cancel' }));
    expect(within(ownersSection).getByRole('button', { name: 'Add an installation owner' })).toHaveFocus();

    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Add an installation owner' }));
    fireEvent.change(within(ownersSection).getByLabelText('Email address'), {
      target: { value: 'ops.lead@uni.example' },
    });
    fireEvent.click(within(ownersSection).getByRole('button', { name: 'Add installation owner' }));

    const addedOutcome = await screen.findByText('Added ops.lead@uni.example as an installation owner.');
    expect(addedOutcome).toHaveFocus();
    expect(within(ownersSection).getByText('ops.lead@uni.example')).toBeInTheDocument();
    expect(within(ownersSection).queryByLabelText('Email address')).not.toBeInTheDocument();
  });

  it('copies an existing study protocol into a chosen project after opening folded Copy a study', async () => {
    const { copiedStudies } = renderInstallation('ready');
    const copySection = await screen.findByRole('region', { name: 'Copy a study' });
    expect(within(copySection).queryByLabelText('New study name')).not.toBeInTheDocument();

    fireEvent.click(within(copySection).getByRole('button', { name: 'Show Copy a study' }));
    fireEvent.change(within(copySection).getByLabelText('Destination project'), {
      target: { value: 'doctoral-supervision' },
    });
    fireEvent.change(within(copySection).getByLabelText('New study name'), {
      target: { value: 'Classroom AI, autumn cohort' },
    });
    fireEvent.click(within(copySection).getByRole('button', { name: 'Copy study' }));

    const outcome = await screen.findByText(
      'Copied study as Classroom AI, autumn cohort in Doctoral supervision.',
    );
    expect(outcome).toHaveFocus();
    expect(copiedStudies).toHaveLength(1);
    expect(copiedStudies[0].protocol.name).toBe('Classroom AI, autumn cohort');
    expect(copiedStudies[0].protocol.researchQuestion).toBe(
      'How do secondary teachers decide when an AI tool belongs in a lesson?',
    );
    expect(copiedStudies[0].protocol.reading.codebook).toEqual([
      {
        id: 'code-prep',
        label: 'Lesson preparation',
        definition: 'Planning tasks outside class time',
        addedBy: 'person-ana',
      },
    ]);
    expect(screen.getByRole('link', { name: 'Open new study protocol' })).toHaveAttribute(
      'href',
      `/studies/${copiedStudies[0].studyId}/interview-protocol`,
    );
  });

  it('retains the exact pending studyId, idempotencyKey and protocol when retrying Copy study after a lost reply', async () => {
    const created = createInstallationMemoryFixture('ready');
    const calls: Array<{ studyId: string; idempotencyKey: string; name: string }> = [];
    let attempt = 0;
    const baseSave = created.installationPort.saveRevision.bind(created.installationPort);
    vi.spyOn(created.installationPort, 'saveRevision').mockImplementation(async (input) => {
      attempt += 1;
      calls.push({ studyId: input.studyId, idempotencyKey: input.idempotencyKey, name: input.protocol.name });
      if (attempt === 1) return { status: 'ambiguous' };
      return baseSave(input);
    });

    render(
      <AccessSessionProvider teamDomain={DEV_INSTALLATION_TEAM_DOMAIN}>
        <PortsProvider value={created.shellPorts}>
          <InstallationPortProvider value={created.installationPort}>
            <ResearcherShell>
              <InstallationPage port={created.installationPort} />
            </ResearcherShell>
          </InstallationPortProvider>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    const copySection = await screen.findByRole('region', { name: 'Copy a study' });
    fireEvent.click(within(copySection).getByRole('button', { name: 'Show Copy a study' }));
    fireEvent.change(within(copySection).getByLabelText('New study name'), {
      target: { value: 'Idempotent copy' },
    });
    fireEvent.click(within(copySection).getByRole('button', { name: 'Copy study' }));
    await screen.findByRole('button', { name: 'Copy study' });

    fireEvent.click(within(copySection).getByRole('button', { name: 'Copy study' }));
    await screen.findByText(/Copied study as Idempotent copy/);

    expect(calls).toHaveLength(2);
    expect(calls[1].studyId).toBe(calls[0].studyId);
    expect(calls[1].idempotencyKey).toBe(calls[0].idempotencyKey);
    expect(calls[1].name).toBe(calls[0].name);
  });

  it('reopens Copy a study and focuses the copied outcome if folded while Copy study is in flight', async () => {
    const created = createInstallationMemoryFixture('ready');
    let releaseSave!: () => void;
    const baseSave = created.installationPort.saveRevision.bind(created.installationPort);
    vi.spyOn(created.installationPort, 'saveRevision').mockImplementation(async (input) => {
      await new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return baseSave(input);
    });

    render(
      <AccessSessionProvider teamDomain={DEV_INSTALLATION_TEAM_DOMAIN}>
        <PortsProvider value={created.shellPorts}>
          <InstallationPortProvider value={created.installationPort}>
            <ResearcherShell>
              <InstallationPage port={created.installationPort} />
            </ResearcherShell>
          </InstallationPortProvider>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    const copySection = await screen.findByRole('region', { name: 'Copy a study' });
    fireEvent.click(within(copySection).getByRole('button', { name: 'Show Copy a study' }));
    fireEvent.change(within(copySection).getByLabelText('New study name'), {
      target: { value: 'Folded copy' },
    });
    fireEvent.click(within(copySection).getByRole('button', { name: 'Copy study' }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    fireEvent.click(within(copySection).getByRole('button', { name: 'Hide Copy a study' }));
    expect(within(copySection).queryByLabelText('New study name')).not.toBeInTheDocument();

    releaseSave();
    const outcome = await within(copySection).findByText(/Copied study as Folded copy/);
    expect(outcome).toHaveFocus();
  });
});
