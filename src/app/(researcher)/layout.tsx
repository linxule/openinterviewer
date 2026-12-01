export const dynamic = 'force-dynamic';

import ResearcherShell from '@/components/shell/ResearcherShell';
import { AccessSessionProvider } from '@/components/shell/session';
import { ACCESS_TEAM_DOMAIN_ENV, DEV_ACCESS_TEAM_DOMAIN } from '@/lib/accessUrls';
import { currentWorkerInvocation } from '@/lib/runtime/workerInvocation';

function resolveAccessTeamDomain(): string | null {
  const invocation = currentWorkerInvocation();
  const configured = invocation
    ? invocation.env[ACCESS_TEAM_DOMAIN_ENV]
    : process.env[ACCESS_TEAM_DOMAIN_ENV];
  if (typeof configured === 'string' && configured.trim() !== '') {
    return configured;
  }
  if (process.env.NODE_ENV === 'development' && invocation === null) {
    return DEV_ACCESS_TEAM_DOMAIN;
  }
  return null;
}

export default function ResearcherLayout({ children }: { children: React.ReactNode }) {
  return (
    <AccessSessionProvider teamDomain={resolveAccessTeamDomain()}>
      <ResearcherShell>{children}</ResearcherShell>
    </AccessSessionProvider>
  );
}
