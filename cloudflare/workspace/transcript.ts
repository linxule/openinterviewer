// A kept interview's words as stored: a 6.0 interview's turn rows under its
// session, or the record a 5.x interview was saved with. The interview page,
// a reading run, the export and a person's passage all read this projection,
// so they number the same positions.

import type { Turn } from '../../src/lib/conversation/types';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import type { TranscriptTurn } from '../../src/lib/reading/locate';
import type { Transcript } from '../../src/lib/storage/methods';
import { readAnalysisRow } from './analysis';
import { projectInterview } from './projection';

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

/** Null when no interview with this id is kept. */
export function transcriptOf(ws: { sql: SqlStorage }, interviewId: string): Transcript | null {
  const interview = ws.sql
    .exec<{ record_json: string | null; session_digest: string | null }>(
      'SELECT record_json, session_digest FROM interviews WHERE id = ?',
      interviewId,
    )
    .toArray()[0];
  if (!interview) return null;
  if (interview.record_json !== null) {
    return { kind: 'v5', record: projectInterview(interview.record_json, interviewId, readAnalysisRow(ws.sql, interviewId)) };
  }
  const session = ws.sql
    .exec<{ revision: number; language: InterviewLanguage }>('SELECT revision, language FROM sessions WHERE id_digest = ?', interview.session_digest)
    .one();
  const turns = ws.sql
    .exec<TurnRow>('SELECT seq, at, role, text, message_id, reply_json FROM turns WHERE session_digest = ? ORDER BY seq', interview.session_digest)
    .toArray()
    .map(turnOf);
  return { kind: 'turns', revision: session.revision, language: session.language, turns };
}

const V5_ROLES = { user: 'participant', ai: 'interviewer', system: 'system' } as const;

/**
 * Every position of a transcript, in order: a span's or a model quote's
 * `turn` n is entry n - 1. A 5.x system message keeps its position.
 */
export function positionsOf(transcript: Transcript): TranscriptTurn[] {
  return transcript.kind === 'turns'
    ? transcript.turns.map(({ role, text }) => ({ role, text }))
    : transcript.record.transcript.map((message) => ({ role: V5_ROLES[message.role], text: message.content }));
}
