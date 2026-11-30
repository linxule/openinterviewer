// A kept interview's words as stored: a 6.0 interview's turn rows under its
// session, or the record a 5.x interview was saved with. The interview page,
// a reading run, the export, a person's passage and the search all read this
// projection, so they number the same positions. It never refuses a stored
// 5.x record: what can be read of it is read, and one that is not a record
// at all is `unreadable`, which is not the same as no interview.

import type { Turn } from '../../src/lib/conversation/types';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import type { TranscriptTurn } from '../../src/lib/reading/locate';
import type { SearchInterviewsInput, SearchInterviewsReply, Transcript } from '../../src/lib/storage/methods';
import type { Granted } from './access';
import type { InterviewMessage, StoredInterview } from '../../src/types';
import { readAnalysisRow } from './analysis';
import { CorruptRecordError, projectInterview } from './projection';
import { isPlainObject, logCorruptRecord } from './studies';

/** A kept 5.x interview whose stored record is not a record: its words cannot be shown. */
export type Unreadable = { kind: 'unreadable' };

/** What says where an interview's words are: a 5.x row has its record, a 6.0 row its session. */
type InterviewRow = { id: string; record_json: string | null; session_digest: string | null };

type TurnRow = { seq: number; at: number; text: string } & (
  | { role: 'participant'; message_id: string; reply_json: null }
  | { role: 'interviewer'; message_id: null; reply_json: string }
);

type InterviewerTurn = Extract<Turn, { role: 'interviewer' }>;

function turnOf(row: TurnRow): Turn {
  const said = { seq: row.seq, at: row.at, text: row.text };
  if (row.role === 'participant') return { ...said, role: 'participant', messageId: row.message_id };
  const reply = JSON.parse(row.reply_json) as Pick<InterviewerTurn, 'covered' | 'revisit' | 'profile' | 'concludes' | 'execution'>;
  return {
    ...said,
    role: 'interviewer',
    covered: reply.covered,
    revisit: reply.revisit,
    profile: reply.profile,
    concludes: reply.concludes,
    execution: reply.execution,
  };
}

/** The record with its analysis; failing that, the record as it was saved; failing that, nothing readable. */
function storedRecord(sql: SqlStorage, id: string, recordJson: string): StoredInterview | null {
  try {
    return projectInterview(recordJson, id, readAnalysisRow(sql, id));
  } catch (error) {
    if (!(error instanceof CorruptRecordError)) throw error;
  }
  logCorruptRecord('transcriptOf');
  try {
    const record: unknown = JSON.parse(recordJson);
    return isPlainObject(record) ? record as unknown as StoredInterview : null;
  } catch {
    return null;
  }
}

function stored(sql: SqlStorage, interview: InterviewRow): Transcript | Unreadable {
  if (interview.record_json !== null) {
    const record = storedRecord(sql, interview.id, interview.record_json);
    return record ? { kind: 'v5', record } : { kind: 'unreadable' };
  }
  const session = sql
    .exec<{ revision: number; language: InterviewLanguage }>('SELECT revision, language FROM sessions WHERE id_digest = ?', interview.session_digest)
    .one();
  const turns = sql
    .exec<TurnRow>('SELECT seq, at, role, text, message_id, reply_json FROM turns WHERE session_digest = ? ORDER BY seq', interview.session_digest)
    .toArray()
    .map(turnOf);
  return { kind: 'turns', revision: session.revision, language: session.language, turns };
}

/** Null when no interview with this id is kept. */
export function transcriptOf(ws: { sql: SqlStorage }, interviewId: string): Transcript | Unreadable | null {
  const interview = ws.sql
    .exec<InterviewRow>('SELECT id, record_json, session_digest FROM interviews WHERE id = ?', interviewId)
    .toArray()[0];
  return interview ? stored(ws.sql, interview) : null;
}

const V5_ROLES = { user: 'participant', ai: 'interviewer', system: 'system' } as const;

/** A 5.x message as a position; an entry that is not a message keeps its place and holds no words. */
function v5Position(message: Partial<InterviewMessage> | null): TranscriptTurn {
  const role = message?.role;
  return role && Object.hasOwn(V5_ROLES, role) && typeof message.content === 'string'
    ? { role: V5_ROLES[role], text: message.content }
    : { role: 'system', text: '' };
}

/**
 * Every position of a transcript, in order: a span's or a model quote's
 * `turn` n is entry n - 1. A 5.x system message keeps its position, and an
 * unreadable record has none.
 */
export function positionsOf(transcript: Transcript | Unreadable): TranscriptTurn[] {
  if (transcript.kind === 'turns') return transcript.turns.map(({ role, text }) => ({ role, text }));
  const messages: unknown = transcript.kind === 'v5' ? transcript.record.transcript : [];
  return Array.isArray(messages) ? messages.map(v5Position) : [];
}

/** Whether `at` falls between the two code units of one character: half of one can be neither stored nor sent. */
export function splitsCharacter(text: string, at: number): boolean {
  return (text.codePointAt(at - 1) ?? 0) > 0xffff;
}

/** How many interviews one search call reads; the reply's `next` asks for the ones after. */
export const SEARCH_INTERVIEWS_PER_CALL = 50;
/** A call also ends with the interview that takes it to this many matches, so a common word stays a bounded reply. */
export const SEARCH_MATCHES_PER_CALL = 1_000;
/** Code units of the turn shown on each side of a match. */
const EXCERPT_CONTEXT = 60;

function excerptAround(text: string, start: number, end: number): string {
  let from = Math.max(0, start - EXCERPT_CONTEXT);
  let to = Math.min(text.length, end + EXCERPT_CONTEXT);
  if (splitsCharacter(text, from)) from -= 1;
  if (splitsCharacter(text, to)) to += 1;
  return text.slice(from, to);
}

type Matches = Extract<SearchInterviewsReply, { status: 'matches' }>;

/**
 * Every place the words occur, as one phrase, in what participants and
 * interviewers said in a study's kept interviews, in interview and turn
 * order. Letter case is ignored and a run of whitespace matches any run of
 * whitespace; `start` and `end` are offsets into the stored turn. An
 * interview's matches are never split across two calls.
 */
export function searchInterviews(ws: { sql: SqlStorage }, _grant: Granted, input: SearchInterviewsInput): Matches {
  const words = input.words.split(/\s+/).filter(Boolean);
  const matches: Matches['matches'] = [];
  if (words.length === 0) return { status: 'matches', matches };
  const phrase = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
  const interviews = ws.sql
    .exec<InterviewRow & { number: number }>(
      `SELECT id, record_json, session_digest, number FROM interviews
        WHERE study_id = ? AND number > ? ORDER BY number LIMIT ?`,
      input.studyId, input.afterNumber ?? 0, SEARCH_INTERVIEWS_PER_CALL + 1,
    )
    .toArray();
  for (const [index, interview] of interviews.entries()) {
    if (index === SEARCH_INTERVIEWS_PER_CALL || matches.length >= SEARCH_MATCHES_PER_CALL) {
      return { status: 'matches', matches, next: interviews[index - 1].number };
    }
    positionsOf(stored(ws.sql, interview)).forEach((said, position) => {
      if (said.role === 'system') return;
      for (const found of said.text.matchAll(phrase)) {
        const end = found.index + found[0].length;
        matches.push({ number: interview.number, turn: position + 1, start: found.index, end, excerpt: excerptAround(said.text, found.index, end) });
      }
    });
  }
  return { status: 'matches', matches };
}
