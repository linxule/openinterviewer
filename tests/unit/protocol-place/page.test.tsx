import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import InterviewProtocolPage from '@/app/(researcher)/studies/[id]/interview-protocol/page';
import { fixturePorts } from '@/app/dev/shell/fixtures';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { StudyProvider } from '@/components/shell/Study';
import { PortsProvider } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import { navigation } from '../shell/navigation';

vi.mock('next/navigation', async () => (await import('../shell/navigation')).navigationMock());

afterEach(() => {
  navigation.pathname = '/studies';
  navigation.search = '';
});

describe('/studies/[id]/interview-protocol page', () => {
  it('renders InterviewProtocolPage with active Interview protocol segment, Download protocol (.md), and ?version=1 historical view', async () => {
    const ports = fixturePorts('one', 'owner');
    navigation.pathname = '/studies/study-classroom/interview-protocol';
    navigation.search = '';

    const { unmount } = render(
      <AccessSessionProvider teamDomain="team.cloudflareaccess.com">
        <PortsProvider value={ports}>
          <ResearcherShell>
            <StudyProvider studyId="study-classroom">
              <InterviewProtocolPage />
            </StudyProvider>
          </ResearcherShell>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Interview protocol' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Study' });
    const currentLink = within(nav).getByRole('link', { name: 'Interview protocol' });
    expect(currentLink).toHaveAttribute('aria-current', 'page');
    expect(currentLink).toHaveAttribute('href', '/studies/study-classroom/interview-protocol');
    expect(screen.getByRole('link', { name: 'Download protocol (.md)' }))
      .toHaveAttribute('href', '/api/export/studies/study-classroom?format=interview-protocol');
    unmount();

    navigation.search = 'version=1';
    render(
      <AccessSessionProvider teamDomain="team.cloudflareaccess.com">
        <PortsProvider value={ports}>
          <ResearcherShell>
            <StudyProvider studyId="study-classroom">
              <InterviewProtocolPage />
            </StudyProvider>
          </ResearcherShell>
        </PortsProvider>
      </AccessSessionProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Interview protocol, version 1' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Back to the current version' }))
      .toHaveAttribute('href', '/studies/study-classroom/interview-protocol');
  });
});
