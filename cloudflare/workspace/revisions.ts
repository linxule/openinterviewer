// A 6.0 study: its versions (insert-only revisions), collecting, the sessions
// in progress, and the codebook additions that write a new version. Until this
// module is built, each method replies `unavailable`.

import { notBuilt, type ResearcherStep } from './access';

export const listStudies: ResearcherStep<'listStudies'> = notBuilt;
export const readStudy: ResearcherStep<'readStudy'> = notBuilt;
export const readRevision: ResearcherStep<'readRevision'> = notBuilt;
export const listRevisions: ResearcherStep<'listRevisions'> = notBuilt;
export const saveRevision: ResearcherStep<'saveRevision'> = notBuilt;
export const deleteStudy: ResearcherStep<'deleteStudy'> = notBuilt;
export const setCollecting: ResearcherStep<'setCollecting'> = notBuilt;
export const countInProgress: ResearcherStep<'countInProgress'> = notBuilt;
export const endInProgress: ResearcherStep<'endInProgress'> = notBuilt;
export const addCode: ResearcherStep<'addCode'> = notBuilt;
