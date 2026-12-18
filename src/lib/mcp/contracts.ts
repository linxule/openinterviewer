import type { MeReply, SignedOut } from '@/components/shell/port';
import type { CreateLinkReply } from '@/components/study/port';
import type {
  ResearcherRpcMethod, MethodInput, MethodReply, Held, Invalid, Ambiguous, Unavailable, PutStudyStimulusReply, METHODS,
} from '@/lib/storage/methods';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { ComparisonGroup } from '@/lib/reading/types';
import type { TryDraftOutcome, TryDraftRequest } from '@/lib/reading/tryDraft';
import type {
  askWholeTranscripts, generateFollowupFromComparison, listTranscriptQuestions, saveTranscriptQuestion,
} from '@/lib/reading/studyActions';
import type { ArtifactInput, readStimulusSlice, readStudyExport } from './export';

type Contract<Input, Reply> = { input: Input; reply: Reply };
type DeploymentNotReady = { status: 'unavailable'; code: 'DEPLOYMENT_NOT_READY' };
type WriteFailure = DeploymentNotReady | Ambiguous;
type ApplicationAction<F extends (...args: never[]) => unknown, Keys extends keyof Parameters<F>[0]> =
  Contract<Pick<Parameters<F>[0], Keys>, Awaited<ReturnType<F>> | Held | Unavailable | Invalid | WriteFailure>;
type AskStudyInput = Pick<Parameters<typeof askWholeTranscripts>[0],
  'studyId' | 'question' | 'interviewIds' | 'parentAnswerId' | 'idempotencyKey'> & { groups?: ComparisonGroup[] };
export type Composed = {
  askStudy: Contract<AskStudyInput, Awaited<ReturnType<typeof askWholeTranscripts>> | Held | Unavailable | Invalid | WriteFailure>;
  saveAskReceipt: Contract<{ studyId: string; answer: ExplorationAnswer; saveReceipt: string }, Awaited<ReturnType<typeof saveTranscriptQuestion>> | Held | WriteFailure>;
  listExplorations: Contract<{ studyId: string }, Awaited<ReturnType<typeof listTranscriptQuestions>> | Invalid>;
  getExploration: Contract<{ studyId: string; answerId: string },
    { status: 'found'; answer: ExplorationAnswer } | { status: 'not-found' | 'forbidden' | 'unavailable' } | Held | Invalid>;
  draftFollowupStudy: ApplicationAction<typeof generateFollowupFromComparison, 'studyId' | 'crossCaseId' | 'patternId' | 'idempotencyKey'>;
  readStudyExport: Contract<ArtifactInput, Awaited<ReturnType<typeof readStudyExport>>>;
  putStudyStimulus: Contract<{ studyId: string; stimulusId?: string; html: string }, PutStudyStimulusReply | WriteFailure>;
  readStudyStimulus: Contract<{ studyId: string; stimulusId: string; offset?: number; limit?: number }, Awaited<ReturnType<typeof readStimulusSlice>>>;
  tryStudy: Contract<TryDraftRequest, TryDraftOutcome | WriteFailure>;
};
type ClientFields<T> = T extends unknown ? Omit<T, 'actor' | 'now' | 'budget'> : never;
type RpcReply<M extends ResearcherRpcMethod> = M extends 'whoAmI' ? Exclude<MeReply, SignedOut>
  : M extends 'createLink' ? CreateLinkReply : MethodReply<M>;
export type OperationContracts = {
  [M in ResearcherRpcMethod]: Contract<ClientFields<MethodInput<M>>, RpcReply<M> |
    ((typeof METHODS)[M]['writes'] extends true ? DeploymentNotReady : never)>;
} & Composed;
