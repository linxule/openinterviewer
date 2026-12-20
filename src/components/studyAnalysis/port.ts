import type { MemosPort, Port } from '@/components/interviews/port';
import type { Execution } from '@/lib/conversation/types';
import type { ExplorationAnswer } from '@/lib/exploration/types';
import type { Protocol } from '@/lib/protocol/types';
import type { FollowupStudy } from '@/lib/providerValidation';
import type { ComparisonGroup } from '@/lib/reading/types';

export type DraftFollowupReply =
  | { status: 'generated'; protocol: Protocol; suggestion: FollowupStudy; execution: Execution }
  | {
      status:
        | 'invalid'
        | 'key-reuse'
        | 'in-progress'
        | 'recovery-required'
        | 'forbidden'
        | 'not-found'
        | 'limited'
        | 'provider-unconfigured'
        | 'failed'
        | 'unavailable';
    };

export interface FollowupPort {
  draftFollowup(input: {
    studyId: string;
    crossCaseId: string;
    patternId: string;
    idempotencyKey: string;
  }): Promise<DraftFollowupReply>;
}

export type ListQuestionsReply =
  | { status: 'answers'; answers: ExplorationAnswer[] }
  | { status: 'forbidden' | 'not-found' | 'unavailable' };

export type AskQuestionReply =
  | { status: 'answered'; answer: ExplorationAnswer; unsaved?: false }
  | { status: 'answered'; answer: ExplorationAnswer; unsaved: true; saveReceipt: string }
  | { status: 'unreadable'; interviews: number[] }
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

export type SaveQuestionReply =
  | { status: 'saved'; answer: ExplorationAnswer }
  | { status: 'invalid' | 'forbidden' | 'not-found' | 'conflict' | 'unavailable' };

export interface AskTranscriptsPort {
  listQuestions(input: { studyId: string }): Promise<ListQuestionsReply>;
  askQuestion(input: {
    studyId: string;
    question: string;
    interviewIds?: readonly string[];
    groups?: readonly ComparisonGroup[];
    idempotencyKey: string;
  }): Promise<AskQuestionReply>;
  saveQuestion(input: {
    studyId: string;
    answer: ExplorationAnswer;
    saveReceipt: string;
  }): Promise<SaveQuestionReply>;
}

/** Everything the 6.0 Analysis and Analysis protocol places call from the browser. */
export type AnalysisPlacePort =
  & Port<
    | 'listInterviews'
    | 'readInterview'
    | 'listReadings'
    | 'requestReading'
    | 'listCrossCaseReadings'
    | 'requestCrossCase'
    | 'addCode'
    | 'setDecision'
    | 'saveRevision'
    | 'saveAnalysisProtocol'
    | 'readStudy'
    | 'listRevisions'
    | 'readRevision'
  >
  & MemosPort
  & FollowupPort
  & AskTranscriptsPort;

const unavailable = async () => ({ status: 'unavailable' as const });

export function createFollowupAndAskPort(options: {
  fetchImpl?: typeof fetch;
  onSignedOut?: () => void;
} = {}): FollowupPort & AskTranscriptsPort {
  const doFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  return {
    async draftFollowup({ studyId, crossCaseId, patternId, idempotencyKey }) {
      try {
        const response = await doFetch(`/api/studies/${encodeURIComponent(studyId)}/followup`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({ crossCaseId, patternId }),
        });
        if (response.status === 401) {
          options.onSignedOut?.();
          return { status: 'unavailable' };
        }
        const body = (await response.json().catch(() => null)) as {
          protocol?: Protocol;
          suggestion?: FollowupStudy;
          execution?: Execution;
          inProgress?: boolean;
          recoveryRequired?: boolean;
        } | null;
        if (response.ok && body?.protocol && body.suggestion && body.execution) {
          return { status: 'generated', protocol: body.protocol, suggestion: body.suggestion, execution: body.execution };
        }
        if (response.status === 400) return { status: 'invalid' };
        if (response.status === 403) return { status: 'forbidden' };
        if (response.status === 404) return { status: 'not-found' };
        if (response.status === 409) return { status: body?.inProgress ? 'in-progress' : 'key-reuse' };
        if (response.status === 429) return { status: 'limited' };
        if (response.status === 502) return { status: 'failed' };
        if (response.status === 504 && body?.recoveryRequired) return { status: 'recovery-required' };
        return { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async listQuestions({ studyId }) {
      try {
        const response = await doFetch(`/api/studies/${encodeURIComponent(studyId)}/ask`);
        if (response.status === 401) {
          options.onSignedOut?.();
          return { status: 'unavailable' };
        }
        const body = (await response.json().catch(() => null)) as { answers?: ExplorationAnswer[] } | null;
        if (response.ok && Array.isArray(body?.answers)) return { status: 'answers', answers: body.answers };
        if (response.status === 403) return { status: 'forbidden' };
        if (response.status === 404) return { status: 'not-found' };
        return { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async askQuestion({ studyId, question, interviewIds, groups, idempotencyKey }) {
      try {
        const response = await doFetch(`/api/studies/${encodeURIComponent(studyId)}/ask`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({
            question,
            ...(interviewIds ? { interviewIds } : {}),
            ...(groups && groups.length > 0 ? { groups } : {}),
          }),
        });
        if (response.status === 401) {
          options.onSignedOut?.();
          return { status: 'unavailable' };
        }
        const body = (await response.json().catch(() => null)) as {
          answer?: ExplorationAnswer;
          unsaved?: boolean;
          saveReceipt?: string;
          unreadable?: number[];
        } | null;
        if (response.ok && body?.answer) {
          if (!body.unsaved) return { status: 'answered', answer: body.answer };
          return typeof body.saveReceipt === 'string'
            ? { status: 'answered', answer: body.answer, unsaved: true, saveReceipt: body.saveReceipt }
            : { status: 'unavailable' };
        }
        if (response.status === 400) return { status: 'invalid' };
        if (response.status === 403) return { status: 'forbidden' };
        if (response.status === 404) return { status: 'not-found' };
        if (response.status === 409) return { status: 'key-reuse' };
        if (response.status === 413) return { status: 'too-large' };
        if (response.status === 422 && Array.isArray(body?.unreadable)) return { status: 'unreadable', interviews: body.unreadable };
        if (response.status === 429) return { status: 'quota' };
        if (response.status === 502) return { status: 'provider-unconfigured' };
        return { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async saveQuestion({ studyId, answer, saveReceipt }) {
      try {
        const response = await doFetch(`/api/studies/${encodeURIComponent(studyId)}/ask`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer, saveReceipt }),
        });
        if (response.status === 401) {
          options.onSignedOut?.();
          return { status: 'unavailable' };
        }
        const body = (await response.json().catch(() => null)) as { answer?: ExplorationAnswer } | null;
        if (response.ok && body?.answer) return { status: 'saved', answer: body.answer };
        if (response.status === 400) return { status: 'invalid' };
        if (response.status === 403) return { status: 'forbidden' };
        if (response.status === 404) return { status: 'not-found' };
        if (response.status === 409) return { status: 'conflict' };
        return { status: 'unavailable' };
      } catch {
        return { status: 'unavailable' };
      }
    },
  };
}

export const liveFollowupAndAsk: FollowupPort & AskTranscriptsPort = createFollowupAndAskPort();

export const UNSERVED_ANALYSIS_PORT: AnalysisPlacePort = {
  listInterviews: unavailable,
  readInterview: unavailable,
  listReadings: unavailable,
  requestReading: unavailable,
  listCrossCaseReadings: unavailable,
  requestCrossCase: unavailable,
  addCode: unavailable,
  setDecision: unavailable,
  saveRevision: unavailable,
  saveAnalysisProtocol: unavailable,
  readStudy: unavailable,
  listRevisions: unavailable,
  readRevision: unavailable,
  listMemos: unavailable,
  addMemo: unavailable,
  editMemo: unavailable,
  deleteMemo: unavailable,
  draftFollowup: unavailable,
  listQuestions: unavailable,
  askQuestion: unavailable,
  saveQuestion: unavailable,
};
