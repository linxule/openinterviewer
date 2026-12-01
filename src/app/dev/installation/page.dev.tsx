'use client';

// Development only: Installation owner page over synthetic in-memory fixtures.
//
//   /dev/installation?fixture=ready|not-ready|sample-loaded|non-owner

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { InstallationPage, InstallationPortProvider } from '@/components/installation';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { PortsProvider } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import {
  DEV_INSTALLATION_TEAM_DOMAIN,
  INSTALLATION_FIXTURES,
  createInstallationMemoryFixture,
  type InstallationFixture,
} from './fixtures';

function DevInstallationContent() {
  const params = useSearchParams();
  const rawFixture = params.get('fixture');
  const fixture: InstallationFixture = INSTALLATION_FIXTURES.includes(rawFixture as InstallationFixture)
    ? (rawFixture as InstallationFixture)
    : 'ready';

  const { shellPorts, installationPort } = useMemo(
    () => createInstallationMemoryFixture(fixture),
    [fixture],
  );

  return (
    <AccessSessionProvider teamDomain={DEV_INSTALLATION_TEAM_DOMAIN}>
      <PortsProvider value={shellPorts}>
        <InstallationPortProvider value={installationPort}>
          <ResearcherShell>
            <InstallationPage port={installationPort} />
          </ResearcherShell>
        </InstallationPortProvider>
      </PortsProvider>
    </AccessSessionProvider>
  );
}

export default function DevInstallationPage() {
  return (
    <Suspense>
      <DevInstallationContent />
    </Suspense>
  );
}
