// Researcher export reads over snapshot digests. Each call reads and fully
// consumes its rows synchronously so no SQL cursor is held across an await.

import { createHash } from 'node:crypto';
import type { StoredAggregateSynthesis } from '../../src/types';
import { logRequestEvent } from '../../src/lib/requestLog';
import type * as Methods from '../../src/lib/storage/methods';
import type { Ending, Execution, ImportedTurn } from '../../src/lib/conversation/types';
import { isInterviewLanguage } from '../../src/lib/i18n/languages';
import type { ModelChoice, StudyRevision } from '../../src/lib/protocol/types';
import { projectRevision } from '../../src/lib/protocol/project';
import { isReasoningEffort } from '../../src/lib/providers/effort';
import type { StimulusMilestoneEvent } from '../../src/lib/stimulus/bridge';
import { targetKey, type CrossCaseReading, type Passage } from '../../src/lib/reading/types';
import type { RunSource } from '../../src/lib/reading/crossCase';
import type { WorkspaceContext } from './context';
import type { ExplorationAnswer } from '../../src/lib/exploration/types';
import { isDatasetManifest } from '../../src/lib/exploration/validation';
import { decodeAnswerRow, type ExplorationAnswerRow } from './exploration';
import { isPlainObject, readStudyWithCurrent, STUDY_ID } from './studies';
import { utf8Bytes } from '../../src/lib/byteSize';
import type { ResearcherStep } from './access';
import { peopleByIds } from './names';
import { decisionOf, type DecisionRow } from './passages';
import { memoOf, type MemoRow } from './memos';
import { transcriptOf } from './transcript';
import { groupedInterviewIds, runReadingModel, runStoredGroups } from './analysis';

/** A malformed value is absent. */
export function decodeAggregateJson(raw: string, studyId: string): StoredAggregateSynthesis | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (rec.studyId !== studyId) return null;
  if (!Number.isSafeInteger(rec.studyRevision) || (rec.studyRevision as number) < 0) return null;
  if (rec.scope !== undefined && (!isDatasetManifest(rec.scope) || rec.scope.studyId !== studyId)) return null;
  if (!Number.isSafeInteger(rec.savedAt) || !Number.isSafeInteger(rec.generatedAt)) return null;
  if (!Array.isArray(rec.interviewIds) || rec.interviewIds.length === 0) return null;
  if (rec.interviewIds.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 200)) return null;
  if (rec.interviewCount !== rec.interviewIds.length) return null;
  if (!Array.isArray(rec.commonThemes) || !Array.isArray(rec.divergentViews)) return null;
  if (!Array.isArray(rec.keyFindings) || !Array.isArray(rec.researchImplications)) return null;
  if (typeof rec.bottomLine !== 'string') return null;
  if (typeof rec.aiProvider !== 'string' || typeof rec.aiModel !== 'string') return null;
  return parsed as StoredAggregateSynthesis;
}

function logCorrupt(): void {
  logRequestEvent({ event: 'workspace.store', operation: 'export', reason: 'corrupt-record' });
}

function readAggregateRow(sql: SqlStorage, studyId: string): string | null {
  const rows = sql
    .exec<{ aggregate_json: string }>(`SELECT aggregate_json FROM aggregates WHERE study_id = ?`, studyId)
    .toArray();
  return rows.length === 1 ? rows[0].aggregate_json : null;
}

// ---------- 6.0 export reads, by actor ----------

/** Maximum interviews materialized in one 6.0 export page; callers continue via `nextCursor`. */
export const EXPORT_V6_MAX_PAGE_ROWS = 100;
/** Stored UTF-8 budget per 6.0 export page, keeping worst-case UTF-16 RPC frames well below 32 MiB. */
export const EXPORT_V6_MAX_PAGE_BYTES = 8 * 1024 * 1024;

const SNAPSHOT_DIGEST = /^[0-9a-f]{64}$/;

function isValidSnapshot(value: unknown): value is string {
  return typeof value === 'string' && SNAPSHOT_DIGEST.test(value);
}

function parseModelChoice(raw: string | null): ModelChoice | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed) && typeof parsed.provider === 'string' && typeof parsed.model === 'string') {
      return {
        provider: parsed.provider as ModelChoice['provider'],
        model: parsed.model,
        ...(isReasoningEffort(parsed.effort) ? { effort: parsed.effort } : {}),
      };
    }
  } catch {
    // Malformed model JSON omits optional provenance rather than dropping the reading.
  }
  return undefined;
}

function parseRunExecution(raw: string | null): Execution | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const candidate = isPlainObject(parsed.execution) ? parsed.execution : parsed;
    if (
      typeof candidate.release === 'string'
      && (candidate.model === null || typeof candidate.model === 'string')
      && (candidate.routedProvider === null || typeof candidate.routedProvider === 'string')
    ) {
      return {
        release: candidate.release,
        model: candidate.model,
        routedProvider: candidate.routedProvider,
      };
    }
  } catch {
    // Receipt carries no execution record.
  }
  return null;
}

function studyAuthorIds(sql: SqlStorage, studyId: string): string[] {
  const ids = new Set<string>();
  for (const row of sql.exec<{ created_by: string | null }>(
    `SELECT DISTINCT created_by FROM study_revisions WHERE study_id = ? AND created_by IS NOT NULL`,
    studyId,
  )) {
    if (row.created_by !== null) ids.add(row.created_by);
  }
  for (const row of sql.exec<{ added_by: string | null }>(
    `SELECT DISTINCT json_extract(c.value, '$.addedBy') AS added_by
       FROM study_revisions sr, json_each(sr.protocol_json, '$.reading.codebook') c
      WHERE sr.study_id = ? AND json_type(sr.protocol_json, '$.reading.codebook') = 'array'`,
    studyId,
  )) {
    if (typeof row.added_by === 'string') ids.add(row.added_by);
  }
  for (const row of sql.exec<{ id: string }>(
    `SELECT DISTINCT p.added_by AS id
       FROM passages p JOIN interviews i ON i.id = p.interview_id
      WHERE i.study_id = ? AND p.added_by IS NOT NULL`,
    studyId,
  )) {
    ids.add(row.id);
  }
  for (const row of sql.exec<{ id: string }>(
    `SELECT DISTINCT d.author_id AS id
       FROM researcher_decisions d
      WHERE json_extract(d.target_json, '$.passageId') IN (
              SELECT p.id FROM passages p JOIN interviews i ON i.id = p.interview_id WHERE i.study_id = ?
            )
         OR json_extract(d.target_json, '$.crossCaseId') IN (
              SELECT c.id FROM cross_case_readings c WHERE c.study_id = ?
            )`,
    studyId,
    studyId,
  )) {
    ids.add(row.id);
  }
  for (const row of sql.exec<{ id: string }>(`SELECT DISTINCT author_id AS id FROM memos WHERE study_id = ?`, studyId)) {
    ids.add(row.id);
  }
  for (const row of sql.exec<{ id: string }>(
    `SELECT DISTINCT imported_by AS id FROM imported_interviews WHERE study_id = ?`,
    studyId,
  )) {
    ids.add(row.id);
  }
  for (const row of sql.exec<{ id: string }>(
    `SELECT DISTINCT created_by AS id FROM study_stimuli WHERE study_id = ?`,
    studyId,
  )) {
    ids.add(row.id);
  }
  return [...ids];
}

type RevisionSqlRow = {
  study_id: string;
  revision: number;
  created_at: number;
  created_by: string | null;
  protocol_json: string;
};

function revisionOfRow(row: RevisionSqlRow): StudyRevision {
  return projectRevision({
    studyId: row.study_id,
    revision: row.revision,
    createdAt: row.created_at,
    createdBy: row.created_by === null ? 'upgrade' : { by: row.created_by },
    protocol: JSON.parse(row.protocol_json),
  });
}

/**
 * Study-scoped SHA-256 digest over every exported table of `studyId`. Computed
 * by streaming SQLite cursors into the hash with O(1) memory, so studies of any
 * size need no stored KV snapshot and unrelated activity in other studies does
 * not invalidate an in-flight download.
 */
function computeStudyExportSnapshot(ws: WorkspaceContext, studyId: string): string {
  const { sql } = ws;
  const hash = createHash('sha256');
  const feed = (tag: string, rows: Iterable<unknown>) => {
    hash.update(`\u0000${tag}\u0000`, 'utf8');
    for (const row of rows) {
      hash.update(JSON.stringify(row), 'utf8');
      hash.update('\n', 'utf8');
    }
  };

  feed(
    'study',
    sql.exec(
      `SELECT id, project_id, revision, collecting, next_interview_number, created_at, updated_at
         FROM studies WHERE id = ?`,
      studyId,
    ),
  );
  feed(
    'revisions',
    sql.exec(
      `SELECT revision, created_at, created_by, protocol_json
         FROM study_revisions WHERE study_id = ? ORDER BY revision ASC`,
      studyId,
    ),
  );
  feed(
    'interviews',
    sql.exec(
      `SELECT i.id, i.number, i.created_at, i.completed_at, i.ending, i.session_digest, i.fingerprint,
              COALESCE(octet_length(i.record_json), -1) AS r_bytes,
              COALESCE(substr(i.record_json, 1, 128), '') AS r_head,
              COALESCE(substr(i.record_json, -128), '') AS r_tail,
              s.accepted_at, s.revision AS s_rev, s.language AS s_lang,
              (SELECT COUNT(*) FROM turns t WHERE t.session_digest = i.session_digest) AS t_count,
              a.status AS a_status, a.current_generation AS a_gen, a.updated_at AS a_upd,
              COALESCE(octet_length(a.synthesis_json), -1) AS s_bytes,
              COALESCE(octet_length(a.provenance_json), -1) AS p_bytes
         FROM interviews i
         LEFT JOIN sessions s ON s.id_digest = i.session_digest
         LEFT JOIN analysis a ON a.interview_id = i.id
        WHERE i.study_id = ? AND i.number IS NOT NULL
        ORDER BY i.number ASC`,
      studyId,
    ),
  );
  feed(
    'readings',
    sql.exec(
      `SELECT r.id, r.interview_id, r.run_id, r.summary,
              ar.generation, ar.spec_revision, ar.model_json, ar.state, ar.updated_at, ar.terminal_at, ar.terminal_receipt_json
         FROM readings r
         JOIN interviews i ON i.id = r.interview_id
         LEFT JOIN analysis_runs ar ON ar.id = r.run_id
        WHERE i.study_id = ?
        ORDER BY r.id ASC`,
      studyId,
    ),
  );
  feed(
    'cross_case',
    sql.exec(
      `SELECT c.id, c.run_id, c.reading_json, ar.spec_revision, ar.model_json, ar.state, ar.updated_at, ar.terminal_at, ar.terminal_receipt_json
         FROM cross_case_readings c
         LEFT JOIN analysis_runs ar ON ar.id = c.run_id
        WHERE c.study_id = ?
        ORDER BY c.id ASC`,
      studyId,
    ),
  );
  feed(
    'run_sources',
    sql.exec(
      `SELECT rs.run_id, rs.ord, rs.interview_id, rs.passage_id, rs.code_id, rs.code_proposed,
              COALESCE(octet_length(rs.text), -1) AS t_bytes
         FROM run_sources rs
         JOIN cross_case_readings c ON c.run_id = rs.run_id
        WHERE c.study_id = ?
        ORDER BY rs.run_id ASC, rs.ord ASC`,
      studyId,
    ),
  );
  feed(
    'passages',
    sql.exec(
      `SELECT p.id, p.interview_id, p.reading_id, p.added_by, p.span_turn, p.span_start, p.span_end,
              p.code_id, p.code_proposed, p.text, p.model_reason
         FROM passages p
         JOIN interviews i ON i.id = p.interview_id
        WHERE i.study_id = ?
        ORDER BY p.id ASC`,
      studyId,
    ),
  );
  feed(
    'decisions',
    sql.exec(
      `SELECT d.target_key, d.version, d.author_id, d.at, d.change_json
         FROM researcher_decisions d
        WHERE json_extract(d.target_json, '$.passageId') IN (
                SELECT p.id FROM passages p JOIN interviews i ON i.id = p.interview_id WHERE i.study_id = ?
              )
           OR json_extract(d.target_json, '$.crossCaseId') IN (
                SELECT c.id FROM cross_case_readings c WHERE c.study_id = ?
              )
        ORDER BY d.target_key ASC`,
      studyId,
      studyId,
    ),
  );
  feed(
    'memos',
    sql.exec(
      `SELECT id, target_key, author_id, at, edited_at, text
         FROM memos WHERE study_id = ? ORDER BY id ASC`,
      studyId,
    ),
  );
  feed('aggregates', sql.exec(`SELECT saved_at, aggregate_json FROM aggregates WHERE study_id = ?`, studyId));
  feed(
    'explorations',
    sql.exec(
      `SELECT id, updated_at, status, request_fingerprint, COALESCE(octet_length(record_json), -1) AS bytes
         FROM exploration_answers WHERE study_id = ? ORDER BY id ASC`,
      studyId,
    ),
  );
  feed(
    'imported_interviews',
    sql.exec(
      `SELECT interview_id, idempotency_key, request_sha256, language, imported_at, imported_by, conducted_at, source_label
         FROM imported_interviews WHERE study_id = ? ORDER BY interview_id ASC`,
      studyId,
    ),
  );
  feed(
    'imported_turns',
    sql.exec(
      `SELECT t.interview_id, t.seq, t.role, t.speaker, t.offset_ms, COALESCE(octet_length(t.text), -1) AS t_bytes,
              substr(t.text, 1, 128) AS t_head, substr(t.text, -128) AS t_tail
         FROM imported_turns t
         JOIN imported_interviews imp ON imp.interview_id = t.interview_id
        WHERE imp.study_id = ?
        ORDER BY t.interview_id ASC, t.seq ASC`,
      studyId,
    ),
  );
  feed(
    'study_stimuli',
    sql.exec(
      `SELECT id, sha256, byte_length, created_at, created_by
         FROM study_stimuli WHERE study_id = ? ORDER BY id ASC`,
      studyId,
    ),
  );
  feed(
    'session_stimulus_events',
    sql.exec(
      `SELECT e.session_digest, e.for_seq, e.ord, e.at_ms, e.kind, e.label, e.detail
         FROM session_stimulus_events e
         JOIN interviews i ON i.session_digest = e.session_digest
        WHERE i.study_id = ? AND i.number IS NOT NULL
        ORDER BY i.number ASC, e.for_seq ASC, e.ord ASC`,
      studyId,
    ),
  );
  const people = peopleByIds(ws, studyAuthorIds(sql, studyId));
  feed('people', people.map((person) => [person.id, person.email, person.name, person.installationOwner]));
  return hash.digest('hex');
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function deletedInterviewsOf(modelJson: string | null, remainingSourcesCount: number): number {
  if (!modelJson) return 0;
  try {
    const parsed = JSON.parse(modelJson) as { deletedInterviews?: unknown; sourceInterviews?: unknown };
    const deleted = isNonNegativeSafeInt(parsed?.deletedInterviews) ? parsed.deletedInterviews : 0;
    if (isNonNegativeSafeInt(parsed?.sourceInterviews)) {
      return Math.max(deleted, parsed.sourceInterviews - remainingSourcesCount);
    }
    return deleted;
  } catch {
    return 0;
  }
}

type CrossCaseSqlRow = {
  id: string;
  run_id: string;
  reading_json: string;
  has_run: number;
  spec_revision: number | null;
  model_json: string | null;
  terminal_at: number | null;
  terminal_receipt_json: string | null;
};

function exportCrossCaseOfRow(sql: SqlStorage, row: CrossCaseSqlRow, fallbackRevision: number): Methods.ExportCrossCaseView {
  const raw = JSON.parse(row.reading_json) as CrossCaseReading;
  const sourceRows = sql
    .exec<{
      ord: number;
      interview_id: string;
      passage_id: string | null;
      text: string | null;
      code_id: string | null;
      code_proposed: string | null;
      span_turn: number | null;
      live_text: string | null;
    }>(
      `SELECT s.ord, s.interview_id, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn, p.text AS live_text
         FROM run_sources s
         LEFT JOIN passages p ON p.id = s.passage_id AND p.interview_id = s.interview_id
        WHERE s.run_id = ?
        ORDER BY s.ord ASC`,
      row.run_id,
    )
    .toArray();

  const byInterview = new Map<string, string[]>();
  const passages: Methods.CrossCaseSourcePassage[] = [];
  for (const source of sourceRows) {
    let ids = byInterview.get(source.interview_id);
    if (!ids) {
      ids = [];
      byInterview.set(source.interview_id, ids);
    }
    const passageText = source.text ?? source.live_text;
    if (source.passage_id !== null && passageText !== null) {
      ids.push(source.passage_id);
      const code: Passage['code'] = source.code_id !== null
        ? { codeId: source.code_id }
        : source.code_proposed !== null
          ? { proposed: source.code_proposed }
          : null;
      passages.push({
        id: source.passage_id,
        interviewId: source.interview_id,
        text: passageText,
        code,
        located: source.span_turn !== null,
      });
    }
  }

  const sources: RunSource[] = [...byInterview.entries()].map(([interviewId, passageIds]) => ({ interviewId, passageIds }));
  const livePassageIds = new Set(passages.map((entry) => entry.id));
  const filterIds = (ids: readonly string[]) => (row.has_run === 1 ? ids.filter((id) => livePassageIds.has(id)) : [...ids]);

  const reading: CrossCaseReading = {
    ...raw,
    patterns: raw.patterns.map((pattern) => ({
      ...pattern,
      supporting: filterIds(pattern.supporting),
      challenging: filterIds(pattern.challenging),
    })),
    divergences: raw.divergences.map((divergence) => ({
      ...divergence,
      positions: divergence.positions.map((position) => ({
        ...position,
        passages: filterIds(position.passages),
      })),
    })),
  };

  const model = parseModelChoice(row.model_json);
  const readingModel = runReadingModel(row.model_json);
  const storedGroups = runStoredGroups(row.model_json);
  const groupedIds = storedGroups ? groupedInterviewIds(storedGroups, sourceRows) : undefined;
  return {
    reading,
    sources,
    passages,
    specRevision: row.spec_revision ?? fallbackRevision,
    ...(model ? { model } : {}),
    ...(readingModel ? { readingModel } : {}),
    ...(storedGroups && groupedIds
      ? {
          groups: storedGroups.map((group, index) => ({
            id: group.id,
            label: group.label,
            interviewIds: groupedIds[index],
            originalCount: group.originalCount,
          })),
        }
      : {}),
    execution: parseRunExecution(row.terminal_receipt_json),
    completedAt: row.terminal_at,
    deletedInterviews: deletedInterviewsOf(row.model_json, sources.length),
  };
}

type PassageRow = {
  id: string;
  interview_id: string;
  reading_id: string | null;
  added_by: string | null;
  span_turn: number | null;
  span_start: number | null;
  span_end: number | null;
  text: string;
  code_id: string | null;
  code_proposed: string | null;
  model_reason: string | null;
};

function passageOf(row: PassageRow): Passage {
  if (row.added_by !== null) {
    return {
      id: row.id,
      interviewId: row.interview_id,
      text: row.text,
      source: 'person',
      by: row.added_by,
      span: { turn: row.span_turn as number, start: row.span_start as number, end: row.span_end as number },
      code: row.code_id !== null ? { codeId: row.code_id } : null,
    };
  }
  return {
    id: row.id,
    interviewId: row.interview_id,
    text: row.text,
    source: 'reading',
    readingId: row.reading_id as string,
    span: row.span_turn !== null
      ? { turn: row.span_turn, start: row.span_start as number, end: row.span_end as number }
      : null,
    code: row.code_id !== null
      ? { codeId: row.code_id }
      : row.code_proposed !== null
        ? { proposed: row.code_proposed }
        : null,
    modelReason: row.model_reason ?? '',
  };
}

function isValidStudyCursor(value: unknown): value is Methods.ReadExportStudySectionCursor {
  if (!isPlainObject(value)) return false;
  return (
    isNonNegativeSafeInt(value.revisionAfter)
    && isNonNegativeSafeInt(value.crossCaseOffset)
    && isNonNegativeSafeInt(value.decisionOffset)
    && isNonNegativeSafeInt(value.memoOffset)
    && isNonNegativeSafeInt(value.explorationOffset)
    && (value.stimulusOffset === undefined || isNonNegativeSafeInt(value.stimulusOffset))
  );
}

function isValidPartCursor(value: unknown): value is Methods.ExportItemPartCursor {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.interviewNumber === 'number' && Number.isSafeInteger(value.interviewNumber) && value.interviewNumber >= 1
    && isNonNegativeSafeInt(value.turnOffset)
    && isNonNegativeSafeInt(value.readingOffset)
    && isNonNegativeSafeInt(value.passageOffset)
    && isNonNegativeSafeInt(value.decisionOffset)
    && isNonNegativeSafeInt(value.memoOffset)
  );
}

/**
 * Whether `studyId` holds Schema 7 records (`imported_interviews` or an HTML prototype stimulus
 * attached to any saved version) that an older 6.3 Worker without `v7: true` would omit or
 * project as unreadable while still writing a valid completion marker.
 */
function requiresV7ExportReader(sql: SqlStorage, studyId: string): boolean {
  if (sql.exec(`SELECT 1 FROM imported_interviews WHERE study_id = ? LIMIT 1`, studyId).toArray().length > 0) {
    return true;
  }
  return (
    sql
      .exec(
        `SELECT 1 FROM study_revisions
          WHERE study_id = ?
            AND json_extract(protocol_json, '$.stimulus.source.kind') = 'html'
          LIMIT 1`,
        studyId,
      )
      .toArray().length > 0
  );
}

/**
 * Whether `studyId` holds Schema 8 data (`imported_turns.offset_ms`, a cross-case
 * run's `groups` / `readingModel`, or a `set-code` decision on a model passage
 * outside its interview's highest-generation completed reading) that a caller
 * without `v8: true` would omit or misclassify in the export.
 */
function requiresV8ExportReader(sql: SqlStorage, studyId: string): boolean {
  if (
    sql
      .exec(
        `SELECT 1 FROM imported_turns t
           JOIN imported_interviews imp ON imp.interview_id = t.interview_id
          WHERE imp.study_id = ? AND t.offset_ms IS NOT NULL
          LIMIT 1`,
        studyId,
      )
      .toArray().length > 0
  ) {
    return true;
  }
  if (
    sql
      .exec(
        `SELECT 1 FROM analysis_runs
          WHERE study_id = ?
            AND json_valid(model_json)
            AND (json_extract(model_json, '$.groups') IS NOT NULL OR json_extract(model_json, '$.readingModel') IS NOT NULL)
          LIMIT 1`,
        studyId,
      )
      .toArray().length > 0
  ) {
    return true;
  }
  return (
    sql
      .exec(
        `SELECT 1
           FROM researcher_decisions d
           JOIN passages p ON p.id = json_extract(d.target_json, '$.passageId')
           JOIN interviews i ON i.id = p.interview_id
          WHERE i.study_id = ?
            AND json_extract(d.target_json, '$.kind') = 'passage'
            AND json_extract(d.change_json, '$.kind') = 'set-code'
            AND p.reading_id IS NOT NULL
            AND p.reading_id <> COALESCE((
              SELECT rd2.id
                FROM readings rd2
                LEFT JOIN analysis_runs ar2 ON ar2.id = rd2.run_id
               WHERE rd2.interview_id = p.interview_id
                 AND (ar2.state IS NULL OR ar2.state = 'complete')
               ORDER BY COALESCE(ar2.generation, 0) DESC, rd2.id DESC
               LIMIT 1
            ), '')
          LIMIT 1`,
        studyId,
      )
      .toArray().length > 0
  );
}

export const readExportStudy: ResearcherStep<'readExportStudy'> = (ws, _grant, input) => {
  if (!STUDY_ID.test(input.studyId)) return { status: 'invalid' };
  if (input.v7 !== undefined && typeof input.v7 !== 'boolean') {
    return { status: 'invalid' };
  }
  if (input.v8 !== undefined && typeof input.v8 !== 'boolean') {
    return { status: 'invalid' };
  }
  if (input.expectedSnapshot !== undefined && !isValidSnapshot(input.expectedSnapshot)) {
    return { status: 'invalid' };
  }
  if (input.verifyOnly !== undefined && typeof input.verifyOnly !== 'boolean') {
    return { status: 'invalid' };
  }
  if (input.verifyOnly === true && input.expectedSnapshot === undefined) {
    return { status: 'invalid' };
  }
  if (input.onlyRevisions !== undefined) {
    if (
      !Array.isArray(input.onlyRevisions)
      || input.onlyRevisions.length === 0
      || input.onlyRevisions.length > 50
      || !input.onlyRevisions.every((rev) => typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 1)
    ) {
      return { status: 'invalid' };
    }
  }
  if (input.cursor !== undefined) {
    if (!input.paged || input.expectedSnapshot === undefined || !isValidStudyCursor(input.cursor)) {
      return { status: 'invalid' };
    }
  }

  const found = readStudyWithCurrent(ws, input.studyId);
  if (!found?.current) return { status: 'not-found' };

  const { sql } = ws;
  if (!input.v7 && requiresV7ExportReader(sql, input.studyId)) {
    return { status: 'unavailable' };
  }
  if (!input.v8 && requiresV8ExportReader(sql, input.studyId)) {
    return { status: 'unavailable' };
  }
  const snapshot = computeStudyExportSnapshot(ws, input.studyId);
  if (input.expectedSnapshot !== undefined && snapshot !== input.expectedSnapshot) {
    return { status: 'changed' };
  }

  if (input.verifyOnly === true) {
    return {
      status: 'found',
      snapshot,
      interviewCount: 0,
      study: found.study,
      revisions: [],
      crossCase: [],
      decisions: [],
      memos: [],
      aggregate: null,
      explorations: [],
      stimuli: [],
      people: [],
    };
  }

  const interviewCount = sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews WHERE study_id = ? AND number IS NOT NULL`, input.studyId)
    .one().n;

  if (input.onlyRevisions !== undefined) {
    const wanted = [...new Set([...input.onlyRevisions, found.study.revision])];
    const revisions = sql
      .exec<RevisionSqlRow>(
        `SELECT study_id, revision, created_at, created_by, protocol_json
           FROM study_revisions
          WHERE study_id = ? AND revision IN (SELECT value FROM json_each(?))
          ORDER BY revision ASC`,
        input.studyId,
        JSON.stringify(wanted),
      )
      .toArray()
      .map(revisionOfRow);
    const people = peopleByIds(ws, studyAuthorIds(sql, input.studyId));
    return {
      status: 'found',
      snapshot,
      interviewCount,
      study: found.study,
      revisions,
      crossCase: [],
      decisions: [],
      memos: [],
      aggregate: null,
      explorations: [],
      stimuli: [],
      people,
    };
  }

  const startCursor: Methods.ReadExportStudySectionCursor = input.cursor ?? {
    revisionAfter: 0,
    crossCaseOffset: 0,
    decisionOffset: 0,
    memoOffset: 0,
    explorationOffset: 0,
    stimulusOffset: 0,
  };
  const isFirstPage = input.cursor === undefined;
  const people = isFirstPage ? peopleByIds(ws, studyAuthorIds(sql, input.studyId)) : [];
  const rawAggregate = isFirstPage ? readAggregateRow(sql, input.studyId) : null;
  const aggregate = rawAggregate ? decodeAggregateJson(rawAggregate, input.studyId) : null;

  let usedBytes = utf8Bytes(JSON.stringify({ study: found.study, people, aggregate })) + 4096;
  let madeProgress = false;
  let stopped = false;

  let revisionAfter = startCursor.revisionAfter;
  let crossCaseOffset = startCursor.crossCaseOffset;
  let decisionOffset = startCursor.decisionOffset;
  let memoOffset = startCursor.memoOffset;
  let explorationOffset = startCursor.explorationOffset;
  let stimulusOffset = startCursor.stimulusOffset ?? 0;

  const revisions: StudyRevision[] = [];
  if (revisionAfter < Number.MAX_SAFE_INTEGER) {
    let exhaustedRevisions = true;
    for (const row of sql.exec<RevisionSqlRow>(
      `SELECT study_id, revision, created_at, created_by, protocol_json
         FROM study_revisions
        WHERE study_id = ? AND revision > ?
        ORDER BY revision ASC`,
      input.studyId,
      revisionAfter,
    )) {
      const rev = revisionOfRow(row);
      const revBytes = utf8Bytes(row.protocol_json) + 256;
      if (madeProgress && usedBytes + revBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        exhaustedRevisions = false;
        break;
      }
      revisions.push(rev);
      usedBytes += revBytes;
      madeProgress = true;
      revisionAfter = rev.revision;
    }
    if (exhaustedRevisions) {
      revisionAfter = Number.MAX_SAFE_INTEGER;
    }
  }

  const crossCase: Methods.ExportCrossCaseView[] = [];
  if (!stopped) {
    for (const row of sql.exec<CrossCaseSqlRow>(
      `SELECT c.id, c.run_id, c.reading_json,
              CASE WHEN ar.id IS NULL THEN 0 ELSE 1 END AS has_run,
              ar.spec_revision, ar.model_json, ar.terminal_at, ar.terminal_receipt_json
         FROM cross_case_readings c
         LEFT JOIN analysis_runs ar ON ar.id = c.run_id
        WHERE c.study_id = ?
        ORDER BY COALESCE(ar.allocated_at, 0) ASC, c.id ASC
        LIMIT -1 OFFSET ?`,
      input.studyId,
      crossCaseOffset,
    )) {
      const view = exportCrossCaseOfRow(sql, row, found.study.revision);
      const viewBytes = utf8Bytes(JSON.stringify(view)) + 64;
      if (madeProgress && usedBytes + viewBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        break;
      }
      crossCase.push(view);
      usedBytes += viewBytes;
      madeProgress = true;
      crossCaseOffset += 1;
    }
  }

  const decisions: ReturnType<typeof decisionOf>[] = [];
  if (!stopped) {
    for (const row of sql.exec<DecisionRow>(
      `SELECT target_json, change_json, version, author_id, at
         FROM researcher_decisions
        WHERE json_extract(target_json, '$.crossCaseId') IN (
                SELECT id FROM cross_case_readings WHERE study_id = ?
              )
        ORDER BY at ASC, target_key ASC
        LIMIT -1 OFFSET ?`,
      input.studyId,
      decisionOffset,
    )) {
      const dec = decisionOf(row);
      const decBytes = utf8Bytes(row.target_json) + (row.change_json ? utf8Bytes(row.change_json) : 0) + 128;
      if (madeProgress && usedBytes + decBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        break;
      }
      decisions.push(dec);
      usedBytes += decBytes;
      madeProgress = true;
      decisionOffset += 1;
    }
  }

  const memos: ReturnType<typeof memoOf>[] = [];
  if (!stopped) {
    for (const row of sql.exec<MemoRow>(
      `SELECT id, study_id, target_json, author_id, at, edited_at, text
         FROM memos
        WHERE study_id = ? AND json_extract(target_json, '$.kind') IN ('study', 'code', 'pattern')
        ORDER BY at ASC, id ASC
        LIMIT -1 OFFSET ?`,
      input.studyId,
      memoOffset,
    )) {
      const memo = memoOf(row);
      const memoBytes = utf8Bytes(row.text) + utf8Bytes(row.target_json) + 160;
      if (madeProgress && usedBytes + memoBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        break;
      }
      memos.push(memo);
      usedBytes += memoBytes;
      madeProgress = true;
      memoOffset += 1;
    }
  }

  const explorations: ExplorationAnswer[] = [];
  if (!stopped) {
    for (const row of sql.exec<ExplorationAnswerRow>(
      `SELECT * FROM exploration_answers
        WHERE study_id = ?
        ORDER BY created_at ASC, id ASC
        LIMIT -1 OFFSET ?`,
      input.studyId,
      explorationOffset,
    )) {
      const rowBytes = utf8Bytes(row.record_json) + 64;
      if (madeProgress && usedBytes + rowBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        break;
      }
      explorationOffset += 1;
      const answer = decodeAnswerRow(row);
      if (!answer) {
        logCorrupt();
        continue;
      }
      explorations.push(answer);
      usedBytes += rowBytes;
      madeProgress = true;
    }
  }

  const stimuli: Methods.ExportStimulus[] = [];
  if (!stopped) {
    for (const row of sql.exec<{
      id: string;
      sha256: string;
      html: string;
      byte_length: number;
      created_at: number;
      created_by: string;
    }>(
      `SELECT id, sha256, html, byte_length, created_at, created_by
         FROM study_stimuli
        WHERE study_id = ?
          AND id IN (
            SELECT DISTINCT json_extract(protocol_json, '$.stimulus.source.stimulusId')
              FROM study_revisions
             WHERE study_id = ?
               AND json_extract(protocol_json, '$.stimulus.source.kind') = 'html'
          )
        ORDER BY id ASC
        LIMIT -1 OFFSET ?`,
      input.studyId,
      input.studyId,
      stimulusOffset,
    )) {
      const rowBytes = row.byte_length + 192;
      if (madeProgress && usedBytes + rowBytes > EXPORT_V6_MAX_PAGE_BYTES) {
        stopped = true;
        break;
      }
      stimuli.push({
        id: row.id,
        sha256: row.sha256,
        html: row.html,
        byteLength: row.byte_length,
        createdAt: row.created_at,
        createdBy: row.created_by,
      });
      usedBytes += rowBytes;
      madeProgress = true;
      stimulusOffset += 1;
    }
  }

  if (stopped && !input.paged) {
    return { status: 'unavailable' };
  }

  const nextCursor: Methods.ReadExportStudySectionCursor | undefined = stopped
    ? {
        revisionAfter,
        crossCaseOffset,
        decisionOffset,
        memoOffset,
        explorationOffset,
        stimulusOffset,
      }
    : undefined;

  return {
    status: 'found',
    snapshot,
    interviewCount,
    study: found.study,
    revisions,
    crossCase,
    decisions,
    memos,
    aggregate,
    explorations,
    stimuli,
    people,
    ...(nextCursor ? { nextCursor } : {}),
  };
};

type ExportInterviewRow = {
  id: string;
  study_id: string;
  number: number;
  completed_at: number;
  session_digest: string | null;
  ending: Ending | null;
  accepted_at: number | null;
  session_revision: number | null;
  session_language: string | null;
  imported_language: string | null;
  imported_at: number | null;
  imported_by: string | null;
  conducted_at: number | null;
  source_label: string | null;
};

type ExportTurnSqlRow = {
  seq: number;
  at: number;
  role: 'participant' | 'interviewer';
  text: string;
  message_id: string | null;
  reply_json: string | null;
};

type ExportTurn = Extract<Methods.Transcript, { kind: 'turns' }>['turns'][number];

function exportTurnOfRow(row: ExportTurnSqlRow): ExportTurn {
  if (row.role === 'participant') {
    return {
      seq: row.seq,
      at: row.at,
      role: 'participant',
      text: row.text,
      messageId: row.message_id ?? '',
    };
  }
  const reply = JSON.parse(row.reply_json ?? '{}') as Extract<ExportTurn, { role: 'interviewer' }>;
  return {
    seq: row.seq,
    at: row.at,
    role: 'interviewer',
    text: row.text,
    covered: reply.covered,
    revisit: reply.revisit,
    profile: reply.profile,
    concludes: reply.concludes,
    execution: reply.execution,
  };
}

function zeroPartCursor(interviewNumber: number): Methods.ExportItemPartCursor {
  return {
    interviewNumber,
    turnOffset: 0,
    readingOffset: 0,
    passageOffset: 0,
    decisionOffset: 0,
    memoOffset: 0,
  };
}

function buildBoundedInterviewSlice(
  ws: WorkspaceContext,
  studyId: string,
  row: ExportInterviewRow,
  startOffsets: Methods.ExportItemPartCursor,
  byteBudget: number,
): { item: Methods.ExportItem; itemBytes: number; nextPartCursor: Methods.ExportItemPartCursor | null } {
  const { sql } = ws;
  let usedBytes = 1024;
  let madeProgress = false;
  let stopped = false;

  let turnOffset = startOffsets.turnOffset;
  let readingOffset = startOffsets.readingOffset;
  let passageOffset = startOffsets.passageOffset;
  let decisionOffset = startOffsets.decisionOffset;
  let memoOffset = startOffsets.memoOffset;

  let transcript: Methods.Transcript;
  let acceptedAt: number | null;
  const stimulusEvents: Methods.ExportSessionStimulusEvent[] = [];

  if (row.session_digest !== null) {
    acceptedAt = row.accepted_at ?? null;
    if (row.session_revision === null || row.session_language === null) {
      transcript = { kind: 'unreadable' };
      turnOffset = Number.MAX_SAFE_INTEGER;
    } else {
      const turns: ExportTurn[] = [];
      const countedEventSeqs = new Set<number>();
      if (turnOffset < Number.MAX_SAFE_INTEGER) {
        const eventBytesBySeq = new Map<number, number>();
        for (const evSum of sql.exec<{ for_seq: number; b: number }>(
          `SELECT for_seq, SUM(length(CAST(label AS BLOB)) + COALESCE(length(CAST(detail AS BLOB)), 0) + 96) AS b
             FROM session_stimulus_events
            WHERE session_digest = ?
            GROUP BY for_seq`,
          row.session_digest,
        )) {
          eventBytesBySeq.set(evSum.for_seq, evSum.b);
        }

        let exhaustedTurns = true;
        for (const turnRow of sql.exec<ExportTurnSqlRow>(
          `SELECT seq, at, role, text, message_id, reply_json
             FROM turns
            WHERE session_digest = ?
            ORDER BY seq ASC
            LIMIT -1 OFFSET ?`,
          row.session_digest,
          turnOffset,
        )) {
          const turnBytes =
            utf8Bytes(turnRow.text)
            + (turnRow.reply_json ? utf8Bytes(turnRow.reply_json) : 0)
            + 128
            + (eventBytesBySeq.get(turnRow.seq) ?? 0);
          if (madeProgress && usedBytes + turnBytes > byteBudget) {
            stopped = true;
            exhaustedTurns = false;
            break;
          }
          turns.push(exportTurnOfRow(turnRow));
          countedEventSeqs.add(turnRow.seq);
          usedBytes += turnBytes;
          madeProgress = true;
          turnOffset += 1;
        }
        if (exhaustedTurns) turnOffset = Number.MAX_SAFE_INTEGER;
      }

      if (startOffsets.turnOffset === 0 && turnOffset === Number.MAX_SAFE_INTEGER) {
        for (const ev of sql.exec<{
          for_seq: number;
          ord: number;
          at_ms: number;
          kind: StimulusMilestoneEvent['kind'];
          label: string;
          detail: string | null;
        }>(
          `SELECT for_seq, ord, at_ms, kind, label, detail
             FROM session_stimulus_events
            WHERE session_digest = ?
            ORDER BY for_seq ASC, ord ASC`,
          row.session_digest,
        )) {
          stimulusEvents.push({
            forSeq: ev.for_seq,
            ord: ev.ord,
            atMs: ev.at_ms,
            kind: ev.kind,
            label: ev.label,
            detail: ev.detail,
          });
          if (!countedEventSeqs.has(ev.for_seq)) {
            usedBytes += utf8Bytes(ev.label) + (ev.detail ? utf8Bytes(ev.detail) : 0) + 96;
          }
        }
      } else if (turns.length > 0) {
        const firstSeq = turns[0].seq;
        const lastSeq = turns[turns.length - 1].seq;
        const rows = startOffsets.turnOffset === 0
          ? sql.exec<{
              for_seq: number;
              ord: number;
              at_ms: number;
              kind: StimulusMilestoneEvent['kind'];
              label: string;
              detail: string | null;
            }>(
              `SELECT for_seq, ord, at_ms, kind, label, detail
                 FROM session_stimulus_events
                WHERE session_digest = ? AND for_seq <= ?
                ORDER BY for_seq ASC, ord ASC`,
              row.session_digest,
              lastSeq,
            )
          : turnOffset === Number.MAX_SAFE_INTEGER
            ? sql.exec<{
                for_seq: number;
                ord: number;
                at_ms: number;
                kind: StimulusMilestoneEvent['kind'];
                label: string;
                detail: string | null;
              }>(
                `SELECT for_seq, ord, at_ms, kind, label, detail
                   FROM session_stimulus_events
                  WHERE session_digest = ? AND for_seq >= ?
                  ORDER BY for_seq ASC, ord ASC`,
                row.session_digest,
                firstSeq,
              )
            : sql.exec<{
                for_seq: number;
                ord: number;
                at_ms: number;
                kind: StimulusMilestoneEvent['kind'];
                label: string;
                detail: string | null;
              }>(
                `SELECT for_seq, ord, at_ms, kind, label, detail
                   FROM session_stimulus_events
                  WHERE session_digest = ? AND for_seq >= ? AND for_seq <= ?
                  ORDER BY for_seq ASC, ord ASC`,
                row.session_digest,
                firstSeq,
                lastSeq,
              );
        for (const ev of rows) {
          stimulusEvents.push({
            forSeq: ev.for_seq,
            ord: ev.ord,
            atMs: ev.at_ms,
            kind: ev.kind,
            label: ev.label,
            detail: ev.detail,
          });
          if (!countedEventSeqs.has(ev.for_seq)) {
            usedBytes += utf8Bytes(ev.label) + (ev.detail ? utf8Bytes(ev.detail) : 0) + 96;
          }
        }
      }

      transcript = {
        kind: 'turns',
        revision: row.session_revision,
        language: row.session_language as Extract<Methods.Transcript, { kind: 'turns' }>['language'],
        turns,
      };
    }
  } else if (row.imported_at !== null && row.imported_by !== null && row.imported_language !== null) {
    acceptedAt = null;
    if (!isInterviewLanguage(row.imported_language)) {
      transcript = { kind: 'unreadable' };
      turnOffset = Number.MAX_SAFE_INTEGER;
    } else {
      const turns: ImportedTurn[] = [];
      if (turnOffset < Number.MAX_SAFE_INTEGER) {
        let exhaustedTurns = true;
        for (const turnRow of sql.exec<{
          seq: number;
          role: 'participant' | 'interviewer';
          speaker: string | null;
          text: string;
          offset_ms: number | null;
        }>(
          `SELECT seq, role, speaker, text, offset_ms
             FROM imported_turns
            WHERE interview_id = ?
            ORDER BY seq ASC
            LIMIT -1 OFFSET ?`,
          row.id,
          turnOffset,
        )) {
          const turnBytes = utf8Bytes(turnRow.text)
            + (turnRow.speaker ? utf8Bytes(turnRow.speaker) : 0)
            + (turnRow.offset_ms !== null ? 32 : 0)
            + 96;
          if (madeProgress && usedBytes + turnBytes > byteBudget) {
            stopped = true;
            exhaustedTurns = false;
            break;
          }
          turns.push({
            seq: turnRow.seq,
            role: turnRow.role,
            text: turnRow.text,
            speaker: turnRow.speaker,
            offsetMs: turnRow.offset_ms ?? null,
          });
          usedBytes += turnBytes;
          madeProgress = true;
          turnOffset += 1;
        }
        if (exhaustedTurns) turnOffset = Number.MAX_SAFE_INTEGER;
      }
      transcript = {
        kind: 'imported',
        language: row.imported_language,
        turns,
        importedAt: row.imported_at,
        importedBy: row.imported_by,
        conductedAt: row.conducted_at,
        sourceLabel: row.source_label,
      };
    }
  } else if (turnOffset === 0) {
    transcript = transcriptOf(ws, row.id) ?? { kind: 'unreadable' };
    acceptedAt = transcript.kind === 'v5' ? (transcript.record.consentAcceptedAt ?? null) : null;
    const tBytes = utf8Bytes(JSON.stringify(transcript));
    if (tBytes > byteBudget) {
      // A single 5.x record_json is capped at 4 MiB in SQLite (< 8 MiB page budget),
      // so this only triggers when packing behind prior interviews on the same page.
      return {
        item: {
          interview: { id: row.id, studyId: row.study_id, number: row.number, ended: null, completedAt: row.completed_at },
          acceptedAt,
          transcript: { kind: 'unreadable' },
          readings: [],
          passages: [],
          decisions: [],
          memos: [],
        },
        itemBytes: tBytes,
        nextPartCursor: startOffsets,
      };
    }
    usedBytes += tBytes;
    madeProgress = true;
    turnOffset = 1;
  } else {
    transcript = { kind: 'unreadable' };
    acceptedAt = null;
  }

  const readings: Methods.ExportReading[] = [];
  if (!stopped) {
    for (const readingRow of sql.exec<{
      id: string;
      interview_id: string;
      run_id: string;
      summary: string | null;
      generation: number | null;
      spec_revision: number | null;
      model_json: string | null;
      terminal_at: number | null;
      terminal_receipt_json: string | null;
    }>(
      `SELECT r.id, r.interview_id, r.run_id, r.summary,
              ar.generation, ar.spec_revision, ar.model_json, ar.terminal_at, ar.terminal_receipt_json
         FROM readings r
         LEFT JOIN analysis_runs ar ON ar.id = r.run_id
        WHERE r.interview_id = ?
        ORDER BY COALESCE(ar.generation, 0) ASC, r.id ASC
        LIMIT -1 OFFSET ?`,
      row.id,
      readingOffset,
    )) {
      const model = parseModelChoice(readingRow.model_json);
      const reading: Methods.ExportReading = {
        id: readingRow.id,
        interviewId: readingRow.interview_id,
        runId: readingRow.run_id,
        summary: readingRow.summary,
        ...(readingRow.generation !== null ? { generation: readingRow.generation } : {}),
        ...(readingRow.spec_revision !== null ? { specRevision: readingRow.spec_revision } : {}),
        ...(model ? { model } : {}),
        execution: parseRunExecution(readingRow.terminal_receipt_json),
        completedAt: readingRow.terminal_at,
      };
      const rBytes = (readingRow.summary ? utf8Bytes(readingRow.summary) : 0) + 256;
      if (madeProgress && usedBytes + rBytes > byteBudget) {
        stopped = true;
        break;
      }
      readings.push(reading);
      usedBytes += rBytes;
      madeProgress = true;
      readingOffset += 1;
    }
  }

  const passages: Passage[] = [];
  if (!stopped) {
    for (const pRow of sql.exec<PassageRow>(
      `SELECT id, interview_id, reading_id, added_by, span_turn, span_start, span_end,
              text, code_id, code_proposed, model_reason
         FROM passages
        WHERE interview_id = ?
        ORDER BY reading_id IS NULL DESC, span_turn ASC, span_start ASC, id ASC
        LIMIT -1 OFFSET ?`,
      row.id,
      passageOffset,
    )) {
      const pBytes = utf8Bytes(pRow.text) + (pRow.model_reason ? utf8Bytes(pRow.model_reason) : 0) + 200;
      if (madeProgress && usedBytes + pBytes > byteBudget) {
        stopped = true;
        break;
      }
      passages.push(passageOf(pRow));
      usedBytes += pBytes;
      madeProgress = true;
      passageOffset += 1;
    }
  }

  const decisions: ReturnType<typeof decisionOf>[] = [];
  if (!stopped) {
    for (const dRow of sql.exec<DecisionRow>(
      `SELECT target_json, change_json, version, author_id, at
         FROM researcher_decisions
        WHERE json_extract(target_json, '$.passageId') IN (
                SELECT id FROM passages WHERE interview_id = ?
              )
        ORDER BY at ASC, target_key ASC
        LIMIT -1 OFFSET ?`,
      row.id,
      decisionOffset,
    )) {
      const dBytes = utf8Bytes(dRow.target_json) + (dRow.change_json ? utf8Bytes(dRow.change_json) : 0) + 128;
      if (madeProgress && usedBytes + dBytes > byteBudget) {
        stopped = true;
        break;
      }
      decisions.push(decisionOf(dRow));
      usedBytes += dBytes;
      madeProgress = true;
      decisionOffset += 1;
    }
  }

  const interviewTargetKey = targetKey({ kind: 'interview', interviewId: row.id });
  const memos: ReturnType<typeof memoOf>[] = [];
  if (!stopped) {
    for (const mRow of sql.exec<MemoRow>(
      `SELECT id, study_id, target_json, author_id, at, edited_at, text
         FROM memos
        WHERE study_id = ?
          AND (
            target_key = ?
            OR json_extract(target_json, '$.passageId') IN (
              SELECT id FROM passages WHERE interview_id = ?
            )
          )
        ORDER BY at ASC, id ASC
        LIMIT -1 OFFSET ?`,
      studyId,
      interviewTargetKey,
      row.id,
      memoOffset,
    )) {
      const mBytes = utf8Bytes(mRow.text) + utf8Bytes(mRow.target_json) + 160;
      if (madeProgress && usedBytes + mBytes > byteBudget) {
        stopped = true;
        break;
      }
      memos.push(memoOf(mRow));
      usedBytes += mBytes;
      madeProgress = true;
      memoOffset += 1;
    }
  }

  const item: Methods.ExportItem = {
    interview: {
      id: row.id,
      studyId: row.study_id,
      number: row.number,
      ended: row.session_digest !== null && row.ending !== null
        ? { sessionDigest: row.session_digest, how: row.ending, at: row.completed_at }
        : null,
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
    },
    acceptedAt,
    transcript,
    ...(stimulusEvents.length > 0 ? { stimulusEvents } : {}),
    readings,
    passages,
    decisions,
    memos,
  };

  return {
    item,
    itemBytes: usedBytes,
    nextPartCursor: stopped
      ? {
          interviewNumber: row.number,
          turnOffset,
          readingOffset,
          passageOffset,
          decisionOffset,
          memoOffset,
        }
      : null,
  };
}

export const readExportInterviews: ResearcherStep<'readExportInterviews'> = (ws, _grant, input) => {
  if (!STUDY_ID.test(input.studyId)) return { status: 'invalid' };
  if (input.v7 !== undefined && typeof input.v7 !== 'boolean') {
    return { status: 'invalid' };
  }
  if (input.v8 !== undefined && typeof input.v8 !== 'boolean') {
    return { status: 'invalid' };
  }
  if (input.cursor !== null && (!Number.isSafeInteger(input.cursor) || input.cursor < 0)) {
    return { status: 'invalid' };
  }
  if (!Number.isSafeInteger(input.maximum) || input.maximum < 1) {
    return { status: 'invalid' };
  }
  if (input.expectedSnapshot !== undefined && !isValidSnapshot(input.expectedSnapshot)) {
    return { status: 'invalid' };
  }
  if (input.partCursor !== undefined && (!input.paged || !isValidPartCursor(input.partCursor))) {
    return { status: 'invalid' };
  }
  if (!readStudyWithCurrent(ws, input.studyId)?.current) return { status: 'not-found' };

  const { sql } = ws;
  if (!input.v7 && requiresV7ExportReader(sql, input.studyId)) {
    return { status: 'unavailable' };
  }
  if (!input.v8 && requiresV8ExportReader(sql, input.studyId)) {
    return { status: 'unavailable' };
  }

  if (input.expectedSnapshot !== undefined) {
    const currentSnapshot = computeStudyExportSnapshot(ws, input.studyId);
    if (currentSnapshot !== input.expectedSnapshot) return { status: 'changed' };
  }

  if (input.partCursor !== undefined) {
    const row = sql
      .exec<ExportInterviewRow>(
        `SELECT i.id, i.study_id, i.number, i.completed_at, i.session_digest, i.ending,
                s.accepted_at, s.revision AS session_revision, s.language AS session_language,
                imp.language AS imported_language, imp.imported_at, imp.imported_by,
                imp.conducted_at, imp.source_label
           FROM interviews i
           LEFT JOIN sessions s ON s.id_digest = i.session_digest
           LEFT JOIN imported_interviews imp ON imp.interview_id = i.id
          WHERE i.study_id = ? AND i.number = ?`,
        input.studyId,
        input.partCursor.interviewNumber,
      )
      .toArray()[0];
    if (!row) {
      return input.expectedSnapshot !== undefined
        ? { status: 'changed' }
        : { status: 'page', items: [], nextCursor: null };
    }
    const slice = buildBoundedInterviewSlice(ws, input.studyId, row, input.partCursor, EXPORT_V6_MAX_PAGE_BYTES);
    if (slice.nextPartCursor !== null) {
      return {
        status: 'page',
        items: [slice.item],
        nextCursor: input.cursor,
        nextPartCursor: slice.nextPartCursor,
      };
    }
    const hasAfter = sql
      .exec<{ n: number }>(
        `SELECT 1 AS n FROM interviews WHERE study_id = ? AND number IS NOT NULL AND number > ? LIMIT 1`,
        input.studyId,
        row.number,
      )
      .toArray().length > 0;
    return {
      status: 'page',
      items: [slice.item],
      nextCursor: hasAfter ? row.number : null,
    };
  }

  const pageLimit = Math.min(input.maximum, EXPORT_V6_MAX_PAGE_ROWS);
  const after = input.cursor ?? 0;
  const rows = sql
    .exec<ExportInterviewRow>(
      `SELECT i.id, i.study_id, i.number, i.completed_at, i.session_digest, i.ending,
              s.accepted_at, s.revision AS session_revision, s.language AS session_language,
              imp.language AS imported_language, imp.imported_at, imp.imported_by,
              imp.conducted_at, imp.source_label
         FROM interviews i
         LEFT JOIN sessions s ON s.id_digest = i.session_digest
         LEFT JOIN imported_interviews imp ON imp.interview_id = i.id
        WHERE i.study_id = ? AND i.number IS NOT NULL AND i.number > ?
        ORDER BY i.number ASC
        LIMIT ?`,
      input.studyId,
      after,
      pageLimit + 1,
    )
    .toArray();

  const items: Methods.ExportItem[] = [];
  let pageBytes = 0;
  let stoppedByBytes = false;

  for (const row of rows.slice(0, pageLimit)) {
    if (items.length === 0) {
      const slice = buildBoundedInterviewSlice(ws, input.studyId, row, zeroPartCursor(row.number), EXPORT_V6_MAX_PAGE_BYTES);
      if (slice.nextPartCursor !== null) {
        if (!input.paged) return { status: 'unavailable' };
        return {
          status: 'page',
          items: [slice.item],
          nextCursor: input.cursor,
          nextPartCursor: slice.nextPartCursor,
        };
      }
      items.push(slice.item);
      pageBytes += slice.itemBytes;
      continue;
    }

    const remainingBudget = EXPORT_V6_MAX_PAGE_BYTES - pageBytes;
    if (remainingBudget <= 2048) {
      stoppedByBytes = true;
      break;
    }
    const slice = buildBoundedInterviewSlice(ws, input.studyId, row, zeroPartCursor(row.number), remainingBudget);
    if (slice.nextPartCursor !== null || pageBytes + slice.itemBytes > EXPORT_V6_MAX_PAGE_BYTES) {
      stoppedByBytes = true;
      break;
    }
    items.push(slice.item);
    pageBytes += slice.itemBytes;
  }

  const hasMore = stoppedByBytes || rows.length > items.length;
  const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].interview.number : null;
  return { status: 'page', items, nextCursor };
};
