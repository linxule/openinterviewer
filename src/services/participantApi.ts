// The participant's pages talk to /p/api through this client. Each call
// answers with the route's `status`, or `unreachable` when no answer the page
// can act on arrived (no connection, a held or unavailable store, a reply that
// was lost, a request the store refused as out of step with the session): the
// page then retries the delivery or reads the session's state.
// The session cookie is HttpOnly; the handle only selects it for this tab.

import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { ConsentPageView } from '@/lib/protocol/consentPage';
import type { Ground } from '@/lib/protocol/ground';
import type {
  BeginTurnReply,
  EnterLinkReply,
  FinishSessionReply,
  LeaveSessionReply,
  ReadParticipantStimulusReply,
  SessionStateReply,
  StartSessionReply,
  TurnRequest,
} from '@/lib/storage/methods';
import { PARTICIPANT_SESSION_HEADER } from './participantHeaders';

/** A turn as the participant's page shows it: the words, and nothing the interviewer reported about them. */
export type ShownTurn = { seq: number; at: number; role: 'participant' | 'interviewer'; text: string; messageId?: string };

/** A method's own replies: the ones every method shares never reach the page as themselves. */
type Own<Reply> = Exclude<Reply, { status: 'held' | 'unavailable' | 'ambiguous' | 'invalid' }>;
type WithShownTurns<Reply> = Reply extends { turns: unknown } ? Omit<Reply, 'turns'> & { turns: ShownTurn[] } : Reply;

export type EnterBody =
  | {
    status: 'offered';
    /** Signed; names the link, the version offered and the session accepting it would start. */
    offer: string;
    /** The study's colour: the page stands on it. */
    ground: Ground;
    languages: InterviewLanguage[];
    page: ConsentPageView[];
    /** A session this browser holds the cookie of is open on the link. */
    resumable?: { handle: string; startedAt: number };
    /** The link takes no new interview; the open one can continue. */
    closed?: 'paused' | 'expired';
  }
  | Exclude<Own<EnterLinkReply>, { status: 'offered' }>;

export type ConsentBody =
  | { status: 'started'; handle: string; endsBy: number }
  | Exclude<Own<StartSessionReply>, { status: 'started' | 'already-started' }>
  /** The offer is too old or was not issued here: the page enters the link again. */
  | { status: 'offer-expired' };

type NoSession = { status: 'no-session' };
export type TurnBody = WithShownTurns<Own<BeginTurnReply>> | NoSession;
type State = Own<SessionStateReply>;
export type StateBody =
  | WithShownTurns<Extract<State, { status: 'open' }>>
  /** `reference` is what a participant quotes to the researcher about a kept interview; null when nothing was kept. */
  | (Omit<Extract<State, { status: 'ended' }>, 'interviewId'> & { reference: string | null })
  | { status: 'not-found' }
  | NoSession;
export type FinishBody = Own<FinishSessionReply> | NoSession;
export type LeaveBody = Own<LeaveSessionReply> | NoSession;
export type StimulusBody = Own<ReadParticipantStimulusReply> | NoSession;
/** The interviewer's question as speech, or why the route has none: the version offers none, the session is over, or the speak limit is reached. */
export type SpeakBody =
  | { status: 'audio'; blob: Blob }
  | { status: 'not-offered' | 'ended' | 'not-found' | 'limited' }
  | NoSession;

export type Unreachable = { status: 'unreachable' };

export interface ParticipantApi {
  enter(code: string): Promise<EnterBody | Unreachable>;
  consent(offer: string, language: InterviewLanguage): Promise<ConsentBody | Unreachable>;
  turn(handle: string, request: TurnRequest): Promise<TurnBody | Unreachable>;
  state(handle: string): Promise<StateBody | Unreachable>;
  finish(handle: string): Promise<FinishBody | Unreachable>;
  leave(handle: string): Promise<LeaveBody | Unreachable>;
  stimulus?(handle: string, stimulusId: string): Promise<StimulusBody | Unreachable>;
  /** Speech for the interviewer's turn `turnSeq`; an `AbortSignal` ends a request the participant no longer waits for. */
  speak?(handle: string, turnSeq: number, signal?: AbortSignal): Promise<SpeakBody | Unreachable>;
}

const UNREACHABLE: Unreachable = { status: 'unreachable' };

type RequestOptions = { handle?: string; body?: unknown; method?: 'GET'; signal?: AbortSignal };

function send(path: string, init: RequestOptions): Promise<Response> {
  const requestInit: RequestInit & { referrerPolicy: 'no-referrer' } = {
    method: init.method ?? 'POST',
    // A link's page never names itself to another request.
    referrerPolicy: 'no-referrer',
    headers: {
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(init.handle === undefined ? {} : { [PARTICIPANT_SESSION_HEADER]: init.handle }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  };
  return fetch(path, requestInit);
}

/** `known` names every status the route can answer with; the type refuses a missing or extra one. */
async function call<Body extends { status: string }>(
  path: string,
  known: Record<Body['status'], true>,
  init: RequestOptions,
): Promise<Body | Unreachable> {
  try {
    const response = await send(path, init);
    const body: unknown = await response.json();
    const status = (body as { status?: unknown } | null)?.status;
    return typeof status === 'string' && Object.hasOwn(known, status) ? body as Body : UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}

const SPEAK_REFUSALS: Record<Exclude<SpeakBody['status'], 'audio'>, true> = {
  'not-offered': true, ended: true, 'not-found': true, limited: true, 'no-session': true,
};

async function speakCall(handle: string, turnSeq: number, signal: AbortSignal | undefined): Promise<SpeakBody | Unreachable> {
  try {
    const response = await send('/p/api/speak', { handle, body: { turnSeq }, signal });
    if (response.status === 200 && response.headers.get('Content-Type')?.toLowerCase().startsWith('audio/')) {
      return { status: 'audio', blob: await response.blob() };
    }
    const status = ((await response.json()) as { status?: unknown } | null)?.status;
    return typeof status === 'string' && Object.hasOwn(SPEAK_REFUSALS, status) ? { status } as SpeakBody : UNREACHABLE;
  } catch {
    return UNREACHABLE;
  }
}

const NO_SESSION = { 'no-session': true, 'not-found': true } as const;
const ENDED_ALREADY = { 'already-ended': true, ...NO_SESSION } as const;

export const participantApi: ParticipantApi = {
  enter: (code) => call<EnterBody>(
    '/p/api/enter',
    { offered: true, 'not-found': true, expired: true, revoked: true, paused: true },
    { body: { code } },
  ),
  consent: (offer, language) => call<ConsentBody>(
    '/p/api/consent',
    { started: true, paused: true, 'link-inactive': true, limited: true, 'offer-expired': true },
    { body: { offer, language } },
  ),
  turn: (handle, request) => call<TurnBody>(
    '/p/api/turn',
    {
      recorded: true, failed: true, uncertain: true, replay: true, pending: true,
      'input-full': true, conflict: true, 'too-long': true, ended: true, limited: true, ...NO_SESSION,
    },
    { handle, body: request },
  ),
  state: (handle) => call<StateBody>('/p/api/state', { open: true, ended: true, ...NO_SESSION }, { handle, method: 'GET' }),
  finish: (handle) => call<FinishBody>('/p/api/finish', { finished: true, ...ENDED_ALREADY }, { handle }),
  leave: (handle) => call<LeaveBody>('/p/api/leave', { deleted: true, ...ENDED_ALREADY }, { handle }),
  stimulus: (handle, stimulusId) => call<StimulusBody>(
    `/p/api/stimulus?id=${encodeURIComponent(stimulusId)}`,
    { found: true, ...NO_SESSION },
    { handle, method: 'GET' },
  ),
  speak: speakCall,
};
