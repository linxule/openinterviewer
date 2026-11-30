// The participant's conversation: sessions, turns, the paid interviewer call
// made inside the object, endings; and the kept interviews a researcher reads
// or deletes. Until this module is built, each method replies `unavailable`.

import type { WorkspaceContext } from './context';
import { notBuilt, type ObjectReply, type OpenStep, type ResearcherStep } from './access';
import type * as Methods from '../../src/lib/storage/methods';

export const startSession: OpenStep<'startSession'> = notBuilt;
/**
 * Stores the answer and the claim, then makes the call; the call and its
 * record are one promise passed to `waitUntil`, so a caller that goes away
 * does not cancel it, and the reply waits for the same promise.
 */
export const beginTurn: (
  ws: WorkspaceContext,
  input: Methods.BeginTurnInput,
  waitUntil: (promise: Promise<unknown>) => void,
) => Promise<ObjectReply<'beginTurn'>> = notBuilt;
export const finishSession: OpenStep<'finishSession'> = notBuilt;
export const leaveSession: OpenStep<'leaveSession'> = notBuilt;
export const sessionState: OpenStep<'sessionState'> = notBuilt;
export const admitTranscription: OpenStep<'admitTranscription'> = notBuilt;

export const listInterviews: ResearcherStep<'listInterviews'> = notBuilt;
export const readInterview: ResearcherStep<'readInterview'> = notBuilt;
export const deleteInterview: ResearcherStep<'deleteInterview'> = notBuilt;
