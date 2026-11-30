// A person's passages on a kept interview, read or not, and the researcher's
// decisions on a passage or on a pattern of a comparison. A passage's words
// are written once, as the stored turn's own characters at the offsets the
// person chose; a decision sets its code or excludes it and never touches the
// passage row.

import type { Protocol } from '../../src/lib/protocol/types';
import {
  MAX_MEMO_CHARS,
  targetKey,
  type Change,
  type CrossCaseReading,
  type DecisionTarget,
  type MemoTarget,
  type Passage,
  type ResearcherDecision,
} from '../../src/lib/reading/types';
import { grantee, type ResearcherStep } from './access';
import { bumpMutationSeq } from './context';
import { peopleByIds } from './names';
import { isPlainObject } from './studies';
import { positionsOf } from '../../src/lib/reading/positions';
import { splitsCharacter, transcriptOf } from './transcript';

const TARGET_IDS = {
  study: [],
  interview: ['interviewId'],
  passage: ['passageId'],
  code: ['codeId'],
  pattern: ['crossCaseId', 'patternId'],
} as const satisfies Record<MemoTarget['kind'], readonly string[]>;

/** Whether a value is a target in shape: a kind, with each id that kind names, as a string. */
export function isTarget(value: unknown): value is MemoTarget {
  if (!isPlainObject(value) || typeof value.kind !== 'string' || !Object.hasOwn(TARGET_IDS, value.kind)) return false;
  return TARGET_IDS[value.kind as MemoTarget['kind']].every((id) => typeof value[id] === 'string');
}

/** Whether a value is a code as an input names one: none, or a codebook id. */
function isCode(value: unknown): value is { codeId: string } | null {
  return value === null || (isPlainObject(value) && typeof value.codeId === 'string');
}

/** The study an interview, a passage or a comparison's pattern is in; null when it is not there. */
export function studyOf(sql: SqlStorage, target: Extract<MemoTarget, { kind: 'interview' | 'passage' | 'pattern' }>): string | null {
  switch (target.kind) {
    case 'interview':
      return sql.exec<{ study_id: string }>('SELECT study_id FROM interviews WHERE id = ?', target.interviewId).toArray()[0]?.study_id ?? null;
    case 'passage':
      return sql
        .exec<{ study_id: string }>('SELECT i.study_id FROM passages p JOIN interviews i ON i.id = p.interview_id WHERE p.id = ?', target.passageId)
        .toArray()[0]?.study_id ?? null;
    case 'pattern': {
      const row = sql
        .exec<{ study_id: string; reading_json: string }>('SELECT study_id, reading_json FROM cross_case_readings WHERE id = ?', target.crossCaseId)
        .toArray()[0];
      if (!row) return null;
      const { patterns } = JSON.parse(row.reading_json) as Pick<CrossCaseReading, 'patterns'>;
      return patterns.some((pattern) => pattern.id === target.patternId) ? row.study_id : null;
    }
  }
}

/** Whether the study's current codebook holds the code. */
export function inCodebook(sql: SqlStorage, studyId: string, codeId: string): boolean {
  const current = sql
    .exec<{ protocol_json: string }>(
      `SELECT r.protocol_json FROM studies s
         JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
        WHERE s.id = ?`,
      studyId,
    )
    .toArray()[0];
  if (!current) return false;
  return (JSON.parse(current.protocol_json) as Pick<Protocol, 'reading'>).reading.codebook.some((code) => code.id === codeId);
}

export type DecisionRow = { target_json: string; change_json: string | null; version: number; author_id: string; at: number };

/** The one row-to-decision mapping. */
export function decisionOf(row: DecisionRow): ResearcherDecision {
  return {
    version: row.version,
    by: row.author_id,
    at: row.at,
    target: JSON.parse(row.target_json),
    change: row.change_json === null ? null : JSON.parse(row.change_json),
  };
}

function currentDecision(sql: SqlStorage, target: DecisionTarget): DecisionRow | undefined {
  return sql
    .exec<DecisionRow>('SELECT target_json, change_json, version, author_id, at FROM researcher_decisions WHERE target_key = ?', targetKey(target))
    .toArray()[0];
}

/** Whether the decision that stands on a passage excludes it. */
function isExcluded(sql: SqlStorage, passageId: string): boolean {
  const decision = currentDecision(sql, { kind: 'passage', passageId });
  return decision !== undefined && decisionOf(decision).change?.kind === 'exclude';
}

export const addPassage: ResearcherStep<'addPassage'> = (ws, grant, input) => {
  const span: unknown = input.span;
  if (!isPlainObject(span) || ![span.turn, span.start, span.end].every((offset) => typeof offset === 'number') || !isCode(input.code)) {
    return { status: 'invalid' };
  }
  const transcript = transcriptOf(ws, input.interviewId);
  const studyId = studyOf(ws.sql, { kind: 'interview', interviewId: input.interviewId });
  if (!transcript || studyId === null) return { status: 'not-found' };
  const { turn, start, end } = input.span;
  if (![turn, start, end].every(Number.isInteger)) return { status: 'bad-span' };
  const said = positionsOf(transcript)[turn - 1];
  if (
    said?.role !== 'participant' || start < 0 || end <= start || end > said.text.length
    || splitsCharacter(said.text, start) || splitsCharacter(said.text, end)
  ) {
    return { status: 'bad-span' };
  }
  const code = input.code && { codeId: input.code.codeId };
  if (code && !inCodebook(ws.sql, studyId, code.codeId)) return { status: 'not-found' };
  const by = grantee(grant).id;
  // The same mark sent again is the mark that stands, so a retry after a lost reply adds nothing. One its
  // author has since removed does not stand: marking there again is a new passage.
  const standing = ws.sql
    .exec<{ id: string }>(
      `SELECT id FROM passages
        WHERE interview_id = ? AND added_by = ? AND span_turn = ? AND span_start = ? AND span_end = ? AND code_id IS ?`,
      input.interviewId, by, turn, start, end, code?.codeId ?? null,
    )
    .toArray()
    .find((row) => !isExcluded(ws.sql, row.id));
  const passage: Passage = {
    id: standing?.id ?? crypto.randomUUID(),
    interviewId: input.interviewId,
    text: said.text.slice(start, end),
    source: 'person',
    by,
    span: { turn, start, end },
    code,
  };
  if (standing) return { status: 'added', passage };
  ws.sql.exec(
    `INSERT INTO passages (id, interview_id, added_by, span_turn, span_start, span_end, text, code_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    passage.id, passage.interviewId, passage.by, turn, start, end, passage.text, code?.codeId ?? null,
  );
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'added', passage };
};

/** The change as stored, or undefined when it is not one this kind of target takes; a reworded pattern is bounded like a memo. */
function changeFor(kind: DecisionTarget['kind'], change: unknown): Change | null | undefined {
  if (change === null) return null;
  if (!isPlainObject(change)) return undefined;
  if (change.kind === 'exclude') return { kind: 'exclude' };
  if (kind === 'passage') {
    return change.kind === 'set-code' && isCode(change.code) ? { kind: 'set-code', code: change.code && { codeId: change.code.codeId } } : undefined;
  }
  if (change.kind === 'accept') return { kind: 'accept' };
  return change.kind === 'edit' && typeof change.text === 'string' && change.text.length <= MAX_MEMO_CHARS
    ? { kind: 'edit', text: change.text }
    : undefined;
}

/**
 * One compare-and-set for a passage and for a pattern. A target nobody has
 * decided on is at version 0; a withdrawn decision keeps its row, so its
 * version goes on counting.
 */
export const setDecision: ResearcherStep<'setDecision'> = (ws, grant, input) => {
  const asked: unknown = input.target;
  if (!isTarget(asked) || (asked.kind !== 'passage' && asked.kind !== 'pattern') || typeof input.expectedVersion !== 'number') {
    return { status: 'invalid' };
  }
  const target: DecisionTarget = asked.kind === 'passage'
    ? { kind: 'passage', passageId: asked.passageId }
    : { kind: 'pattern', crossCaseId: asked.crossCaseId, patternId: asked.patternId };
  const change = changeFor(target.kind, input.change);
  if (change === undefined) return { status: 'invalid' };
  const studyId = studyOf(ws.sql, target);
  if (studyId === null) return { status: 'not-found' };
  if (change?.kind === 'set-code' && change.code && !inCodebook(ws.sql, studyId, change.code.codeId)) return { status: 'not-found' };

  const by = grantee(grant).id;
  const changeJson = change === null ? null : JSON.stringify(change);
  const current = currentDecision(ws.sql, target);
  // The decision that stands, sent again by the person who made it, is saved already: a retry writes nothing.
  if (current && current.author_id === by && current.change_json === changeJson) return { status: 'saved', version: current.version };
  if ((current?.version ?? 0) !== input.expectedVersion) {
    return current
      ? { status: 'conflict', current: decisionOf(current), people: peopleByIds(ws, [current.author_id]) }
      : { status: 'not-found' };
  }
  const version = input.expectedVersion + 1;
  ws.sql.exec(
    `INSERT INTO researcher_decisions (target_key, target_json, change_json, version, author_id, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (target_key) DO UPDATE SET
         change_json = excluded.change_json, version = excluded.version, author_id = excluded.author_id, at = excluded.at`,
    targetKey(target), JSON.stringify(target), changeJson, version, by, input.now,
  );
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'saved', version };
};

/** The ids of an interview's passages, the model's and people's. */
export function passageIdsOf(sql: SqlStorage, interviewId: string): string[] {
  return sql.exec<{ id: string }>('SELECT id FROM passages WHERE interview_id = ?', interviewId).toArray().map((row) => row.id);
}

/**
 * Deletes every passage of an interview with the decisions on them, and
 * returns their ids. `deleteInterviewMarks` in memos.ts is its only caller:
 * the memos on those passages go in the same step.
 */
export function deletePassages(sql: SqlStorage, interviewId: string): string[] {
  const ids = passageIdsOf(sql, interviewId);
  for (const passageId of ids) sql.exec('DELETE FROM researcher_decisions WHERE target_key = ?', targetKey({ kind: 'passage', passageId }));
  sql.exec('DELETE FROM passages WHERE interview_id = ?', interviewId);
  return ids;
}
