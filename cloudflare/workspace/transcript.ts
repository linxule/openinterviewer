// A kept interview's words as stored: a 6.0 interview's turn rows under its
// session, or the record a 5.x interview was saved with. The interview page,
// a reading run, the export, a person's passage and the search all read this
// projection, so they number the same positions. It never refuses a stored
// 5.x record: what can be read of it is read, and one that is not a record
// at all is `unreadable`, which is not the same as no interview.

import type { ImportedTurn, Turn } from '../../src/lib/conversation/types';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import { MAX_SEARCH_CHARS, phrasePattern } from '../../src/lib/reading/locate';
import { positionsOf } from '../../src/lib/reading/positions';
import type { SearchInterviewsInput, SearchInterviewsReply, SearchMatch, Transcript } from '../../src/lib/storage/methods';
import type { Granted } from './access';
import type { StoredInterview } from '../../src/types';
import { readAnalysisRow } from './analysis';
import { CorruptRecordError, projectInterview } from './projection';
import { isPlainObject, logCorruptRecord } from './studies';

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

function stored(sql: SqlStorage, interview: InterviewRow): Transcript {
  if (interview.record_json !== null) {
    const record = storedRecord(sql, interview.id, interview.record_json);
    return record ? { kind: 'v5', record } : { kind: 'unreadable' };
  }
  if (interview.session_digest !== null) {
    const session = sql
      .exec<{ revision: number; language: InterviewLanguage }>('SELECT revision, language FROM sessions WHERE id_digest = ?', interview.session_digest)
      .one();
    const turns = sql
      .exec<TurnRow>('SELECT seq, at, role, text, message_id, reply_json FROM turns WHERE session_digest = ? ORDER BY seq', interview.session_digest)
      .toArray()
      .map(turnOf);
    return { kind: 'turns', revision: session.revision, language: session.language, turns };
  }
  const imported = sql
    .exec<{
      language: InterviewLanguage;
      imported_at: number;
      imported_by: string;
      conducted_at: number | null;
      source_label: string | null;
    }>(
      `SELECT language, imported_at, imported_by, conducted_at, source_label
         FROM imported_interviews WHERE interview_id = ?`,
      interview.id,
    )
    .toArray()[0];
  if (!imported) return { kind: 'unreadable' };
  const turns = sql
    .exec<{ seq: number; role: 'interviewer' | 'participant'; speaker: string | null; text: string; offset_ms: number | null }>(
      `SELECT seq, role, speaker, text, offset_ms FROM imported_turns WHERE interview_id = ? ORDER BY seq ASC`,
      interview.id,
    )
    .toArray()
    .map((row): ImportedTurn => ({
      seq: row.seq,
      role: row.role,
      text: row.text,
      speaker: row.speaker,
      offsetMs: row.offset_ms ?? null,
    }));
  return {
    kind: 'imported',
    language: imported.language,
    turns,
    importedAt: imported.imported_at,
    importedBy: imported.imported_by,
    conductedAt: imported.conducted_at,
    sourceLabel: imported.source_label,
  };
}

/** Null when no interview with this id is kept. */
export function transcriptOf(ws: { sql: SqlStorage }, interviewId: string): Transcript | null {
  const interview = ws.sql
    .exec<InterviewRow>('SELECT id, record_json, session_digest FROM interviews WHERE id = ?', interviewId)
    .toArray()[0];
  return interview ? stored(ws.sql, interview) : null;
}

/** Whether `at` falls between the two code units of one character: half of one can be neither stored nor sent. */
export function splitsCharacter(text: string, at: number): boolean {
  return (text.codePointAt(at - 1) ?? 0) > 0xffff;
}

/** How many interviews one search call reads; the reply's `next` asks for the ones after. */
export const SEARCH_INTERVIEWS_PER_CALL = 50;
/** A call also ends with the interview that takes it to this many matches, so a common word stays a bounded reply. */
export const SEARCH_MATCHES_PER_CALL = 1_000;
/** Code units of the turn kept on each side of a match. */
const EXCERPT_CONTEXT = 60;
/** A cut moves in to a word's edge when one is this near; writing without spaces is cut where it stands. */
const EXCERPT_WORD = 20;

/**
 * The found words as stored, with the turn's words on each side. A cut falls
 * between two words when a word's edge is near, and never inside a character.
 */
function excerptAround(text: string, start: number, end: number): SearchMatch['excerpt'] {
  let from = Math.max(0, start - EXCERPT_CONTEXT);
  let to = Math.min(text.length, end + EXCERPT_CONTEXT);
  if (from > 0) {
    const word = text.slice(from - 1, Math.min(start, from + EXCERPT_WORD)).search(/\s\S/);
    from = word >= 0 ? from + word : from - Number(splitsCharacter(text, from));
  }
  if (to < text.length) {
    const near = Math.max(end, to - EXCERPT_WORD);
    const word = [...text.slice(near, to + 1).matchAll(/\S(?=\s)/g)].at(-1);
    to = word ? near + word.index + 1 : to + Number(splitsCharacter(text, to));
  }
  return { before: text.slice(from, start), found: text.slice(start, end), after: text.slice(end, to), cutBefore: from > 0, cutAfter: to < text.length };
}

type Matches = Extract<SearchInterviewsReply, { status: 'matches' }>;

/**
 * Every place the words occur, as one phrase, in what participants and
 * interviewers said in a study's kept interviews, in interview and turn
 * order. Letter case is ignored and a run of whitespace matches any run of
 * whitespace; `start` and `end` are offsets into the stored turn. An
 * interview's matches are never split across two calls.
 */
export function searchInterviews(ws: { sql: SqlStorage }, _grant: Granted, input: SearchInterviewsInput): Matches | { status: 'invalid' } {
  const { words, afterNumber = 0 } = input;
  if (typeof words !== 'string' || words.length > MAX_SEARCH_CHARS || typeof afterNumber !== 'number') return { status: 'invalid' };
  const matches: Matches['matches'] = [];
  const phrase = phrasePattern(words, 'giu');
  if (!phrase) return { status: 'matches', matches };
  // Read one interview at a time: a call that fills early never loads the records after it.
  const interviews = ws.sql.exec<InterviewRow & { number: number }>(
    `SELECT id, record_json, session_digest, number FROM interviews
      WHERE study_id = ? AND number > ? ORDER BY number`,
    input.studyId, afterNumber,
  );
  let searched = 0;
  let last = afterNumber;
  for (const interview of interviews) {
    if (searched === SEARCH_INTERVIEWS_PER_CALL || matches.length >= SEARCH_MATCHES_PER_CALL) {
      return { status: 'matches', matches, next: last };
    }
    searched += 1;
    last = interview.number;
    positionsOf(stored(ws.sql, interview)).forEach((said, position) => {
      if (said.role === 'system') return;
      for (const found of said.text.matchAll(phrase)) {
        const end = found.index + found[0].length;
        matches.push({ number: interview.number, turn: position + 1, role: said.role, start: found.index, end, excerpt: excerptAround(said.text, found.index, end) });
      }
    });
  }
  return { status: 'matches', matches };
}
