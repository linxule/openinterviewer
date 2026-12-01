'use client';

// Where the researcher's pages get their ports. Production pages talk to
// `/api/rpc` through `createResearcherPorts`; a test or a development page can
// supply an installation held in memory through `<PortsProvider>`.

import { createContext, useContext } from 'react';
import type { FilesPort } from '@/components/files/port';
import type { InstallationPort } from '@/components/installation/port';
import type { InterviewsPort } from '@/components/interviews/port';
import type { PeoplePort } from '@/components/people/port';
import type { RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { ProtocolPort } from '@/components/protocol/store';
import type { StudiesPort } from '@/components/studies/port';
import type { OverviewPort } from '@/components/study/port';
import type { AnalysisPlacePort } from '@/components/studyAnalysis/port';
import { createResearcherPorts, liveResearcherPorts } from '@/services/researcherRpc';
import type { ShellPort } from './port';

export { createResearcherPorts };

export interface ResearcherPorts {
  shell: ShellPort;
  studies: StudiesPort;
  people: PeoplePort;
  installation: InstallationPort;
  overview: OverviewPort;
  protocol: ProtocolPort;
  /** The Interviews place, its passages, and memos wherever they are shown. */
  interviews: InterviewsPort;
  /** The Analysis place: codebook, passages across interviews, comparisons and whole-transcript questions. */
  analysis: AnalysisPlacePort;
  /** The Files place: open-format study and project downloads, consent pages, and study deletion. */
  files: FilesPort;
  /** "Try it" in the Protocol place: one turn from the study's interviewer. */
  requestTurn: RequestPracticeTurn;
}

const PortsContext = createContext<ResearcherPorts | null>(null);

export const PortsProvider = PortsContext.Provider;

/** Any explicit `<PortsProvider>` above this component, or null on live pages. */
export function useProvidedPorts(): ResearcherPorts | null {
  return useContext(PortsContext);
}

export function usePorts(): ResearcherPorts {
  return useContext(PortsContext) ?? liveResearcherPorts;
}
