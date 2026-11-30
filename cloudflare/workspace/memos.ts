// Memos on a study, an interview, a passage, a code or a pattern; only the
// author edits or deletes one. Until this module is built, each method replies
// `unavailable`.

import { notBuilt, type ResearcherStep } from './access';

export const listMemos: ResearcherStep<'listMemos'> = notBuilt;
export const addMemo: ResearcherStep<'addMemo'> = notBuilt;
export const editMemo: ResearcherStep<'editMemo'> = notBuilt;
export const deleteMemo: ResearcherStep<'deleteMemo'> = notBuilt;
