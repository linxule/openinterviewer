// The participant's conversation: sessions, turns, the paid interviewer call
// made inside the object, endings; and the kept interviews a researcher reads
// or deletes.
//
// A session is open until it ends or its time passes. Every read applies the
// time, so a late sweep never extends a session; the sweep and every write
// record it. Every ending goes through `endSession`.

import { createHash } from 'node:crypto';
import { METHODS } from '../../src/lib/storage/methods';
import { interviewerTurn, type InterviewerReply, type Served } from '../../src/lib/ai';
import {
  COMPLETE_ENDINGS,
  MAX_ANSWER_CHARS,
  MAX_IMPORTED_TRANSCRIPT_CHARS,
  type Ending,
  type Session,
  type SessionEnd,
  type Turn,
} from '../../src/lib/conversation/types';
import {
  hasLoneSurrogate,
  MAX_STIMULUS_EVENTS_PER_TURN,
  STIMULUS_ID,
  validateStimulusMilestoneEvents,
  type StimulusMilestoneEvent,
} from '../../src/lib/stimulus/bridge';
import { validateStimulusImage, type StimulusImage } from '../../src/lib/stimulus/image';
import { isInterviewLanguage, type InterviewLanguage } from '../../src/lib/i18n/languages';
import { isValidRecordingOffsetMs } from '../../src/lib/import/timestamps';
import { MODEL_INPUT_CHARS, renderTurns } from '../../src/lib/prompts/interview';
import { textIn } from '../../src/lib/protocol/consentPage';
import { studyGround } from '../../src/lib/protocol/ground';
import type { Protocol } from '../../src/lib/protocol/types';
import { resolveProviderRoute } from '../../src/lib/providers/endpoint';
import { INTERVIEW_DEADLINE_MS } from '../../src/lib/providers/shared';
import { logRequestEvent } from '../../src/lib/requestLog';
import type * as Methods from '../../src/lib/storage/methods';
import type { AIProviderType } from '../../src/types';
import { classifyProviderException, providerKeyFromEnv } from '../analysis/execute';
import { grantee, type ObjectReply, OpenStep, ResearcherStep } from './access';
import { chargeBudgetWindows, isValidCounterList } from './budget';
import { removeInterview, removeTurns } from './cascade';
import { armAlarmNoLaterThan, bumpMutationSeq, DELETION_FENCE_TTL_MS, readMeta, type WorkspaceContext, type WorkspaceEnv } from './context';
import { peopleByIds } from './names';
import { resolveLink } from './participants';
import {
  holdFor,
  isFenced,
  isHex64,
  isPlainObject,
  isRepresentableTime,
  isRevision,
  isSafeTime,
  logCorruptRecord,
  logStorageFailure,
  readStoredRevision,
  readStudyWithCurrent,
  STUDY_ID,
  writeFence,
} from './studies';
import { transcriptOf } from './transcript';

/** A session with no turn for this long has lapsed. */
export const SESSION_IDLE_MS = 24 * 60 * 60 * 1000;
/** A session ends this long after consent at the latest. */
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
/** A claim this old is no longer waited for: its call may have run. */
export const CLAIM_STALE_MS = INTERVIEW_DEADLINE_MS + 30_000;

const unavailable = { status: 'unavailable' } as const;
const invalid = { status: 'invalid' } as const;
const notFound = { status: 'not-found' } as const;

// ---------- Sessions ----------

export type SessionRow = {
  id_digest: string;
  study_id: string;
  link_id: string;
  revision: number;
  language: InterviewLanguage;
  accepted_at: number;
  last_turn_at: number;
  ends_by: number;
  ended_at: number | null;
  ended_how: SessionEnd | null;
};

const SESSION_COLUMNS = 'id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how';

/** When an open session's time passes: a day after its last turn, or its latest end. */
export function lapsesAt(session: Pick<SessionRow, 'last_turn_at' | 'ends_by'>): number {
  return Math.min(session.last_turn_at + SESSION_IDLE_MS, session.ends_by);
}

/** The SQL for "open at a time", with `openAtBindings`: not ended, and its time not passed. */
export const OPEN_AT = 'ended_at IS NULL AND last_turn_at > ? AND ends_by > ?';
export function openAtBindings(now: number): [number, number] {
  return [now - SESSION_IDLE_MS, now];
}

function readSession(ws: WorkspaceContext, sessionDigest: string): SessionRow | null {
  return ws.sql.exec<SessionRow>(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id_digest = ?`, sessionDigest).toArray()[0] ?? null;
}

/** Open sessions loaded at a time when iterating by study or link. */
export const OPEN_SESSIONS_PAGE_SIZE = 200;

/** Sessions no ending has been recorded for, oldest first, read in bounded keyset pages; some may be past their time. */
export function* openSessions(
  ws: WorkspaceContext,
  by: 'study_id' | 'link_id',
  id: string,
  pageSize = OPEN_SESSIONS_PAGE_SIZE,
): IterableIterator<SessionRow> {
  const limit = Math.max(1, pageSize);
  let cursor: { acceptedAt: number; idDigest: string } | null = null;
  for (;;) {
    const rows: SessionRow[] = ws.sql
      .exec<SessionRow>(
        cursor
          ? `SELECT ${SESSION_COLUMNS} FROM sessions
              WHERE ${by} = ? AND ended_at IS NULL
                AND (accepted_at > ? OR (accepted_at = ? AND id_digest > ?))
              ORDER BY accepted_at, id_digest LIMIT ?`
          : `SELECT ${SESSION_COLUMNS} FROM sessions WHERE ${by} = ? AND ended_at IS NULL ORDER BY accepted_at, id_digest LIMIT ?`,
        ...(cursor ? [id, cursor.acceptedAt, cursor.acceptedAt, cursor.idDigest, limit] : [id, limit]),
      )
      .toArray();
    if (rows.length === 0) return;
    const last = rows[rows.length - 1];
    cursor = { acceptedAt: last.accepted_at, idDigest: last.id_digest };
    yield* rows;
    if (rows.length < limit) return;
  }
}

function toSession(row: SessionRow): Session {
  return {
    idDigest: row.id_digest,
    studyId: row.study_id,
    linkId: row.link_id,
    revision: row.revision,
    language: row.language,
    acceptedAt: row.accepted_at,
    lastTurnAt: row.last_turn_at,
    endsBy: row.ends_by,
    ...(row.ended_at !== null && row.ended_how !== null ? { ended: { at: row.ended_at, how: row.ended_how } } : {}),
  };
}

/** A kept interview's id. The object never holds a session's own id, only its digest. */
export function interviewIdOf(sessionDigest: string): string {
  return `session-${sessionDigest}`;
}

function isComplete(how: SessionEnd): boolean {
  return (COMPLETE_ENDINGS as readonly SessionEnd[]).includes(how);
}

/**
 * A complete interview's first reading, queued with the ending: a pending run
 * due at once, under the study's current version and that version's reading
 * model, of an interview that ran under its session's version, with the
 * interview as what it reads.
 */
export function queueFirstReading(ws: WorkspaceContext, interviewId: string, session: Pick<SessionRow, 'study_id' | 'revision'>, at: number): void {
  const epoch = readMeta(ws.sql)?.activatedEpoch;
  if (!epoch) throw new Error('workspace metadata is missing');
  const runId = crypto.randomUUID();
  ws.sql.exec(
    `INSERT INTO analysis_runs (id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
       recovery_epoch, state, allocated_at, updated_at, dispatch_state, next_due_at)
     SELECT ?, 'reading', s.id, ?, 1, s.revision, ?, json_extract(r.protocol_json, '$.models.reading'), ?, 'pending', ?, ?, 'unsent', ?
       FROM studies s JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision WHERE s.id = ?`,
    runId, interviewId, session.revision, epoch, at, at, at, session.study_id,
  );
  ws.sql.exec(`INSERT INTO run_sources (run_id, ord, interview_id) SELECT id, 0, interview_id FROM analysis_runs WHERE id = ?`, runId);
}

/**
 * Whether a session ending as `how` keeps an interview. One the participant
 * gave no answer in, or left, is never kept; otherwise a complete one is, and
 * an unfinished one when its version says so.
 */
function keeps(ws: WorkspaceContext, sessionDigest: string, how: SessionEnd, unfinished: Protocol['unfinished'] | undefined): boolean {
  if (how === 'withdrawn' || (!isComplete(how) && unfinished !== 'keep')) return false;
  return ws.sql.exec(`SELECT 1 FROM turns WHERE session_digest = ? AND role = 'participant' LIMIT 1`, sessionDigest).toArray().length > 0;
}

/**
 * Ends an open session, inside the caller's transaction, keeping its interview
 * as `keeps` says. A kept interview takes the study's next number, and a
 * complete one queues its first reading. One that is not kept loses its turns
 * here. A call still running is settled: its reply, if it comes, is not
 * recorded.
 */
export function endSession(ws: WorkspaceContext, session: SessionRow, how: SessionEnd, at: number): { kept: boolean } {
  const { sql } = ws;
  const digest = session.id_digest;
  sql.exec(`UPDATE sessions SET ended_at = ?, ended_how = ? WHERE id_digest = ?`, at, how, digest);
  const kept = keeps(ws, digest, how, readStoredRevision(ws, session.study_id, session.revision)?.protocol.unfinished);
  if (!kept) {
    removeTurns(sql, 'session', digest);
    if (how === 'withdrawn') writeFence(ws, 'interview', interviewIdOf(digest), at, false);
    return { kept };
  }
  sql.exec(`UPDATE turn_attempts SET outcome = 'uncertain' WHERE session_digest = ? AND outcome = 'pending'`, digest);
  const { number } = sql
    .exec<{ number: number }>(
      `UPDATE studies SET next_interview_number = next_interview_number + 1 WHERE id = ? RETURNING next_interview_number - 1 AS number`,
      session.study_id,
    )
    .one();
  const interviewId = interviewIdOf(digest);
  sql.exec(
    `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    interviewId, session.study_id, session.accepted_at, at, number, digest, how,
  );
  if (isComplete(how)) queueFirstReading(ws, interviewId, session, at);
  bumpMutationSeq(sql, at);
  return { kept };
}

function wasKept(ws: WorkspaceContext, sessionDigest: string): boolean {
  return ws.sql.exec(`SELECT 1 FROM interviews WHERE session_digest = ?`, sessionDigest).toArray().length > 0;
}

type Ended = { how: SessionEnd; kept: boolean };

/** How a session ended, recording a lapse whose time has passed; null while it is open. */
function endedOrLapse(ws: WorkspaceContext, session: SessionRow, now: number): Ended | null {
  if (session.ended_how !== null) return { how: session.ended_how, kept: wasKept(ws, session.id_digest) };
  if (now < lapsesAt(session)) return null;
  return { how: 'lapsed', ...endSession(ws, session, 'lapsed', lapsesAt(session)) };
}

/** Ends up to `limit` sessions whose time has passed, and settles claims nobody waits for. Returns whether more remain. */
export function lapseSessions(ws: WorkspaceContext, now: number, limit: number): boolean {
  ws.sql.exec(`UPDATE turn_attempts SET outcome = 'uncertain' WHERE outcome = 'pending' AND claimed_at <= ?`, now - CLAIM_STALE_MS);
  const due = ws.sql
    .exec<SessionRow>(
      `SELECT ${SESSION_COLUMNS} FROM sessions WHERE ended_at IS NULL AND (last_turn_at <= ? OR ends_by <= ?) LIMIT ?`,
      ...openAtBindings(now), limit + 1,
    )
    .toArray();
  for (const session of due.slice(0, limit)) endSession(ws, session, 'lapsed', lapsesAt(session));
  return due.length > limit;
}

/** When the earliest open session's time passes; null when none is open. */
export function nextLapseAt(sql: SqlStorage): number | null {
  const row = sql
    .exec<{ idle: number | null; latest: number | null }>(
      `SELECT MIN(last_turn_at) AS idle, MIN(ends_by) AS latest FROM sessions WHERE ended_at IS NULL`,
    )
    .one();
  return row.idle === null || row.latest === null ? null : Math.min(row.idle + SESSION_IDLE_MS, row.latest);
}

// ---------- Turns ----------

type TurnRow = { seq: number; at: number; role: Turn['role']; text: string; message_id: string | null; reply_json: string | null };

function toTurn(row: TurnRow): Turn {
  if (row.role === 'participant') return { seq: row.seq, at: row.at, role: 'participant', text: row.text, messageId: row.message_id as string };
  const { covered, revisit, profile, concludes, execution } = JSON.parse(row.reply_json as string) as Extract<Turn, { role: 'interviewer' }>;
  return { seq: row.seq, at: row.at, role: 'interviewer', text: row.text, covered, revisit, profile, concludes, execution };
}

function readTurns(ws: WorkspaceContext, sessionDigest: string): Turn[] {
  return ws.sql
    .exec<TurnRow>(`SELECT seq, at, role, text, message_id, reply_json FROM turns WHERE session_digest = ? ORDER BY seq`, sessionDigest)
    .toArray()
    .map(toTurn);
}

type AttemptRow = { for_seq: number; attempt: number; claimed_at: number; outcome: 'pending' | 'replied' | 'failed' | 'uncertain' };

const ATTEMPT_COLUMNS = 'for_seq, attempt, claimed_at, outcome';

function pendingAttempt(ws: WorkspaceContext, sessionDigest: string): AttemptRow | null {
  return ws.sql
    .exec<AttemptRow>(`SELECT ${ATTEMPT_COLUMNS} FROM turn_attempts WHERE session_digest = ? AND outcome = 'pending'`, sessionDigest)
    .toArray()[0] ?? null;
}

function latestAttempt(ws: WorkspaceContext, sessionDigest: string, forSeq: number): AttemptRow | null {
  return ws.sql
    .exec<AttemptRow>(
      `SELECT ${ATTEMPT_COLUMNS} FROM turn_attempts WHERE session_digest = ? AND for_seq = ? ORDER BY attempt DESC LIMIT 1`,
      sessionDigest, forSeq,
    )
    .toArray()[0] ?? null;
}

/** Interviewer calls running at `now`: claims neither settled nor stale. */
export function runningCalls(sql: SqlStorage, now: number): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM turn_attempts WHERE outcome = 'pending' AND claimed_at >= ?`, now - CLAIM_STALE_MS).one().n;
}

function isStale(attempt: AttemptRow, now: number): boolean {
  return now - attempt.claimed_at > CLAIM_STALE_MS;
}

type BeginTurnReply = ObjectReply<'beginTurn'>;

/**
 * What the record says of the call that answers `forSeq` (0 for the opening):
 * its reply, a call still running, or a call that failed or may have run.
 * `asked` is the participant turn the caller sent, to give back with a reply.
 */
function turnState(ws: WorkspaceContext, sessionDigest: string, turns: Turn[], forSeq: number, asked: Turn[]): BeginTurnReply {
  const reply = turns.find((turn) => turn.seq > forSeq && turn.role === 'interviewer');
  if (reply) return { status: 'replay', turns: [...asked, reply] };
  const attempt = latestAttempt(ws, sessionDigest, forSeq);
  // An answer stored with no call is the one that filled the model's input.
  if (!attempt) return { status: 'input-full' };
  if (attempt.outcome === 'pending') return { status: 'pending', since: attempt.claimed_at };
  return { status: attempt.outcome === 'failed' ? 'failed' : 'uncertain', forSeq };
}

const CLIENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const IMPORT_FAMILY = 'import-interview';
const MAX_IMPORT_KEY_CHARS = 256;
const MAX_SOURCE_LABEL_CHARS = 500;
const MAX_SPEAKER_LABEL_CHARS = 200;

function isTurnRequest(request: unknown): request is Methods.TurnRequest {
  const candidate = request as Methods.TurnRequest | undefined;
  switch (candidate?.kind) {
    case 'opening':
      return true;
    case 'answer':
      return typeof candidate.messageId === 'string' && CLIENT_ID.test(candidate.messageId)
        && typeof candidate.text === 'string' && candidate.text.trim() !== ''
        && (candidate.stimulusEvents === undefined || validateStimulusMilestoneEvents(candidate.stimulusEvents) !== null)
        && (candidate.stimulusImage === undefined || validateStimulusImage(candidate.stimulusImage) !== null);
    case 'ask-again':
      return Number.isSafeInteger(candidate.forSeq) && candidate.forSeq >= 0
        && typeof candidate.requestId === 'string' && CLIENT_ID.test(candidate.requestId);
    default:
      return false;
  }
}

/** One claimed call: what the prompt is built from, and where its reply goes. */
type Claim = {
  session: SessionRow;
  protocol: Protocol;
  turns: Turn[];
  /** The answer this request stored. */
  wrote: Turn[];
  stimulusEvents: StimulusMilestoneEvent[];
  /** Ephemeral visual context for this call alone; never written to storage. */
  stimulusImage?: StimulusImage;
  forSeq: number;
  attempt: number;
};

function isFull(turns: readonly Turn[]): boolean {
  return renderTurns(turns).length > MODEL_INPUT_CHARS;
}

/**
 * The first step of a turn, in one transaction: the answer stored, the
 * participant budgets charged and the claim written; or the reply that needs
 * no call. A session has one claim at a time.
 */
function claimTurn(ws: WorkspaceContext, input: Methods.BeginTurnInput): { reply: BeginTurnReply } | { claim: Claim } {
  const held = holdFor(ws, METHODS.beginTurn.operationClass);
  if (held) return { reply: held };
  const { sql } = ws;
  const { sessionDigest, request, now } = input;
  const session = readSession(ws, sessionDigest);
  if (!session) return { reply: notFound };
  const ended = endedOrLapse(ws, session, now);
  if (ended) return { reply: { status: 'ended', ...ended } };

  const running = pendingAttempt(ws, sessionDigest);
  if (running && !isStale(running, now)) return { reply: { status: 'pending', since: running.claimed_at } };
  if (running) sql.exec(`UPDATE turn_attempts SET outcome = 'uncertain' WHERE session_digest = ? AND outcome = 'pending'`, sessionDigest);

  const turns = readTurns(ws, sessionDigest);
  const last = turns.at(-1);
  const wrote: Turn[] = [];
  let forSeq: number;
  let requestId: string | null = null;

  if (request.kind === 'opening') {
    if (last || latestAttempt(ws, sessionDigest, 0)) return { reply: turnState(ws, sessionDigest, turns, 0, []) };
    forSeq = 0;
  } else if (request.kind === 'answer') {
    if (request.text.length > MAX_ANSWER_CHARS) return { reply: { status: 'too-long' } };
    const delivered = turns.find((turn) => turn.role === 'participant' && turn.messageId === request.messageId);
    if (delivered) {
      return { reply: delivered.text === request.text ? turnState(ws, sessionDigest, turns, delivered.seq, [delivered]) : { status: 'conflict' } };
    }
    // An answer follows the opening.
    if (!last) return { reply: invalid };
    // Past the limit, the answer to the interviewer's last question is still stored; nothing after it is.
    if (last.role === 'participant' && isFull(turns)) return { reply: { status: 'input-full' } };
    const answer: Turn = { seq: last.seq + 1, at: now, role: 'participant', text: request.text, messageId: request.messageId };
    wrote.push(answer);
    turns.push(answer);
    forSeq = answer.seq;
  } else {
    const asked = sql.exec<{ for_seq: number }>(
      `SELECT for_seq FROM turn_attempts WHERE session_digest = ? AND request_id = ?`, sessionDigest, request.requestId,
    ).toArray()[0];
    if (asked) return { reply: asked.for_seq === request.forSeq ? turnState(ws, sessionDigest, turns, asked.for_seq, []) : invalid };
    // Asking again is for the last thing said, when its call failed or may have run.
    if (request.forSeq !== (last?.seq ?? 0) || last?.role === 'interviewer') {
      const state = turnState(ws, sessionDigest, turns, request.forSeq, []);
      return { reply: state.status === 'replay' ? state : invalid };
    }
    if (isFull(turns)) return { reply: { status: 'input-full' } };
    forSeq = request.forSeq;
    requestId = request.requestId;
  }

  const protocol = readStoredRevision(ws, session.study_id, session.revision)?.protocol;
  if (!protocol) return { reply: unavailable };
  const full = isFull(turns);
  if (!full) {
    const charged = chargeBudgetWindows(ws, input.budget.counters, now);
    if (charged.status === 'corrupt') {
      logCorruptRecord('beginTurn');
      return { reply: unavailable };
    }
    if (charged.status === 'limited') return { reply: { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds } };
  }
  const hasStimulus = Boolean(protocol.stimulus);
  const validatedEvents =
    hasStimulus && request.kind === 'answer' && request.stimulusEvents && request.stimulusEvents.length > 0
      ? (validateStimulusMilestoneEvents(request.stimulusEvents) ?? [])
      : [];
  for (const answer of wrote) {
    sql.exec(
      `INSERT INTO turns (session_digest, seq, at, role, text, message_id) VALUES (?, ?, ?, 'participant', ?, ?)`,
      sessionDigest, answer.seq, answer.at, answer.text, (answer as Extract<Turn, { role: 'participant' }>).messageId,
    );
    validatedEvents.forEach((event, ord) => {
      sql.exec(
        `INSERT INTO session_stimulus_events (session_digest, for_seq, ord, at_ms, kind, label, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        sessionDigest,
        answer.seq,
        ord,
        event.atMs,
        event.kind,
        event.label,
        event.detail,
      );
    });
    sql.exec(`UPDATE sessions SET last_turn_at = ? WHERE id_digest = ?`, now, sessionDigest);
  }
  if (full) return { reply: { status: 'input-full' } };

  const stimulusEvents = hasStimulus
    ? sql
        .exec<{ at_ms: number; kind: StimulusMilestoneEvent['kind']; label: string; detail: string | null }>(
          `SELECT at_ms, kind, label, detail FROM (
             SELECT for_seq, ord, at_ms, kind, label, detail
               FROM session_stimulus_events
              WHERE session_digest = ?
              ORDER BY for_seq DESC, ord DESC
              LIMIT ?
           ) ORDER BY for_seq ASC, ord ASC`,
          sessionDigest,
          MAX_STIMULUS_EVENTS_PER_TURN,
        )
        .toArray()
        .map((row): StimulusMilestoneEvent => ({
          atMs: row.at_ms,
          kind: row.kind,
          label: row.label,
          detail: row.detail,
        }))
    : [];

  const attempt = (latestAttempt(ws, sessionDigest, forSeq)?.attempt ?? 0) + 1;
  sql.exec(
    `INSERT INTO turn_attempts (session_digest, for_seq, attempt, claimed_at, outcome, request_id) VALUES (?, ?, ?, ?, 'pending', ?)`,
    sessionDigest, forSeq, attempt, now, requestId,
  );
  const hasHtmlStimulus = protocol.stimulus?.source.kind === 'html';
  const validatedImage =
    hasHtmlStimulus && request.kind === 'answer' && request.stimulusImage !== undefined
      ? (validateStimulusImage(request.stimulusImage) ?? undefined)
      : undefined;
  return {
    claim: {
      session,
      protocol,
      turns,
      wrote,
      stimulusEvents,
      ...(validatedImage ? { stimulusImage: validatedImage } : {}),
      forSeq,
      attempt,
    },
  };
}

type CallOutcome = Served<InterviewerReply> | 'failed' | 'uncertain';

/**
 * The one request to the provider: the adapter for the version's interview
 * model, the Worker's own keys and gateway route, no retry. A refusal or a
 * reply that cannot be read is `failed`; anything that leaves it unknown
 * whether the call ran is `uncertain`.
 */
async function askInterviewer(env: WorkspaceEnv, claim: Claim, now: number): Promise<CallOutcome> {
  const choice = claim.protocol.models.interview;
  let adapter;
  try {
    const route = resolveProviderRoute(env);
    if (!route.ok) throw new Error(route.error);
    const key = (provider: AIProviderType) => providerKeyFromEnv(env, provider);
    const { providerFor } = await import('../../src/lib/providers');
    adapter = providerFor(choice, {
      geminiApiKey: key('gemini'),
      anthropicApiKey: key('claude'),
      openaiApiKey: key('openai'),
      openrouterApiKey: key('openrouter'),
      route: route.route,
    });
  } catch {
    // No adapter, so no request was made.
    logRequestEvent({ event: 'workspace.store', reason: 'provider-failure', operation: 'beginTurn', provider: choice.provider });
    return 'failed';
  }
  try {
    return await interviewerTurn(adapter, {
      protocol: claim.protocol,
      language: claim.session.language,
      turns: claim.turns,
      minutesSinceConsent: (now - claim.session.accepted_at) / 60_000,
      ...(claim.stimulusEvents.length > 0 ? { stimulusEvents: claim.stimulusEvents } : {}),
      ...(claim.stimulusImage ? { stimulusImage: claim.stimulusImage } : {}),
    });
  } catch (error) {
    return classifyProviderException(error).outcome.kind === 'uncertain' ? 'uncertain' : 'failed';
  }
}

/**
 * The last step of a turn, in one transaction: the claim settled and, for a
 * reply, the interviewer's turn recorded. A claim that is no longer this
 * call's to settle (the session ended or its time passed, or the claim went
 * stale and was read as uncertain) records nothing, and the reply is what the
 * record says.
 */
function settleTurn(ws: WorkspaceContext, claim: Claim, outcome: CallOutcome, at: number): BeginTurnReply {
  const held = holdFor(ws, METHODS.beginTurn.operationClass);
  if (held) return held;
  const { sql } = ws;
  const digest = claim.session.id_digest;
  const session = readSession(ws, digest);
  if (!session) return notFound;
  const ended = endedOrLapse(ws, session, at);
  if (ended) return { status: 'ended', ...ended };
  const settled = sql.exec(
    `UPDATE turn_attempts SET outcome = ?
      WHERE session_digest = ? AND for_seq = ? AND attempt = ? AND outcome = 'pending' AND claimed_at >= ?`,
    typeof outcome === 'string' ? outcome : 'replied', digest, claim.forSeq, claim.attempt, at - CLAIM_STALE_MS,
  );
  if (settled.rowsWritten === 0) {
    sql.exec(`UPDATE turn_attempts SET outcome = 'uncertain' WHERE session_digest = ? AND outcome = 'pending' AND claimed_at < ?`, digest, at - CLAIM_STALE_MS);
    return turnState(ws, digest, readTurns(ws, digest), claim.forSeq, claim.wrote);
  }
  if (typeof outcome === 'string') return { status: outcome, forSeq: claim.forSeq };

  const { value, execution } = outcome;
  const reply: Turn = { seq: (claim.turns.at(-1)?.seq ?? 0) + 1, at, role: 'interviewer', ...value, execution };
  const { covered, revisit, profile, concludes } = value;
  sql.exec(
    `INSERT INTO turns (session_digest, seq, at, role, text, reply_json) VALUES (?, ?, ?, 'interviewer', ?, ?)`,
    digest, reply.seq, at, reply.text, JSON.stringify({ covered, revisit, profile, concludes, execution }),
  );
  sql.exec(`UPDATE sessions SET last_turn_at = ? WHERE id_digest = ?`, at, digest);
  const turns = [...claim.wrote, reply];
  if (!concludes) return { status: 'recorded', turns };
  endSession(ws, session, 'concluded', at);
  return { status: 'recorded', turns, ended: { how: 'concluded' } };
}

/**
 * Stores the answer and the claim, then makes the call; the call and its
 * record are one promise passed to `waitUntil`, so a caller that goes away
 * does not cancel it, and the reply waits for the same promise. A failure to
 * record leaves the claim pending, which reads as uncertain once it is stale.
 */
export const beginTurn = async (
  ws: WorkspaceContext,
  input: Methods.BeginTurnInput,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<BeginTurnReply> => {
  let claimed: ReturnType<typeof claimTurn>;
  try {
    if (!isHex64(input?.sessionDigest) || !isTurnRequest(input.request) || !isValidCounterList(input.budget?.counters) || !isSafeTime(input.now)) {
      return invalid;
    }
    claimed = ws.storage.transactionSync(() => claimTurn(ws, input));
  } catch (error) {
    logStorageFailure('beginTurn', error);
    return unavailable;
  }
  if ('reply' in claimed) return claimed.reply;
  const { claim } = claimed;
  const call = (async (): Promise<BeginTurnReply> => {
    const began = Date.now();
    const outcome = await askInterviewer(ws.env, claim, input.now);
    const at = input.now + (Date.now() - began);
    try {
      return await ws.storage.transaction(async () => {
        const settled = settleTurn(ws, claim, outcome, at);
        if (settled.status === 'recorded' && settled.ended?.how === 'concluded') {
          await armAlarmNoLaterThan(ws.storage, at);
        }
        return settled;
      });
    } catch (error) {
      logStorageFailure('beginTurn', error);
      return unavailable;
    }
  })();
  waitUntil(call);
  return call;
};

// ---------- The participant's other steps ----------

export const startSession: OpenStep<'startSession'> = async (ws, input) => {
  try {
    if (
      !isHex64(input?.sessionDigest) || !isHex64(input.linkId) || typeof input.studyId !== 'string' || !isRevision(input.revision)
      || !isInterviewLanguage(input.language) || !isValidCounterList(input.budget?.counters) || !isSafeTime(input.now)
    ) {
      return invalid;
    }
    const { sessionDigest, linkId, studyId, revision, language, now } = input;
    return await ws.storage.transaction(async (): Promise<ObjectReply<'startSession'>> => {
      const held = holdFor(ws, METHODS.startSession.operationClass);
      if (held) return held;
      const existing = readSession(ws, sessionDigest);
      if (existing) {
        return existing.link_id === linkId && existing.study_id === studyId ? { status: 'already-started', session: toSession(existing) } : invalid;
      }
      const link = resolveLink(ws, linkId, now, 'entry');
      if (link.status === 'corrupt') {
        logCorruptRecord('startSession');
        return unavailable;
      }
      if (link.status !== 'found') return { status: 'link-inactive' };
      if (link.link.studyId !== studyId) return invalid;
      const found = readStudyWithCurrent(ws, studyId);
      if (!found?.current) return { status: 'link-inactive' };
      if (found.study.collecting === 'paused') return { status: 'paused' };
      // Consent binds the version the page offered, whatever was saved since.
      const offered = revision === found.study.revision ? found.current : readStoredRevision(ws, studyId, revision);
      if (!offered || !offered.protocol.languages.includes(language)) return invalid;
      const charged = chargeBudgetWindows(ws, input.budget.counters, now);
      if (charged.status === 'corrupt') {
        logCorruptRecord('startSession');
        return unavailable;
      }
      if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };
      const session: SessionRow = {
        id_digest: sessionDigest, study_id: studyId, link_id: linkId, revision, language,
        accepted_at: now, last_turn_at: now, ends_by: now + SESSION_MAX_MS, ended_at: null, ended_how: null,
      };
      ws.sql.exec(
        `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        sessionDigest, studyId, linkId, revision, language, now, now, session.ends_by,
      );
      await armAlarmNoLaterThan(ws.storage, lapsesAt(session));
      return { status: 'started', session: toSession(session) };
    });
  } catch (error) {
    logStorageFailure('startSession', error);
    return unavailable;
  }
};

/** The participant ends an open session as `how`: null once done, or why it was not theirs to end. */
async function endByParticipant(
  ws: WorkspaceContext,
  input: { sessionDigest: string; now: number },
  how: 'finished' | 'withdrawn',
): Promise<Methods.Held | Methods.Unavailable | Methods.Invalid | Methods.NotFound | ({ status: 'already-ended' } & Ended) | null> {
  try {
    if (!isHex64(input?.sessionDigest) || !isSafeTime(input.now)) return invalid;
    return await ws.storage.transaction(async () => {
      const held = holdFor(ws, METHODS[how === 'finished' ? 'finishSession' : 'leaveSession'].operationClass);
      if (held) return held;
      const session = readSession(ws, input.sessionDigest);
      if (!session) return notFound;
      const ended = endedOrLapse(ws, session, input.now);
      if (ended) return { status: 'already-ended' as const, ...ended };
      const { kept } = endSession(ws, session, how, input.now);
      if (kept && isComplete(how)) await armAlarmNoLaterThan(ws.storage, input.now);
      return null;
    });
  } catch (error) {
    logStorageFailure('endByParticipant', error);
    return unavailable;
  }
}

export const finishSession: OpenStep<'finishSession'> = async (ws, input) => (await endByParticipant(ws, input, 'finished')) ?? { status: 'finished' };
/** "Leave and delete": the turns go at once and no interview is kept. */
export const leaveSession: OpenStep<'leaveSession'> = async (ws, input) => (await endByParticipant(ws, input, 'withdrawn')) ?? { status: 'deleted' };

/** What the participant's pages show beyond the conversation, from the session's version in its language. */
function pageOf(protocol: Protocol, language: InterviewLanguage, studyId: string): Methods.SessionPage {
  return {
    name: protocol.name,
    ground: studyGround(studyId, protocol.ground),
    language,
    voice: protocol.voice,
    ...(protocol.interviewerVoice && protocol.interviewerVoice !== 'off' ? { interviewerVoice: protocol.interviewerVoice } : {}),
    thankYou: textIn(protocol.thankYou, language),
    ...(protocol.researcherContact ? { researcherContact: protocol.researcherContact } : {}),
    ...(protocol.stimulus
      ? {
          stimulus: {
            title: protocol.stimulus.title,
            task: protocol.stimulus.task,
            source:
              protocol.stimulus.source.kind === 'html'
                ? {
                    kind: 'html',
                    stimulusId: protocol.stimulus.source.stimulusId,
                    sha256: protocol.stimulus.source.sha256,
                    ...(protocol.stimulus.source.observeInteractions === true ? { observeInteractions: true } : {}),
                  }
                : protocol.stimulus.source,
          },
        }
      : {}),
  };
}

/**
 * What the participant's page shows after a reload or a lost reply: the turns
 * as stored, a call still running, or one that may have run. It writes
 * nothing: a session past its time reads as lapsed before the sweep records it.
 */
export const sessionState: OpenStep<'sessionState'> = async (ws, input) => {
  try {
    if (!isHex64(input?.sessionDigest) || !isSafeTime(input.now)) return invalid;
    return ws.storage.transactionSync((): ObjectReply<'sessionState'> => {
      const held = holdFor(ws, METHODS.sessionState.operationClass);
      if (held) return held;
      const session = readSession(ws, input.sessionDigest);
      if (!session) return notFound;
      const protocol = readStoredRevision(ws, session.study_id, session.revision)?.protocol;
      if (!protocol) return unavailable;
      const page = pageOf(protocol, session.language, session.study_id);
      const interviewId = interviewIdOf(session.id_digest);
      if (session.ended_how !== null) {
        const kept = wasKept(ws, session.id_digest);
        // The farewell is the last turn of an interview that ended on it, while the interview is kept.
        const closing = session.ended_how === 'concluded' && kept ? ws.sql
          .exec<{ text: string }>(`SELECT text FROM turns WHERE session_digest = ? ORDER BY seq DESC LIMIT 1`, session.id_digest)
          .toArray()[0]?.text
          : undefined;
        return { status: 'ended', page, how: session.ended_how, interviewId: kept ? interviewId : null, ...(closing ? { closing } : {}) };
      }
      const lapses = lapsesAt(session);
      // The interview a lapse keeps has this id once the lapse is recorded.
      if (input.now >= lapses) {
        return { status: 'ended', page, how: 'lapsed', interviewId: keeps(ws, session.id_digest, 'lapsed', protocol.unfinished) ? interviewId : null };
      }
      const turns = readTurns(ws, session.id_digest);
      const last = turns.at(-1);
      const attempt = last?.role === 'interviewer' ? null : latestAttempt(ws, session.id_digest, last?.seq ?? 0);
      const pending = attempt?.outcome === 'pending' && !isStale(attempt, input.now);
      return {
        status: 'open',
        page,
        turns,
        ...(attempt && pending ? { pending: { since: attempt.claimed_at } } : {}),
        ...(attempt && !pending && attempt.outcome !== 'failed' ? { uncertain: { forSeq: attempt.for_seq } } : {}),
        endsBy: lapses,
      };
    });
  } catch (error) {
    logStorageFailure('sessionState', error);
    return unavailable;
  }
};

/** Serves an HTML prototype stimulus only while the participant's session is open and its pinned revision references it. */
export const readParticipantStimulus: OpenStep<'readParticipantStimulus'> = async (ws, input) => {
  try {
    if (
      !isHex64(input?.sessionDigest)
      || typeof input.stimulusId !== 'string'
      || !STIMULUS_ID.test(input.stimulusId)
      || !isSafeTime(input.now)
    ) {
      return invalid;
    }
    return ws.storage.transactionSync((): ObjectReply<'readParticipantStimulus'> => {
      const held = holdFor(ws, METHODS.readParticipantStimulus.operationClass);
      if (held) return held;
      const session = readSession(ws, input.sessionDigest);
      // Like sessionState, readParticipantStimulus is a read (`writes: false`): it applies `lapsesAt` without mutating a frozen or recovery workspace.
      if (!session || session.ended_how !== null || input.now >= lapsesAt(session)) return notFound;
      const protocol = readStoredRevision(ws, session.study_id, session.revision)?.protocol;
      if (!protocol) return unavailable;
      if (
        protocol.stimulus?.source.kind !== 'html'
        || protocol.stimulus.source.stimulusId !== input.stimulusId
      ) {
        return notFound;
      }
      const row = ws.sql
        .exec<{ html: string; sha256: string }>(
          `SELECT html, sha256 FROM study_stimuli WHERE study_id = ? AND id = ?`,
          session.study_id,
          input.stimulusId,
        )
        .toArray()[0];
      if (!row || row.sha256 !== protocol.stimulus.source.sha256) return notFound;
      return { status: 'found', html: row.html, sha256: row.sha256 };
    });
  } catch (error) {
    logStorageFailure('readParticipantStimulus', error);
    return unavailable;
  }
};

/** A transcription is admitted for an open session whose version takes voice through the installation or the interview provider. */
export const admitTranscription: OpenStep<'admitTranscription'> = async (ws, input) => {
  try {
    if (
      !isHex64(input?.sessionDigest)
      || !isValidCounterList(input.budget?.counters)
      || !isSafeTime(input.now)
      || (input.v8 !== undefined && typeof input.v8 !== 'boolean')
    ) return invalid;
    return ws.storage.transactionSync((): ObjectReply<'admitTranscription'> => {
      const held = holdFor(ws, METHODS.admitTranscription.operationClass);
      if (held) return held;
      const session = readSession(ws, input.sessionDigest);
      if (!session) return notFound;
      if (endedOrLapse(ws, session, input.now)) return { status: 'ended' };
      const protocol = readStoredRevision(ws, session.study_id, session.revision)?.protocol;
      if (!protocol) return unavailable;
      if (protocol.voice !== 'installation' && protocol.voice !== 'provider') return { status: 'not-offered' };
      if (protocol.voice === 'provider' && input.v8 !== true) return unavailable;
      const charged = chargeBudgetWindows(ws, input.budget.counters, input.now);
      if (charged.status === 'corrupt') {
        logCorruptRecord('admitTranscription');
        return unavailable;
      }
      if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };
      if (protocol.voice === 'provider') {
        return { status: 'admitted', language: session.language, mode: 'provider', interviewProvider: protocol.models.interview.provider };
      }
      return { status: 'admitted', language: session.language };
    });
  } catch (error) {
    logStorageFailure('admitTranscription', error);
    return unavailable;
  }
};

/** Spoken interviewer synthesis is admitted only for a stored interviewer turn of an open session whose version offers provider speech. */
export const admitSpeech: OpenStep<'admitSpeech'> = async (ws, input) => {
  try {
    if (
      !isHex64(input?.sessionDigest)
      || typeof input.turnSeq !== 'number' || !Number.isSafeInteger(input.turnSeq) || input.turnSeq < 1
      || !isValidCounterList(input.budget?.counters)
      || !isSafeTime(input.now)
    ) {
      return invalid;
    }
    return ws.storage.transactionSync((): ObjectReply<'admitSpeech'> => {
      const held = holdFor(ws, METHODS.admitSpeech.operationClass);
      if (held) return held;
      const session = readSession(ws, input.sessionDigest);
      if (!session) return notFound;
      if (endedOrLapse(ws, session, input.now)) return { status: 'ended' };
      const protocol = readStoredRevision(ws, session.study_id, session.revision)?.protocol;
      if (!protocol) return unavailable;
      if (protocol.interviewerVoice !== 'provider') return { status: 'not-offered' };
      const turnRow = ws.sql
        .exec<{ text: string }>(
          `SELECT text FROM turns WHERE session_digest = ? AND seq = ? AND role = 'interviewer'`,
          input.sessionDigest,
          input.turnSeq,
        )
        .toArray()[0];
      if (!turnRow) return notFound;
      const charged = chargeBudgetWindows(ws, input.budget.counters, input.now);
      if (charged.status === 'corrupt') {
        logCorruptRecord('admitSpeech');
        return unavailable;
      }
      if (charged.status === 'limited') return { status: 'limited', retryAfterSeconds: charged.retryAfterSeconds };
      return {
        status: 'admitted',
        text: turnRow.text,
        language: session.language,
        interviewProvider: protocol.models.interview.provider,
      };
    });
  } catch (error) {
    logStorageFailure('admitSpeech', error);
    return unavailable;
  }
};

// ---------- Kept interviews ----------

type InterviewRow = {
  id: string;
  study_id: string;
  number: number;
  completed_at: number;
  session_digest: string | null;
  ending: Ending | null;
  imported_at: number | null;
  imported_by: string | null;
  conducted_at: number | null;
  source_label: string | null;
  session_revision: number | null;
  study_revision: number | null;
  record_revision: string | number | null;
  link_id: string | null;
  link_label: string | null;
  reading_status: Methods.InterviewReadingStatus;
};

const INTERVIEW_READING_STATUS_SQL = `CASE
  WHEN EXISTS (SELECT 1 FROM readings rd WHERE rd.interview_id = i.id)
    OR (
      i.record_json IS NOT NULL
      AND (
        EXISTS (SELECT 1 FROM analysis a WHERE a.interview_id = i.id AND a.status = 'complete' AND a.synthesis_json IS NOT NULL)
        OR (
          NOT EXISTS (SELECT 1 FROM analysis a WHERE a.interview_id = i.id)
          AND json_valid(i.record_json)
          AND json_type(i.record_json, '$.synthesis') = 'object'
        )
      )
    )
    THEN 'ready'
  WHEN EXISTS (
    SELECT 1 FROM analysis_runs ar
     WHERE ar.interview_id = i.id AND ar.kind = 'reading' AND ar.state IN ('pending', 'claimed', 'started')
  )
    OR (
      i.record_json IS NOT NULL
      AND EXISTS (SELECT 1 FROM analysis a WHERE a.interview_id = i.id AND a.status IN ('pending', 'running'))
    )
    THEN 'running'
  WHEN EXISTS (
    SELECT 1 FROM analysis_runs ar
     WHERE ar.interview_id = i.id AND ar.kind = 'reading' AND ar.state IN ('failed', 'recovery-required')
  )
    OR (
      i.record_json IS NOT NULL
      AND EXISTS (SELECT 1 FROM analysis a WHERE a.interview_id = i.id AND a.status = 'failed')
    )
    THEN 'failed'
  ELSE 'none'
END`;

const INTERVIEW_SELECT_COLUMNS = `i.id, i.study_id, i.number, i.completed_at, i.session_digest, i.ending,
  imp.imported_at, imp.imported_by, imp.conducted_at, imp.source_label,
  s.revision AS session_revision, i.study_revision,
  CASE WHEN i.record_json IS NOT NULL AND json_valid(i.record_json)
    THEN json_extract(i.record_json, '$.studyRevision') END AS record_revision,
  pl.id AS link_id, pl.label AS link_label,
  ${INTERVIEW_READING_STATUS_SQL} AS reading_status`;

const INTERVIEW_SELECT_FROM = `FROM interviews i
  LEFT JOIN imported_interviews imp ON imp.interview_id = i.id
  LEFT JOIN sessions s ON s.id_digest = i.session_digest
  LEFT JOIN participant_links pl ON pl.id = COALESCE(s.link_id, i.link_id) AND pl.study_id = i.study_id`;

function toListItem(row: InterviewRow): Methods.InterviewListItem {
  const isImported = row.imported_at !== null && row.imported_by !== null;
  const revision = isImported
    ? null
    : isRevision(row.session_revision)
      ? row.session_revision
      : isRevision(row.study_revision)
        ? row.study_revision
        : isRevision(row.record_revision)
          ? row.record_revision
          : null;
  return {
    id: row.id,
    studyId: row.study_id,
    number: row.number,
    ended: row.session_digest !== null && row.ending !== null ? { sessionDigest: row.session_digest, how: row.ending, at: row.completed_at } : null,
    ...(row.imported_at !== null && row.imported_by !== null
      ? {
          imported: {
            at: row.imported_at,
            by: row.imported_by,
            conductedAt: row.conducted_at,
            sourceLabel: row.source_label,
          },
        }
      : {}),
    completedAt: row.completed_at,
    revision,
    link: !isImported && row.link_id !== null && row.link_label !== null ? { id: row.link_id, label: row.link_label } : null,
    readingStatus: row.reading_status,
  };
}

/** Kept interviews returned in one `listInterviews` page. */
export const INTERVIEWS_PAGE_SIZE = 500;
const INTERVIEW_CURSOR = /^[1-9]\d{0,15}$/;

function parseInterviewCursor(cursor: unknown): number | null {
  if (typeof cursor !== 'string' || !INTERVIEW_CURSOR.test(cursor)) return null;
  const number = Number(cursor);
  return Number.isSafeInteger(number) ? number : null;
}

export const listInterviews: ResearcherStep<'listInterviews'> = (ws, _grant, input) => {
  let after = 0;
  if (input.cursor !== undefined) {
    const parsed = parseInterviewCursor(input.cursor);
    if (parsed === null) return invalid;
    after = parsed;
  }
  const rows = ws.sql
    .exec<InterviewRow>(
      `SELECT ${INTERVIEW_SELECT_COLUMNS}
         ${INTERVIEW_SELECT_FROM}
        WHERE i.study_id = ? AND i.number IS NOT NULL AND i.number > ?
        ORDER BY i.number LIMIT ?`,
      input.studyId,
      after,
      INTERVIEWS_PAGE_SIZE + 1,
    )
    .toArray();
  const page = rows.slice(0, INTERVIEWS_PAGE_SIZE);
  const interviews = page.map(toListItem);
  const last = page.at(-1);
  return {
    status: 'interviews',
    interviews,
    ...(rows.length > INTERVIEWS_PAGE_SIZE && last ? { nextCursor: String(last.number) } : {}),
  };
};

export const readInterview: ResearcherStep<'readInterview'> = (ws, _grant, input) => {
  if (!Number.isSafeInteger(input.number)) return invalid;
  const row = ws.sql
    .exec<InterviewRow>(
      `SELECT ${INTERVIEW_SELECT_COLUMNS}
         ${INTERVIEW_SELECT_FROM}
        WHERE i.study_id = ? AND i.number = ?`,
      input.studyId,
      input.number,
    )
    .toArray()[0];
  if (!row) return notFound;
  const transcript = transcriptOf(ws, row.id);
  if (!transcript) return notFound;
  const people = transcript.kind === 'imported' ? peopleByIds(ws, [transcript.importedBy]) : [];
  return { status: 'found', interview: toListItem(row), transcript, people };
};

export const importInterview: ResearcherStep<'importInterview'> = (ws, grant, input) => {
  if (
    typeof input.studyId !== 'string' || !STUDY_ID.test(input.studyId)
    || typeof input.idempotencyKey !== 'string'
    || !isInterviewLanguage(input.language)
    || !isRepresentableTime(input.now)
  ) {
    return invalid;
  }
  const idempotencyKey = input.idempotencyKey.trim();
  if (
    idempotencyKey.length === 0
    || input.idempotencyKey.length > MAX_IMPORT_KEY_CHARS
    || /[\u0000-\u001F\u007F]/.test(input.idempotencyKey)
    || hasLoneSurrogate(input.idempotencyKey)
  ) {
    return invalid;
  }
  if (input.conductedAt !== undefined && input.conductedAt !== null && !isRepresentableTime(input.conductedAt)) {
    return invalid;
  }
  const conductedAt = input.conductedAt ?? null;
  if (
    input.sourceLabel !== undefined
    && input.sourceLabel !== null
    && (
      typeof input.sourceLabel !== 'string'
      || input.sourceLabel.length > MAX_SOURCE_LABEL_CHARS
      || /[\u0000-\u001F\u007F]/.test(input.sourceLabel)
      || hasLoneSurrogate(input.sourceLabel)
    )
  ) {
    return invalid;
  }
  const trimmedSource = typeof input.sourceLabel === 'string' ? input.sourceLabel.trim() : '';
  const sourceLabel = trimmedSource.length > 0 ? trimmedSource : null;

  if (!Array.isArray(input.turns) || input.turns.length === 0) return invalid;
  const normalizedTurns: Array<{
    role: 'interviewer' | 'participant';
    speaker: string | null;
    text: string;
    offsetMs: number | null;
  }> = [];
  let totalChars = 0;
  let hasParticipant = false;
  for (const turn of input.turns) {
    if (!isPlainObject(turn)) return invalid;
    if (turn.role !== 'interviewer' && turn.role !== 'participant') return invalid;
    if (
      typeof turn.text !== 'string'
      || turn.text.trim() === ''
      || turn.text.length > MAX_ANSWER_CHARS
      || hasLoneSurrogate(turn.text)
    ) {
      return invalid;
    }
    if (
      turn.speaker !== undefined
      && turn.speaker !== null
      && (
        typeof turn.speaker !== 'string'
        || turn.speaker.length > MAX_SPEAKER_LABEL_CHARS
        || /[\u0000-\u001F\u007F]/.test(turn.speaker)
        || hasLoneSurrogate(turn.speaker)
      )
    ) {
      return invalid;
    }
    if (turn.offsetMs !== undefined && turn.offsetMs !== null && !isValidRecordingOffsetMs(turn.offsetMs)) return invalid;
    totalChars += turn.text.length;
    if (totalChars > MAX_IMPORTED_TRANSCRIPT_CHARS) return invalid;
    if (turn.role === 'participant') hasParticipant = true;
    const speaker = typeof turn.speaker === 'string' && turn.speaker.trim() !== '' ? turn.speaker.trim() : null;
    normalizedTurns.push({ role: turn.role, speaker, text: turn.text, offsetMs: turn.offsetMs ?? null });
  }
  if (!hasParticipant) return invalid;

  const found = readStudyWithCurrent(ws, input.studyId);
  if (!found?.current || isFenced(ws, 'study', input.studyId, input.now)) return notFound;

  const requestSha256 = createHash('sha256')
    .update(
      JSON.stringify({
        language: input.language,
        conductedAt,
        sourceLabel,
        turns: normalizedTurns.map((turn) => ({
          role: turn.role,
          speaker: turn.speaker,
          text: turn.text,
          ...(turn.offsetMs !== null ? { offsetMs: turn.offsetMs } : {}),
        })),
      }),
      'utf8',
    )
    .digest('hex');

  const receiptKey = `${input.studyId}:${idempotencyKey}`;
  const receipt = ws.sql
    .exec<{ fingerprint: string; disposition: string; expires_at: number }>(
      `SELECT fingerprint, disposition, expires_at FROM idempotency_receipts
        WHERE operation_family = ? AND target_id = ? AND key_digest = ?
        LIMIT 1`,
      IMPORT_FAMILY,
      input.studyId,
      receiptKey,
    )
    .toArray()[0];

  const existing = ws.sql
    .exec<{ interview_id: string; request_sha256: string }>(
      `SELECT interview_id, request_sha256 FROM imported_interviews WHERE study_id = ? AND idempotency_key = ?`,
      input.studyId,
      idempotencyKey,
    )
    .toArray()[0];

  if (receipt && receipt.expires_at > input.now) {
    if (receipt.disposition === 'deleted' || receipt.fingerprint !== requestSha256 || !existing) {
      return { status: 'key-reused' };
    }
  }
  if (existing) {
    if (existing.request_sha256 !== requestSha256) return { status: 'key-reused' };
    const row = ws.sql
      .exec<InterviewRow>(
        `SELECT ${INTERVIEW_SELECT_COLUMNS}
           ${INTERVIEW_SELECT_FROM}
          WHERE i.id = ? AND i.study_id = ?`,
        existing.interview_id,
        input.studyId,
      )
      .toArray()[0];
    if (!row) return { status: 'key-reused' };
    return { status: 'imported', interview: toListItem(row), replayed: true };
  }

  const { number } = ws.sql
    .exec<{ number: number }>(
      `UPDATE studies SET next_interview_number = next_interview_number + 1
        WHERE id = ? RETURNING next_interview_number - 1 AS number`,
      input.studyId,
    )
    .one();
  const interviewId = `interview-${crypto.randomUUID()}`;
  const importedBy = grantee(grant).id;
  const timestamp = conductedAt ?? input.now;

  ws.sql.exec(
    `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
     VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    interviewId,
    input.studyId,
    timestamp,
    timestamp,
    number,
  );
  ws.sql.exec(
    `INSERT INTO imported_interviews (
       interview_id, study_id, idempotency_key, request_sha256,
       language, imported_at, imported_by, conducted_at, source_label
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    interviewId,
    input.studyId,
    idempotencyKey,
    requestSha256,
    input.language,
    input.now,
    importedBy,
    conductedAt,
    sourceLabel,
  );
  ws.sql.exec(
    `INSERT INTO idempotency_receipts (
       operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT (operation_family, key_digest) DO UPDATE SET
       fingerprint = excluded.fingerprint, target_id = excluded.target_id, disposition = excluded.disposition,
       result_json = NULL, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    IMPORT_FAMILY,
    receiptKey,
    requestSha256,
    input.studyId,
    `imported:${interviewId}`,
    input.now,
    input.now + DELETION_FENCE_TTL_MS,
  );
  for (let idx = 0; idx < normalizedTurns.length; idx += 1) {
    const turn = normalizedTurns[idx];
    ws.sql.exec(
      `INSERT INTO imported_turns (interview_id, seq, role, speaker, text, offset_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
      interviewId,
      idx + 1,
      turn.role,
      turn.speaker,
      turn.text,
      turn.offsetMs,
    );
  }
  bumpMutationSeq(ws.sql, input.now);
  return {
    status: 'imported',
    interview: {
      id: interviewId,
      studyId: input.studyId,
      number,
      ended: null,
      imported: {
        at: input.now,
        by: importedBy,
        conductedAt,
        sourceLabel,
      },
      completedAt: timestamp,
      revision: null,
      link: null,
      readingStatus: 'none',
    },
    replayed: false,
  };
};

/**
 * Removes one interview and every row that names it: its words, what people
 * and models marked on it, its readings and their runs (a call still running
 * finds no run to record into), and what comparisons read of it. Its id is
 * fenced, and its number is not given again.
 */
export const deleteInterview: ResearcherStep<'deleteInterview'> = (ws, _grant, input) =>
  isSafeTime(input.now) ? removeInterview(ws, input.interviewId, input.now) : invalid;
