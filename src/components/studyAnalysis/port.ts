import type { InterviewsPort, MemosPort, Port } from '@/components/interviews/port';
import type { ProtocolPort } from '@/components/protocol/store';
import type { Execution } from '@/lib/conversation/types';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { Protocol } from '@/lib/protocol/types';
import type { FollowupStudy } from '@/lib/providerValidation';
import { createResearcherRpc } from '@/services/researcherRpc';

export type DraftFollowupReply =
  | { status: 'generated'; protocol: Protocol; suggestion: FollowupStudy; execution: Execution }
  | { status: 'forbidden' | 'not-found' | 'limited' | 'provider-unconfigured' | 'failed' | 'unavailable' };

export interface FollowupPort {
  draftFollowup(input: {
    studyId: string;
    crossCaseId: string;
    patternId: string;
  }): Promise<DraftFollowupReply>;
}

export type ListQuestionsReply =
  | { status: 'answers'; answers: ExplorationAnswer[] }
  | { status: 'forbidden' | 'not-found' | 'unavailable' };

export type AskQuestionReply =
  | { status: 'answered'; answer: ExplorationAnswer; unsaved?: boolean }
  | {
      status:
        | 'invalid'
        | 'empty'
        | 'too-large'
        | 'key-reuse'
        | 'quota'
        | 'not-found'
        | 'forbidden'
        | 'provider-unconfigured'
        | 'unavailable';
    };

export interface AskTranscriptsPort {
  listQuestions(input: { studyId: string }): Promise<ListQuestionsReply>;
  askQuestion(input: {
    studyId: string;
    question: string;
    interviewIds?: readonly string[];
    idempotencyKey: string;
  }): Promise<AskQuestionReply>;
}

/** Everything the 6.0 Analysis place calls from the browser. */
export type AnalysisPlacePort =
  & Port<
    | 'listInterviews'
    | 'readInterview'
    | 'listReadings'
    | 'listCrossCaseReadings'
    | 'requestCrossCase'
    | 'addCode'
    | 'setDecision'
    | 'saveRevision'
  >
  & MemosPort
  & FollowupPort
  & AskTranscriptsPort;

const unavailable = async () => ({ status: 'unavailable' as const });

export const liveFollowupAndAsk: FollowupPort & AskTranscriptsPort = {
  async draftFollowup({ studyId, crossCaseId, patternId }) {
    try {
      const response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crossCaseId, patternId }),
      });
      const body = (await response.json().catch(() => null)) as {
        protocol?: Protocol;
        suggestion?: FollowupStudy;
        execution?: Execution;
      } | null;
      if (response.ok && body?.protocol && body.suggestion && body.execution) {
        return { status: 'generated', protocol: body.protocol, suggestion: body.suggestion, execution: body.execution };
      }
      if (response.status === 403) return { status: 'forbidden' };
      if (response.status === 404) return { status: 'not-found' };
      if (response.status === 429) return { status: 'limited' };
      if (response.status === 502) return { status: 'failed' };
      return { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  },

  async listQuestions({ studyId }) {
    try {
      const response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/ask`);
      const body = (await response.json().catch(() => null)) as { answers?: ExplorationAnswer[] } | null;
      if (response.ok && Array.isArray(body?.answers)) return { status: 'answers', answers: body.answers };
      if (response.status === 403) return { status: 'forbidden' };
      if (response.status === 404) return { status: 'not-found' };
      return { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  },

  async askQuestion({ studyId, question, interviewIds, idempotencyKey }) {
    try {
      const response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/ask`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ question, ...(interviewIds ? { interviewIds } : {}) }),
      });
      const body = (await response.json().catch(() => null)) as {
        answer?: ExplorationAnswer;
        unsaved?: boolean;
      } | null;
      if (response.ok && body?.answer) {
        return { status: 'answered', answer: body.answer, ...(body.unsaved ? { unsaved: true } : {}) };
      }
      if (response.status === 400) return { status: 'invalid' };
      if (response.status === 403) return { status: 'forbidden' };
      if (response.status === 404) return { status: 'not-found' };
      if (response.status === 409) return { status: 'key-reuse' };
      if (response.status === 413) return { status: 'too-large' };
      if (response.status === 429) return { status: 'quota' };
      if (response.status === 502) return { status: 'provider-unconfigured' };
      return { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  },
};

export const UNSERVED_ANALYSIS_PORT: AnalysisPlacePort = {
  listInterviews: unavailable,
  readInterview: unavailable,
  listReadings: unavailable,
  listCrossCaseReadings: unavailable,
  requestCrossCase: unavailable,
  addCode: unavailable,
  setDecision: unavailable,
  saveRevision: unavailable,
  listMemos: unavailable,
  addMemo: unavailable,
  editMemo: unavailable,
  deleteMemo: unavailable,
  ...liveFollowupAndAsk,
};

const liveCrossCaseRpc = createResearcherRpc().port(['listCrossCaseReadings', 'requestCrossCase']);

/** Builds an `AnalysisPlacePort` from `ResearcherPorts` before or after `ports.analysis` is wired. */
export function composeAnalysisPort(ports: {
  interviews: InterviewsPort;
  protocol: Pick<ProtocolPort, 'saveRevision'>;
  analysis?: AnalysisPlacePort;
}): AnalysisPlacePort {
  if (ports.analysis) return ports.analysis;
  return {
    listInterviews: ports.interviews.listInterviews,
    readInterview: ports.interviews.readInterview,
    listReadings: ports.interviews.listReadings,
    listCrossCaseReadings: liveCrossCaseRpc.listCrossCaseReadings,
    requestCrossCase: liveCrossCaseRpc.requestCrossCase,
    addCode: ports.interviews.addCode,
    setDecision: ports.interviews.setDecision,
    saveRevision: ports.protocol.saveRevision,
    listMemos: ports.interviews.listMemos,
    addMemo: ports.interviews.addMemo,
    editMemo: ports.interviews.editMemo,
    deleteMemo: ports.interviews.deleteMemo,
    ...liveFollowupAndAsk,
  };
}
