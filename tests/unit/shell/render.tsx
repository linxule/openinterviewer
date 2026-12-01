import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import ResearcherShell from '@/components/shell/ResearcherShell';
import { PortsProvider, type ResearcherPorts } from '@/components/shell/ports';
import { AccessSessionProvider } from '@/components/shell/session';
import { StudyProvider } from '@/components/shell/Study';
import { navigation } from './navigation';

export const SHELL_TEAM_DOMAIN = 'study.cloudflareaccess.com';
export const SHELL_LOGOUT_URL = `https://${SHELL_TEAM_DOMAIN}/cdn-cgi/access/logout`;

/** A page as the researcher layout renders it, on an installation held in memory. */
export function inShell(page: ReactNode, ports: ResearcherPorts) {
  return (
    <AccessSessionProvider teamDomain={SHELL_TEAM_DOMAIN} onSignIn={(to) => navigation.push(to)}>
      <PortsProvider value={ports}>
        <ResearcherShell>{page}</ResearcherShell>
      </PortsProvider>
    </AccessSessionProvider>
  );
}

export function renderPage(page: ReactNode, ports: ResearcherPorts) {
  return render(inShell(page, ports));
}

/** A study's page as its address renders it: inside the study's layout, which stays while its places change. */
export function inStudy(studyId: string, page: ReactNode, ports: ResearcherPorts) {
  return inShell(<StudyProvider key={studyId} studyId={studyId}>{page}</StudyProvider>, ports);
}

export function renderStudyPage(studyId: string, page: ReactNode, ports: ResearcherPorts) {
  return render(inStudy(studyId, page, ports));
}
