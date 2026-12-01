// Researcher export over a snapshot captured at start.
//
// beginExport captures, in one synchronous read, the ordered interview key
// set (created_at DESC, id DESC) with each row's fingerprint and analysis
// state, and the identity (byte length, SHA-256) of each exported study's
// aggregate. Pages project exactly the captured rows with the captured
// analysis state: transcripts are immutable and a synthesis is written once,
// so a row captured as complete still carries the same synthesis as long as
// its analysis stays at the captured generation. New interviews, claims,
// settlements, attaches and retries after the start therefore do not reach
// the archive and do not invalidate it. A page or verifyExportSequence
// reports `changed` only when a captured interview was deleted or replaced,
// a captured complete analysis moved off its generation, or a captured
// aggregate was replaced or removed. No SQL cursor is held across an await:
// each call reads and fully consumes its rows synchronously.
//
// The snapshot is kept in the object's synchronous KV storage, keyed by the
// research mutation sequence at capture (the `sequence` the RPCs carry).
// Every exported-content write advances that sequence, so one sequence value
// identifies one state: a snapshot that is gone (TTL or count cap) is
// recaptured while the sequence is unchanged, and otherwise the export
// reports `changed`. Snapshots are export bookkeeping, not research data;
// they are excluded from the operational backup.
//
// Deterministic page scheme, in the archive's entry order:
//   1. Interview pages: the captured order, newest first, bounded by pageSize
//      rows and maxPageBytes (at least one row per page so an oversized
//      record still makes progress). Aggregates are empty.
//   2. Aggregate pages: after the last interview, each captured aggregate in
//      first-seen order (the order of a study's newest interview in step 1),
//      bounded the same way. Interviews are empty.
// Cursor: JSON `["i", createdAt, id]` (after that captured interview) or
// `["a", position]` (from that captured aggregate); null ends the export.
// A malformed stored aggregate is not captured (it reads as absent); a
// corrupt interview record fails the page (unavailable) rather than silently
// dropping research data from the archive.

import { createHash } from 'node:crypto';
import type { StoredAggregateSynthesis, StoredInterview } from '../../src/types';
import { logRequestEvent } from '../../src/lib/requestLog';
import type * as Rpc from './rpcTypes';
import type * as Methods from '../../src/lib/storage/methods';
import type { Ending, Execution } from '../../src/lib/conversation/types';
import type { ModelChoice, StudyRevision } from '../../src/lib/protocol/types';
import { projectRevision } from '../../src/lib/protocol/project';
import { targetKey, type CrossCaseReading, type Passage } from '../../src/lib/reading/types';
import type { RunSource } from '../../src/lib/reading/crossCase';
import { gate, type WorkspaceContext, type WorkspaceMeta } from './context';
import { CorruptRecordError, projectInterview, type AnalysisRow } from './projection';
import type { ExplorationAnswer } from '../../src/lib/exploration/types';
import { isDatasetManifest, isExplorationAnswer } from '../../src/lib/exploration/validation';
import { isPlainObject, readStudyWithCurrent, STUDY_ID } from './studies';
import { utf8Bytes } from '../../src/lib/byteSize';
import type { ResearcherStep } from './access';
import { peopleByIds } from './names';
import { decisionOf, type DecisionRow } from './passages';
import { memoOf, type MemoRow } from './memos';
import { transcriptOf } from './transcript';

/** Upper bounds on caller-supplied page parameters. */
export const EXPORT_MAX_PAGE_SIZE = 200;
export const EXPORT_MAX_PAGE_BYTES = 16 * 1024 * 1024;
/** Largest `maximum` the object captures; bounds the stored snapshot. */
export const EXPORT_MAX_INTERVIEWS = 1_000;
/** KV key prefix of stored export snapshots. */
export const EXPORT_SNAPSHOT_PREFIX = 'export-snapshot:';
/** A snapshot older than this is discarded (and recaptured only if unchanged). */
export const EXPORT_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
/** Most snapshots kept at once; the oldest beyond this are discarded. */
export const EXPORT_SNAPSHOT_LIMIT = 8;
/** Allowance for the projected analysis state and JSON framing per record. */
const PROJECTION_OVERHEAD_BYTES = 1024;

type CapturedAnalysis = {
  status: AnalysisRow['status'];
  generation: number;
  attempts: number;
  lastAttemptAt: number;
  failureKind: AnalysisRow['failure_kind'];
  recoveryRequired: number;
  studyRevision: number | null;
};

type CapturedInterview = {
  id: string;
  createdAt: number;
  fingerprint: string;
  /** Null for a legacy/imported record without an analysis row. */
  analysis: CapturedAnalysis | null;
};

type CapturedAggregate = { studyId: string; bytes: number; sha256: string };

type ExportSnapshot = {
  v: 2;
  sequence: number;
  studyId?: string;
  capturedAt: number;
  interviews: CapturedInterview[];
  aggregates: CapturedAggregate[];
  explorations: Array<{ id: string; studyId: string; bytes: number; sha256: string }>;
};

type Cursor = { phase: 'interviews'; createdAt: number; id: string }
  | { phase: 'aggregates'; position: number } | { phase: 'explorations'; position: number };

function parseCursor(raw: string | null): Cursor | null | 'invalid' {
  if (raw === null) return null;
  if (typeof raw !== 'string' || raw.length > 512) return 'invalid';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'invalid';
  }
  if (!Array.isArray(parsed)) return 'invalid';
  if (parsed.length === 3 && parsed[0] === 'i' && Number.isSafeInteger(parsed[1]) && typeof parsed[2] === 'string' && parsed[2].length > 0) {
    return { phase: 'interviews', createdAt: parsed[1] as number, id: parsed[2] };
  }
  if (parsed.length === 2 && (parsed[0] === 'a' || parsed[0] === 'e') && Number.isSafeInteger(parsed[1]) && (parsed[1] as number) >= 0) {
    return { phase: parsed[0] === 'a' ? 'aggregates' : 'explorations', position: parsed[1] as number };
  }
  return 'invalid';
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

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

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---------- Capture ----------

type CaptureRow = {
  id: string;
  study_id: string;
  created_at: number;
  fingerprint: string;
  a_id: string | null;
  a_status: AnalysisRow['status'] | null;
  a_generation: number | null;
  a_attempts: number | null;
  a_last_attempt_at: number | null;
  a_failure_kind: AnalysisRow['failure_kind'];
  a_recovery_required: number | null;
  a_study_revision: number | null;
};

function interviewCount(sql: SqlStorage, studyId?: string): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews${studyId ? ' WHERE study_id = ?' : ''}`, ...(studyId ? [studyId] : [])).one().n;
}

function explorationCount(sql: SqlStorage, studyId?: string): number {
  return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM exploration_answers${studyId ? ' WHERE study_id = ?' : ''}`, ...(studyId ? [studyId] : [])).one().n;
}

function validScope(studyId: unknown): boolean {
  return studyId === undefined || (typeof studyId === 'string' && STUDY_ID.test(studyId));
}

/**
 * The export state at the current sequence. Callers read the count (and
 * refuse over-ceiling exports) first, in the same synchronous section.
 */
function captureSnapshot(sql: SqlStorage, sequence: number, studyId?: string): ExportSnapshot {
  const rows = sql
    .exec<CaptureRow>(
      `SELECT i.id, i.study_id, i.created_at, i.fingerprint,
              a.interview_id AS a_id, a.status AS a_status, a.current_generation AS a_generation,
              a.attempts AS a_attempts, a.last_attempt_at AS a_last_attempt_at, a.failure_kind AS a_failure_kind,
              a.recovery_required AS a_recovery_required, a.study_revision AS a_study_revision
         FROM interviews i LEFT JOIN analysis a ON a.interview_id = i.id
         ${studyId ? 'WHERE i.study_id = ?' : ''}
        ORDER BY i.created_at DESC, i.id DESC`, ...(studyId ? [studyId] : []),
    )
    .toArray();
  const interviews: CapturedInterview[] = [];
  const studyOrder: string[] = [];
  const seenStudies = new Set<string>();
  for (const row of rows) {
    interviews.push({
      id: row.id,
      createdAt: row.created_at,
      fingerprint: row.fingerprint,
      analysis: row.a_id === null
        ? null
        : {
            status: row.a_status as AnalysisRow['status'],
            generation: row.a_generation as number,
            attempts: row.a_attempts as number,
            lastAttemptAt: row.a_last_attempt_at as number,
            failureKind: row.a_failure_kind,
            recoveryRequired: row.a_recovery_required as number,
            studyRevision: row.a_study_revision,
          },
    });
    if (!seenStudies.has(row.study_id)) {
      seenStudies.add(row.study_id);
      studyOrder.push(row.study_id);
    }
  }
  const aggregates: CapturedAggregate[] = [];
  // One aggregate in memory at a time; each is at most MAX_STORED_AGGREGATE_BYTES.
  for (const studyId of studyOrder) {
    const stored = readAggregateRow(sql, studyId);
    if (!stored) continue;
    if (!decodeAggregateJson(stored, studyId)) {
      logCorrupt();
      continue;
    }
    aggregates.push({ studyId, bytes: utf8Bytes(stored), sha256: sha256Hex(stored) });
  }
  const explorations: ExportSnapshot['explorations'] = [];
  for (const row of sql.exec<{ id: string; study_id: string; record_json: string }>(
    `SELECT id, study_id, record_json FROM exploration_answers ${studyId ? 'WHERE study_id = ?' : ''} ORDER BY created_at DESC, id DESC`,
    ...(studyId ? [studyId] : []),
  )) {
    const decoded: unknown = JSON.parse(row.record_json);
    if (!isExplorationAnswer(decoded) || decoded.id !== row.id || decoded.studyId !== row.study_id) throw new CorruptRecordError('record');
    explorations.push({ id: row.id, studyId: row.study_id, bytes: utf8Bytes(row.record_json), sha256: sha256Hex(row.record_json) });
  }
  return { v: 2, sequence, ...(studyId ? { studyId } : {}), capturedAt: Date.now(), interviews, aggregates, explorations };
}

function readAggregateRow(sql: SqlStorage, studyId: string): string | null {
  const rows = sql
    .exec<{ aggregate_json: string }>(`SELECT aggregate_json FROM aggregates WHERE study_id = ?`, studyId)
    .toArray();
  return rows.length === 1 ? rows[0].aggregate_json : null;
}

// ---------- Snapshot storage ----------

function snapshotKey(sequence: number, studyId?: string): string {
  return `${EXPORT_SNAPSHOT_PREFIX}${sequence}${studyId ? `:study:${studyId}` : ''}`;
}

function isSnapshot(value: unknown, sequence: number, studyId?: string): value is ExportSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<ExportSnapshot>;
  return snapshot.v === 2
    && snapshot.sequence === sequence
    && snapshot.studyId === studyId
    && typeof snapshot.capturedAt === 'number'
    && Array.isArray(snapshot.interviews)
    && Array.isArray(snapshot.aggregates)
    && Array.isArray(snapshot.explorations);
}

/** Discard expired snapshots and keep at most EXPORT_SNAPSHOT_LIMIT - 1 others. */
function pruneSnapshots(storage: DurableObjectStorage, now: number): void {
  const kept: Array<{ key: string; capturedAt: number }> = [];
  for (const [key, value] of storage.kv.list<ExportSnapshot>({ prefix: EXPORT_SNAPSHOT_PREFIX })) {
    const capturedAt = value && typeof value === 'object' && typeof value.capturedAt === 'number' ? value.capturedAt : null;
    if (capturedAt === null || now - capturedAt > EXPORT_SNAPSHOT_TTL_MS) storage.kv.delete(key);
    else kept.push({ key, capturedAt });
  }
  kept.sort((a, b) => b.capturedAt - a.capturedAt);
  for (const stale of kept.slice(EXPORT_SNAPSHOT_LIMIT - 1)) storage.kv.delete(stale.key);
}

function storeSnapshot(storage: DurableObjectStorage, snapshot: ExportSnapshot): void {
  pruneSnapshots(storage, snapshot.capturedAt);
  storage.kv.put(snapshotKey(snapshot.sequence, snapshot.studyId), snapshot);
}

type Loaded = { status: 'ok'; snapshot: ExportSnapshot } | { status: 'changed' } | { status: 'unavailable' };

/**
 * The snapshot for `sequence`: stored, or recaptured when the workspace is
 * still at that sequence (the identical state). Synchronous.
 */
function loadSnapshot(ws: WorkspaceContext, meta: WorkspaceMeta, sequence: number, studyId?: string): Loaded {
  const stored = ws.storage.kv.get(snapshotKey(sequence, studyId));
  if (isSnapshot(stored, sequence, studyId) && Date.now() - stored.capturedAt <= EXPORT_SNAPSHOT_TTL_MS) {
    return { status: 'ok', snapshot: stored };
  }
  if (meta.mutationSeq !== sequence) return { status: 'changed' };
  if (interviewCount(ws.sql, studyId) > EXPORT_MAX_INTERVIEWS || explorationCount(ws.sql, studyId) > 500) return { status: 'unavailable' };
  const snapshot = captureSnapshot(ws.sql, sequence, studyId);
  storeSnapshot(ws.storage, snapshot);
  return { status: 'ok', snapshot };
}

// ---------- Captured-row checks ----------

type LiveInterview = { bytes: number };

/**
 * The captured interview's current row, or null when it no longer
 * reproduces the captured state (deleted, replaced, or a captured complete
 * analysis no longer at its generation).
 */
function liveInterview(sql: SqlStorage, captured: CapturedInterview): LiveInterview | null {
  const rows = sql
    .exec<{ fingerprint: string; created_at: number; bytes: number }>(
      `SELECT fingerprint, created_at, length(CAST(record_json AS BLOB)) AS bytes FROM interviews WHERE id = ?`,
      captured.id,
    )
    .toArray();
  if (rows.length !== 1 || rows[0].fingerprint !== captured.fingerprint || rows[0].created_at !== captured.createdAt) return null;
  let bytes = rows[0].bytes;
  if (captured.analysis?.status === 'complete') {
    const analysis = sql
      .exec<{ status: string; current_generation: number; bytes: number | null }>(
        `SELECT status, current_generation,
                length(CAST(synthesis_json AS BLOB)) + length(CAST(provenance_json AS BLOB)) AS bytes
           FROM analysis WHERE interview_id = ?`,
        captured.id,
      )
      .toArray();
    if (analysis.length !== 1 || analysis[0].status !== 'complete' || analysis[0].current_generation !== captured.analysis.generation) {
      return null;
    }
    bytes += analysis[0].bytes ?? 0;
  }
  return { bytes };
}

/** The captured aggregate's current text, or null when it was replaced or removed. */
function liveAggregate(sql: SqlStorage, captured: CapturedAggregate): string | null {
  const stored = readAggregateRow(sql, captured.studyId);
  return stored !== null && sha256Hex(stored) === captured.sha256 ? stored : null;
}

function capturedRow(sql: SqlStorage, captured: CapturedInterview): AnalysisRow | null {
  const state = captured.analysis;
  if (!state) return null;
  let synthesisJson: string | null = null;
  let provenanceJson: string | null = null;
  if (state.status === 'complete') {
    const current = sql
      .exec<{ synthesis_json: string | null; provenance_json: string | null }>(
        `SELECT synthesis_json, provenance_json FROM analysis WHERE interview_id = ?`,
        captured.id,
      )
      .one();
    synthesisJson = current.synthesis_json;
    provenanceJson = current.provenance_json;
  }
  return {
    interview_id: captured.id,
    status: state.status,
    current_generation: state.generation,
    attempts: state.attempts,
    last_attempt_at: state.lastAttemptAt,
    failure_kind: state.failureKind,
    recovery_required: state.recoveryRequired,
    study_revision: state.studyRevision,
    synthesis_json: synthesisJson,
    provenance_json: provenanceJson,
    updated_at: state.lastAttemptAt,
  };
}

function afterInterviews(snapshot: ExportSnapshot): string | null {
  return snapshot.aggregates.length > 0 ? JSON.stringify(['a', 0]) : afterAggregates(snapshot);
}

function afterAggregates(snapshot: ExportSnapshot): string | null {
  return snapshot.explorations.length > 0 ? JSON.stringify(['e', 0]) : null;
}

// ---------- Pages ----------

function readInterviewPage(
  sql: SqlStorage,
  snapshot: ExportSnapshot,
  start: number,
  pageSize: number,
  maxPageBytes: number,
): Rpc.ExportPageOutcome {
  const chosen: CapturedInterview[] = [];
  let budget = 0;
  // Sizes first, so a page never materializes more than its byte budget.
  for (const captured of snapshot.interviews.slice(start, start + pageSize)) {
    const live = liveInterview(sql, captured);
    if (!live) return { status: 'changed' };
    const cost = live.bytes + PROJECTION_OVERHEAD_BYTES;
    if (chosen.length > 0 && budget + cost > maxPageBytes) break;
    chosen.push(captured);
    budget += cost;
  }
  if (chosen.length === 0) return { status: 'ok', interviews: [], aggregates: [], nextCursor: afterInterviews(snapshot) };
  const interviews: StoredInterview[] = chosen.map((captured) => {
    const record = sql
      .exec<{ record_json: string }>(`SELECT record_json FROM interviews WHERE id = ?`, captured.id)
      .one().record_json;
    return projectInterview(record, captured.id, capturedRow(sql, captured));
  });
  const last = chosen[chosen.length - 1];
  const nextCursor = start + chosen.length < snapshot.interviews.length
    ? JSON.stringify(['i', last.createdAt, last.id])
    : afterInterviews(snapshot);
  return { status: 'ok', interviews, aggregates: [], nextCursor };
}

function readAggregatePage(
  sql: SqlStorage,
  snapshot: ExportSnapshot,
  position: number,
  pageSize: number,
  maxPageBytes: number,
): Rpc.ExportPageOutcome {
  const slots = snapshot.aggregates;
  const aggregates: StoredAggregateSynthesis[] = [];
  let budget = 0;
  let next = position;
  while (next < slots.length && next - position < pageSize) {
    const cost = slots[next].bytes + PROJECTION_OVERHEAD_BYTES;
    if (next > position && budget + cost > maxPageBytes) break;
    budget += cost;
    const stored = liveAggregate(sql, slots[next]);
    if (stored === null) return { status: 'changed' };
    const decoded = decodeAggregateJson(stored, slots[next].studyId);
    if (!decoded) throw new CorruptRecordError('record');
    aggregates.push(decoded);
    next += 1;
  }
  return {
    status: 'ok',
    interviews: [],
    aggregates,
    nextCursor: next < slots.length ? JSON.stringify(['a', next]) : afterAggregates(snapshot),
  };
}

// ---------- RPCs ----------

function liveExploration(sql: SqlStorage, captured: ExportSnapshot['explorations'][number]): string | null {
  const row = sql.exec<{ study_id: string; record_json: string }>(`SELECT study_id, record_json FROM exploration_answers WHERE id = ?`, captured.id).toArray()[0];
  return row && row.study_id === captured.studyId && sha256Hex(row.record_json) === captured.sha256 ? row.record_json : null;
}

function readExplorationPage(sql: SqlStorage, snapshot: ExportSnapshot, position: number, pageSize: number, maxPageBytes: number): Rpc.ExportPageOutcome {
  const explorations: ExplorationAnswer[] = [];
  let bytes = 0;
  let next = position;
  for (const captured of snapshot.explorations.slice(position, position + pageSize)) {
    if (explorations.length > 0 && bytes + captured.bytes + PROJECTION_OVERHEAD_BYTES > maxPageBytes) break;
    const raw = liveExploration(sql, captured);
    if (raw === null) return { status: 'changed' };
    const decoded: unknown = JSON.parse(raw);
    if (!isExplorationAnswer(decoded)) return { status: 'unavailable' };
    explorations.push(decoded);
    bytes += captured.bytes + PROJECTION_OVERHEAD_BYTES;
    next += 1;
  }
  return { status: 'ok', interviews: [], aggregates: [], explorations,
    nextCursor: next < snapshot.explorations.length ? JSON.stringify(['e', next]) : null };
}

export async function beginExport(ws: WorkspaceContext, input: Rpc.BeginExportInput): Promise<Rpc.BeginExportOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'unavailable' };
    if (!isBoundedInteger(input?.maximum, 1, EXPORT_MAX_INTERVIEWS) || !validScope(input.studyId)) return { status: 'unavailable' };
    const count = interviewCount(ws.sql, input.studyId);
    const notebooks = explorationCount(ws.sql, input.studyId);
    if (count === 0 && notebooks === 0) return { status: 'empty' };
    if (count > input.maximum) return { status: 'too-large', count, maximum: input.maximum };
    if (notebooks > 500) return { status: 'too-large', count: notebooks, maximum: 500 };
    const sequence = checked.meta.mutationSeq;
    const snapshot = captureSnapshot(ws.sql, sequence, input.studyId);
    storeSnapshot(ws.storage, snapshot);
    return { status: 'ok', sequence, count, studyIds: [...new Set([
      ...snapshot.aggregates.map(aggregate => aggregate.studyId), ...snapshot.explorations.map(answer => answer.studyId),
    ])] };
  } catch {
    return { status: 'unavailable' };
  }
}

export async function readExportPage(ws: WorkspaceContext, input: Rpc.ExportPageInput): Promise<Rpc.ExportPageOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'unavailable' };
    if (
      !isBoundedInteger(input?.sequence, 0, Number.MAX_SAFE_INTEGER)
      || !isBoundedInteger(input.pageSize, 1, EXPORT_MAX_PAGE_SIZE)
      || !isBoundedInteger(input.maxPageBytes, 1, EXPORT_MAX_PAGE_BYTES)
      || !validScope(input.studyId)
    ) {
      return { status: 'unavailable' };
    }
    const cursor = parseCursor(input.cursor);
    if (cursor === 'invalid') return { status: 'unavailable' };
    const loaded = loadSnapshot(ws, checked.meta, input.sequence, input.studyId);
    if (loaded.status !== 'ok') return loaded;
    const { snapshot } = loaded;
    if (cursor?.phase === 'aggregates') {
      if (cursor.position > snapshot.aggregates.length) return { status: 'unavailable' };
      return readAggregatePage(ws.sql, snapshot, cursor.position, input.pageSize, input.maxPageBytes);
    }
    if (cursor?.phase === 'explorations') {
      if (cursor.position > snapshot.explorations.length) return { status: 'unavailable' };
      return readExplorationPage(ws.sql, snapshot, cursor.position, input.pageSize, input.maxPageBytes);
    }
    let start = 0;
    if (cursor) {
      const index = snapshot.interviews.findIndex((captured) => captured.id === cursor.id && captured.createdAt === cursor.createdAt);
      if (index < 0) return { status: 'unavailable' };
      start = index + 1;
    }
    return readInterviewPage(ws.sql, snapshot, start, input.pageSize, input.maxPageBytes);
  } catch (error) {
    if (error instanceof CorruptRecordError) logCorrupt();
    return { status: 'unavailable' };
  }
}

/**
 * The final check before the archive is finalized: every captured interview
 * and aggregate must still reproduce the captured state.
 */
export async function verifyExportSequence(ws: WorkspaceContext, input: Rpc.ExportSequenceInput): Promise<Rpc.ExportSequenceOutcome> {
  try {
    const checked = gate(ws, 'read');
    if (!checked.ok) return { status: 'unavailable' };
    if (!isBoundedInteger(input?.sequence, 0, Number.MAX_SAFE_INTEGER) || !validScope(input.studyId)) return { status: 'unavailable' };
    const loaded = loadSnapshot(ws, checked.meta, input.sequence, input.studyId);
    if (loaded.status !== 'ok') return loaded;
    const { snapshot } = loaded;
    if (snapshot.interviews.some((captured) => liveInterview(ws.sql, captured) === null)) return { status: 'changed' };
    if (snapshot.aggregates.some((captured) => liveAggregate(ws.sql, captured) === null)) return { status: 'changed' };
    if (snapshot.explorations.some(captured => liveExploration(ws.sql, captured) === null)) return { status: 'changed' };
    return { status: 'unchanged' };
  } catch {
    return { status: 'unavailable' };
  }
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
      return { provider: parsed.provider as ModelChoice['provider'], model: parsed.model };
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
      interview_id: string;
      passage_id: string | null;
      text: string | null;
      code_id: string | null;
      code_proposed: string | null;
      span_turn: number | null;
      live_text: string | null;
    }>(
      `SELECT s.interview_id, s.passage_id, s.text, s.code_id, s.code_proposed, p.span_turn, p.text AS live_text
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
  return {
    reading,
    sources,
    passages,
    specRevision: row.spec_revision ?? fallbackRevision,
    ...(model ? { model } : {}),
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

export const readExportStudy: ResearcherStep<'readExportStudy'> = (ws, _grant, input) => {
  if (!STUDY_ID.test(input.studyId)) return { status: 'invalid' };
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
  if (!found) return { status: 'not-found' };

  const { sql } = ws;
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
      people,
    };
  }

  const startCursor: Methods.ReadExportStudySectionCursor = input.cursor ?? {
    revisionAfter: 0,
    crossCaseOffset: 0,
    decisionOffset: 0,
    memoOffset: 0,
    explorationOffset: 0,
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
    for (const row of sql.exec<{ id: string; study_id: string; record_json: string }>(
      `SELECT id, study_id, record_json
         FROM exploration_answers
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
      try {
        const decoded: unknown = JSON.parse(row.record_json);
        if (isExplorationAnswer(decoded) && decoded.id === row.id && decoded.studyId === row.study_id) {
          explorations.push(decoded);
          usedBytes += rowBytes;
          madeProgress = true;
        }
      } catch {
        logCorrupt();
      }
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

  if (row.session_digest !== null) {
    acceptedAt = row.accepted_at ?? null;
    if (row.session_revision === null || row.session_language === null) {
      transcript = { kind: 'unreadable' };
      turnOffset = Number.MAX_SAFE_INTEGER;
    } else {
      const turns: ExportTurn[] = [];
      if (turnOffset < Number.MAX_SAFE_INTEGER) {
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
          const turnBytes = utf8Bytes(turnRow.text) + (turnRow.reply_json ? utf8Bytes(turnRow.reply_json) : 0) + 128;
          if (madeProgress && usedBytes + turnBytes > byteBudget) {
            stopped = true;
            exhaustedTurns = false;
            break;
          }
          turns.push(exportTurnOfRow(turnRow));
          usedBytes += turnBytes;
          madeProgress = true;
          turnOffset += 1;
        }
        if (exhaustedTurns) turnOffset = Number.MAX_SAFE_INTEGER;
      }
      transcript = {
        kind: 'turns',
        revision: row.session_revision,
        language: row.session_language as Extract<Methods.Transcript, { kind: 'turns' }>['language'],
        turns,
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
      completedAt: row.completed_at,
    },
    acceptedAt,
    transcript,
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
  if (!readStudyWithCurrent(ws, input.studyId)) return { status: 'not-found' };

  if (input.expectedSnapshot !== undefined) {
    const currentSnapshot = computeStudyExportSnapshot(ws, input.studyId);
    if (currentSnapshot !== input.expectedSnapshot) return { status: 'changed' };
  }

  const { sql } = ws;

  if (input.partCursor !== undefined) {
    const row = sql
      .exec<ExportInterviewRow>(
        `SELECT i.id, i.study_id, i.number, i.completed_at, i.session_digest, i.ending,
                s.accepted_at, s.revision AS session_revision, s.language AS session_language
           FROM interviews i
           LEFT JOIN sessions s ON s.id_digest = i.session_digest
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
              s.accepted_at, s.revision AS session_revision, s.language AS session_language
         FROM interviews i
         LEFT JOIN sessions s ON s.id_digest = i.session_digest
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
