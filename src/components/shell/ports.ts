'use client';

// Where the researcher's pages get their ports. The page shells read them from
// here, so a test or the development page can supply an installation held in
// memory.

import { createContext, useContext } from 'react';
import type { InterviewsPort } from '@/components/interviews/port';
import { requestPracticeTurn, type RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { ProtocolPort } from '@/components/protocol/store';
import type { StudiesPort } from '@/components/studies/port';
import type { OverviewPort } from '@/components/study/port';
import type { ShellPort } from './port';

export interface ResearcherPorts {
  shell: ShellPort;
  studies: StudiesPort;
  overview: OverviewPort;
  protocol: ProtocolPort;
  /** The Interviews place, its passages, and memos wherever they are shown. */
  interviews: InterviewsPort;
  /** "Try it" in the Protocol place: one turn from the study's interviewer. */
  requestTurn: RequestPracticeTurn;
}

const unavailable = async () => ({ status: 'unavailable' as const });

/**
 * No researcher route serves these methods yet, so each replies `unavailable`,
 * as the object does for a method whose module has not landed. The pages then
 * say that they could not load. The routes replace these members with their
 * clients; "Try it" already has its route.
 */
const UNSERVED: ResearcherPorts = {
  shell: { whoAmI: unavailable, listProjects: unavailable, readStudy: unavailable },
  studies: { listProjects: unavailable, listStudies: unavailable, createProject: unavailable },
  overview: {
    countInProgress: unavailable,
    listInterviews: unavailable,
    listLinks: unavailable,
    setCollecting: unavailable,
    endInProgress: unavailable,
    createLink: unavailable,
    revokeLink: unavailable,
  },
  protocol: { saveRevision: unavailable, readStudy: unavailable, listRevisions: unavailable, readRevision: unavailable },
  interviews: {
    listInterviews: unavailable,
    searchInterviews: unavailable,
    readInterview: unavailable,
    deleteInterview: unavailable,
    listReadings: unavailable,
    requestReading: unavailable,
    addPassage: unavailable,
    addCode: unavailable,
    setDecision: unavailable,
    listMemos: unavailable,
    addMemo: unavailable,
    editMemo: unavailable,
    deleteMemo: unavailable,
  },
  requestTurn: requestPracticeTurn,
};

const PortsContext = createContext<ResearcherPorts>(UNSERVED);

export const PortsProvider = PortsContext.Provider;

export function usePorts(): ResearcherPorts {
  return useContext(PortsContext);
}
