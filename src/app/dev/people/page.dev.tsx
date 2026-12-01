'use client';

// Development only: Projects, People, first-visit display name, no-project and
// installation-owner recovery screens over an in-memory installation.
//
//   /dev/people?fixture=project|first-visit|no-project|create-project|recovery|empty&as=owner|editor|reader|stranger

import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo } from 'react';
import { NotAMemberScreen, PeoplePortProvider, ProjectPage } from '@/components/people';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { PortsProvider } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import {
  ANA,
  DANA,
  DEV_ORIGIN,
  DEV_TEAM_DOMAIN,
  PEOPLE_FIXTURES,
  PEOPLE_ROLES,
  createPeopleMemoryFixture,
  type PeopleAs,
  type PeopleFixture,
} from './fixtures';

function DevPeopleContent() {
  const params = useSearchParams();
  const rawFixture = params.get('fixture');
  const fixture: PeopleFixture = PEOPLE_FIXTURES.includes(rawFixture as PeopleFixture)
    ? (rawFixture as PeopleFixture)
    : 'project';
  const rawRole = params.get('as');
  const as: PeopleAs = PEOPLE_ROLES.includes(rawRole as PeopleAs) ? (rawRole as PeopleAs) : 'owner';

  const { projectId, shellPorts, peoplePort } = useMemo(
    () => createPeopleMemoryFixture(fixture, as),
    [fixture, as],
  );

  return (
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
    </AccessSessionProvider>
  );
}

export default function DevPeoplePage() {
  return (
    <Suspense>
      <DevPeopleContent />
    </Suspense>
  );
}
