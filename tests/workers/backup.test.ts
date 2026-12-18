// Operational backup export/import and restore activation in the real
// WorkspaceStore (Schema 8 / Backup Format 8, plus legacy Format 1..7 conversion).
import { createHash } from 'node:crypto';
import { MAX_RECORDING_OFFSET_MS } from '../../src/lib/import/timestamps';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import {
  BACKUP_FAMILIES,
  BACKUP_FAMILY_NAMES,
  BACKUP_FORMAT_VERSION,
  BackupWriter,
  chunkChecksum,
  encodeBackupRecord,
  importManifestOf,
  validateBackupLines,
  type BackupChunkRecord,
  type BackupManifest,
  type BackupRecord,
} from '../../src/lib/backup/format';
import { BACKUP_MAX_PAGE_BYTES, danglingReferences } from '../../cloudflare/workspace/operator';
import { CURRENT_SCHEMA_VERSION } from '../../cloudflare/workspace/schema';
import { MAX_ROW_BYTES } from '../../cloudflare/workspace/studies';
import { utf8Bytes } from '../../src/lib/byteSize';
import { testEnv, workspaceStub } from './helpers';
import { makeProtocol } from '../fixtures/protocol';

const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const OLD_EPOCH = `ep_${'0'.repeat(31)}e`;
const PAST = NOW - 30 * DAY;
const FUTURE = NOW + 30 * DAY;
const CONTENT_MARKER = 'synthetic-participant-speech-b7e2';
const OWNER_ACTOR = { kind: 'person', email: 'owner@example.edu' } as const;

type Sql = SqlStorage;
type Row = Record<string, string | number | null>;

async function withSql<T>(run: (sql: Sql) => T): Promise<T> {
  return runInDurableObject(workspaceStub(), (_instance, state) => run(state.storage.sql));
}

function familyRows(sql: Sql): Record<string, Row[]> {
  const out: Record<string, Row[]> = {};
  for (const family of BACKUP_FAMILIES) {
    out[family.name] = sql
      .exec<Row>(`SELECT ${family.columns.map((column) => column.name).join(', ')} FROM ${family.name} ORDER BY ${family.key.join(', ')}`)
      .toArray();
  }
  return out;
}

function insert(sql: Sql, table: string, row: Row): void {
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...columns.map((column) => row[column]));
}

function interviewRecord(id: string, studyId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id, studyId, studyName: 'Étude — 研究', participantProfile: { id: `p-${id}`, fields: [], rawContext: '', timestamp: NOW },
    transcript: [{ id: 'm-1', role: 'user', content: CONTENT_MARKER, timestamp: NOW }], synthesis: null,
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    createdAt: NOW, completedAt: NOW + 1_000, status: 'completed', ...extra,
  });
}

/** A representative Schema 6 workspace: converted 5.x records + native 6.0 records across every family. */
function seedSource(sql: Sql): void {
  const project = '00000000-0000-4000-8000-000000000001';
  insert(sql, 'projects', { id: project, name: 'Synthetic project 研究', created_at: NOW, updated_at: NOW });
  insert(sql, 'people', { id: 'person-1', email: OWNER_ACTOR.email, name: 'Owner 研究', installation_owner: 1, created_at: NOW });
  insert(sql, 'people', { id: 'person-2', email: 'editor@example.edu', name: null, installation_owner: 0, created_at: NOW });
  insert(sql, 'project_members', { project_id: project, person_id: 'person-1', role: 'owner' });
  insert(sql, 'project_members', { project_id: project, person_id: 'person-2', role: 'write' });

  const frozen = JSON.stringify({ inputSchemaVersion: 1, studyConfig: { id: 's-1' }, studyRevision: 2, requestedProvider: 'openai', requestedModel: 'gpt-fixture' });
  for (const id of ['s-1', 's-2']) {
    insert(sql, 'studies', {
      id,
      revision: 2,
      created_at: NOW - DAY,
      updated_at: NOW,
      sample_fixture: 0,
      project_id: project,
      collecting: 'open',
      next_interview_number: id === 's-1' ? 3 : 2,
    });
    insert(sql, 'study_revisions', {
      study_id: id,
      revision: 2,
      created_at: NOW,
      created_by: null,
      protocol_json: JSON.stringify(makeProtocol({ name: `Étude ${id} — 研究 🙂` })),
    });
  }
  insert(sql, 'participant_links', { id: '1'.repeat(64), study_id: 's-1', study_revision: 2, created_at: NOW - 2 * DAY, expires_at: PAST, revoked_at: null, label: 'Link made 2 Dec 2026' });
  insert(sql, 'participant_links', { id: '2'.repeat(64), study_id: 's-1', study_revision: 1, created_at: NOW - 2 * DAY, expires_at: FUTURE, revoked_at: NOW - DAY, label: 'Ancien lien — 研究' });
  insert(sql, 'participant_links', { id: '3'.repeat(64), study_id: 's-2', study_revision: 2, created_at: NOW, expires_at: null, revoked_at: null, label: 'Lien 3' });

  insert(sql, 'interviews', {
    id: 'iv-1', study_id: 's-1', record_json: interviewRecord('iv-1', 's-1', { studyRevision: 2 }), fingerprint: 'a'.repeat(64),
    created_at: NOW, completed_at: NOW + 1_000, participant_session_id: 'sess-1', link_id: '1'.repeat(64), sample_fixture: 0,
    study_revision: 2, number: 1, session_digest: null, ending: null,
  });
  insert(sql, 'interviews', {
    id: 'iv-2', study_id: 's-1', record_json: interviewRecord('iv-2', 's-1', { studyRevision: 2 }), fingerprint: 'b'.repeat(64),
    created_at: NOW + 1, completed_at: NOW + 1_001, participant_session_id: null, link_id: null, sample_fixture: 0,
    study_revision: 2, number: 2, session_digest: null, ending: null,
  });
  insert(sql, 'interviews', {
    id: 'iv-3', study_id: 's-2',
    record_json: interviewRecord('iv-3', 's-2', { synthesis: { statedPreferences: [], revealedPreferences: [], themes: [], contradictions: [], keyInsights: [], bottomLine: 'legacy' } }),
    fingerprint: 'c'.repeat(64), created_at: NOW + 2, completed_at: NOW + 1_002, participant_session_id: null, link_id: null,
    sample_fixture: 0, study_revision: null, number: 1, session_digest: null, ending: null,
  });
  insert(sql, 'analysis', {
    interview_id: 'iv-1', status: 'complete', current_generation: 1, attempts: 1, last_attempt_at: NOW, failure_kind: null,
    recovery_required: 0, study_revision: 2,
    synthesis_json: '{"statedPreferences":[],"revealedPreferences":[],"themes":[],"contradictions":[],"keyInsights":["ü"],"bottomLine":"done"}',
    provenance_json: '{"aiProvider":"openai","aiModel":"gpt-fixture-2026","requestedAiModel":"gpt-fixture"}', updated_at: NOW,
  });
  insert(sql, 'analysis', {
    interview_id: 'iv-2', status: 'pending', current_generation: 1, attempts: 0, last_attempt_at: NOW, failure_kind: null,
    recovery_required: 0, study_revision: null, synthesis_json: null, provenance_json: null, updated_at: NOW,
  });
  const job = { input_json: frozen, requested_provider: 'openai', requested_model: 'gpt-fixture', allocated_at: NOW, updated_at: NOW, recovery_epoch: OLD_EPOCH, generation: 1 };
  insert(sql, 'analysis_jobs', {
    ...job, job_id: '00000000-0000-4000-8000-000000000001', interview_id: 'iv-1', state: 'complete', dispatch_state: 'none',
    dispatch_attempts: 1, next_due_at: null, claim_nonce: 'n-1', claimed_at: NOW, claim_expires_at: NOW + 180_000, started_at: NOW,
    terminal_at: NOW, failure_kind: null, terminal_receipt_json: '{"claimNonce":"n-1","state":"complete","at":1}',
  });
  insert(sql, 'analysis_jobs', {
    ...job, job_id: '00000000-0000-4000-8000-000000000002', interview_id: 'iv-2', state: 'pending', dispatch_state: 'sent',
    dispatch_attempts: 2, next_due_at: PAST, claim_nonce: null, claimed_at: null, claim_expires_at: null, started_at: null,
    terminal_at: null, failure_kind: null, terminal_receipt_json: null,
  });
  insert(sql, 'aggregates', {
    study_id: 's-1',
    aggregate_json: JSON.stringify({
      studyId: 's-1', studyRevision: 2, interviewIds: ['iv-1'], interviewCount: 1, aiProvider: 'openai', aiModel: 'gpt-fixture',
      commonThemes: [], divergentViews: [], keyFindings: [], researchImplications: [], bottomLine: '研究', generatedAt: NOW, savedAt: NOW,
    }),
    saved_at: NOW,
  });
  insert(sql, 'idempotency_receipts', { operation_family: 'study-create', key_digest: 'f'.repeat(64), fingerprint: '0'.repeat(64), target_id: 's-1', disposition: 'created', result_json: '{}', created_at: NOW, expires_at: FUTURE });
  insert(sql, 'idempotency_receipts', { operation_family: 'analysis-retry', key_digest: '9'.repeat(64), fingerprint: '8'.repeat(64), target_id: null, disposition: 'deleted', result_json: null, created_at: PAST, expires_at: PAST + 7 * DAY });
  insert(sql, 'budget_windows', { scope_key: '7'.repeat(64), count: 3, window_seconds: 3600, expires_at: FUTURE });
  for (const member of ['m-1', 'm-2', 'm-3']) insert(sql, 'budget_members', { plan_key: 'plan-a', member, expires_at: FUTURE });
  insert(sql, 'deletion_fences', { kind: 'study', target_id: 's-deleted', deleted_at: NOW - DAY, expires_at: FUTURE, sample_fixture: 0 });

  const notebook = {
    id: 'answer-backup', studyId: 's-1', question: 'Which synthetic pattern is supported?',
    scope: {
      studyId: 's-1', selection: {}, sources: [{ interviewId: 'iv-1', studyRevision: 2, contentHash: '1'.repeat(64) }],
      totalSaved: 2, selectedCount: 1, excludedCount: 1, unknownProfileCount: 0, pendingAnalysisCount: 0, sourceFingerprint: '2'.repeat(64),
    },
    status: 'complete', createdAt: NOW, updatedAt: NOW, requestFingerprint: '3'.repeat(64), promptVersion: 1,
    result: {
      answer: 'Synthetic interpretation.',
      findings: [{
        heading: 'Synthetic finding', interpretation: 'A test-only interpretation.',
        supporting: [{ interviewId: 'iv-1', turnIndex: 1, quote: CONTENT_MARKER }], challenging: [], uncertain: [],
      }],
      limitations: ['Synthetic fixture.'],
    },
    execution: { provider: 'openai', requestedModel: 'gpt-fixture', model: 'gpt-fixture-2026' },
  };
  insert(sql, 'exploration_answers', {
    id: notebook.id, study_id: notebook.studyId, record_json: JSON.stringify(notebook),
    request_fingerprint: notebook.requestFingerprint, created_at: NOW, updated_at: NOW, status: notebook.status,
  });

  // Native 6.0 study and descendants.
  insert(sql, 'studies', {
    id: 's-3', revision: 1, created_at: NOW, updated_at: NOW, sample_fixture: 0,
    project_id: project, collecting: 'paused', next_interview_number: 2,
  });
  insert(sql, 'study_revisions', {
    study_id: 's-3', revision: 1, created_at: NOW, created_by: 'person-1',
    protocol_json: JSON.stringify(makeProtocol({ name: 'Étude 6 — 研究' })),
  });
  insert(sql, 'participant_links', { id: '4'.repeat(64), study_id: 's-3', study_revision: null, created_at: NOW, expires_at: null, revoked_at: null, label: 'Printemps' });
  const session = '6'.repeat(64);
  insert(sql, 'sessions', {
    id_digest: session, study_id: 's-3', link_id: '4'.repeat(64), revision: 1, language: 'fr', accepted_at: NOW,
    last_turn_at: NOW + 2, ends_by: FUTURE, ended_at: NOW + 3, ended_how: 'concluded',
  });
  insert(sql, 'turns', {
    session_digest: session, seq: 1, at: NOW + 1, role: 'interviewer', text: 'Bonjour 🙂', message_id: null,
    reply_json: '{"covered":[],"concludes":false}',
  });
  insert(sql, 'turns', { session_digest: session, seq: 2, at: NOW + 2, role: 'participant', text: CONTENT_MARKER, message_id: 'msg-1', reply_json: null });
  insert(sql, 'turn_attempts', { session_digest: session, for_seq: 0, attempt: 1, claimed_at: NOW, outcome: 'replied', request_id: null });
  insert(sql, 'turn_attempts', { session_digest: session, for_seq: 2, attempt: 2, claimed_at: NOW + 2, outcome: 'failed', request_id: 'ask-again-1' });
  insert(sql, 'interviews', {
    id: 'iv-4', study_id: 's-3', record_json: null, fingerprint: null, created_at: NOW, completed_at: NOW + 3,
    participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null, number: 1, session_digest: session, ending: 'concluded',
  });
  const run = {
    study_id: 's-3', spec_revision: 1, model_json: '{"provider":"openai","model":"gpt-fixture"}', recovery_epoch: OLD_EPOCH,
    allocated_at: NOW, updated_at: NOW, dispatch_attempts: 1, next_due_at: null, claim_nonce: 'n-r', claimed_at: NOW,
    claim_expires_at: NOW + 180_000, started_at: NOW, terminal_at: NOW, failure_kind: null, terminal_receipt_json: null,
  };
  insert(sql, 'analysis_runs', { ...run, id: 'run-1', kind: 'reading', interview_id: 'iv-4', generation: 1, collection_revision: 1, state: 'complete', dispatch_state: 'none' });
  insert(sql, 'analysis_runs', { ...run, id: 'run-2', kind: 'crossCase', interview_id: null, generation: null, collection_revision: null, state: 'complete', dispatch_state: 'none' });
  insert(sql, 'run_sources', { run_id: 'run-1', ord: 0, interview_id: 'iv-4', passage_id: null, text: null, code_id: null, code_proposed: null });
  insert(sql, 'readings', { id: 'reading-1', interview_id: 'iv-4', run_id: 'run-1', summary: 'Résumé.' });
  insert(sql, 'passages', {
    id: 'passage-1', interview_id: 'iv-4', reading_id: 'reading-1', added_by: null, span_turn: null, span_start: null,
    span_end: null, text: 'quote not found', code_id: null, code_proposed: 'Météo', model_reason: 'Why.',
  });
  insert(sql, 'passages', {
    id: 'passage-2', interview_id: 'iv-4', reading_id: null, added_by: 'person-2', span_turn: 2, span_start: 0,
    span_end: 9, text: CONTENT_MARKER.slice(0, 9), code_id: 'code-1', code_proposed: null, model_reason: null,
  });
  insert(sql, 'run_sources', { run_id: 'run-2', ord: 0, interview_id: 'iv-4', passage_id: 'passage-2', text: CONTENT_MARKER.slice(0, 9), code_id: 'code-1', code_proposed: null });
  insert(sql, 'run_sources', { run_id: 'run-2', ord: 1, interview_id: 'iv-4', passage_id: null, text: null, code_id: null, code_proposed: null });
  insert(sql, 'cross_case_readings', { id: 'cross-1', study_id: 's-3', run_id: 'run-2', reading_json: '{"patterns":[],"divergences":[],"limitations":[]}' });
  insert(sql, 'researcher_decisions', {
    target_key: '["passage","passage-1"]', target_json: '{"kind":"passage","passageId":"passage-1"}',
    change_json: '{"kind":"exclude"}', version: 2, author_id: 'person-2', at: NOW,
  });
  insert(sql, 'memos', {
    id: 'memo-1', study_id: 's-3', target_key: '["study"]', target_json: '{"kind":"study"}', author_id: 'person-2', at: NOW,
    edited_at: null, text: 'Une note — 研究',
  });
  sql.exec(`UPDATE workspace_meta SET activated_epoch = ?, maintenance_state = 'frozen', maintenance_version = 5, mutation_seq = 12`, OLD_EPOCH);
}

type BackupPage = { status: string; watermark?: { maintenanceVersion: number; mutationSeq: number }; rows?: Row[]; nextCursor?: string | null; schemaVersion?: number; workspaceId?: string };

async function exportBackup(pageSize: number): Promise<{ lines: string[]; records: BackupRecord[] }> {
  const stub = workspaceStub();
  let writer: BackupWriter | null = null;
  let watermark: { maintenanceVersion: number; mutationSeq: number } | null = null;
  const records: BackupRecord[] = [];
  for (const family of BACKUP_FAMILY_NAMES) {
    let cursor: string | null = null;
    do {
      const page = await stub.exportBackupPage({ watermark, family, cursor, pageSize }) as BackupPage;
      if (page.status !== 'ok') throw new Error(`backup page ${page.status}`);
      watermark = page.watermark!;
      writer ??= new BackupWriter({ schemaVersion: page.schemaVersion!, sourceWorkspaceId: page.workspaceId!, exportedAt: NOW, watermark });
      if (page.rows!.length > 0) records.push(await writer.chunk(family, page.rows!, page.watermark!));
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
  }
  const { manifest, trailer } = await writer!.finish();
  records.push(manifest, trailer);
  return { records, lines: records.map(encodeBackupRecord) };
}

function chunksOf(records: BackupRecord[]): BackupChunkRecord[] {
  return records.filter((record): record is BackupChunkRecord => record.kind === 'chunk');
}

function manifestOf(records: BackupRecord[]): BackupManifest {
  const found = records.find((record) => record.kind === 'manifest');
  if (!found || found.kind !== 'manifest') throw new Error('no manifest');
  return found.manifest;
}

async function importChunk(manifest: BackupManifest, chunk: BackupChunkRecord | null, finalize = false) {
  return workspaceStub().importBackupChunk({
    manifest: importManifestOf(manifest),
    chunk: chunk ? { family: chunk.family, index: chunk.index, sha256: chunk.sha256, rows: chunk.rows } : null,
    finalize,
    now: Date.now(),
  });
}

async function metaRow() {
  return withSql((sql) => sql.exec<Row>(`SELECT * FROM workspace_meta`).one());
}

async function transition(from: string, to: string) {
  const meta = await metaRow();
  return workspaceStub().transitionMaintenance({
    expectedState: from as 'open', expectedVersion: meta.maintenance_version as number, nextState: to as 'open', now: Date.now(),
  });
}

let sourceRows: Record<string, Row[]>;
let backup: { lines: string[]; records: BackupRecord[] };
const queueSends: unknown[] = [];

beforeAll(() => {
  vi.spyOn(testEnv.ANALYSIS_QUEUE, 'send').mockImplementation(async (body: unknown) => {
    queueSends.push(body);
    return { metadata: {} } as QueueSendResponse;
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('network is not available to backup tests');
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('operational backup export', () => {
  it('the closed family list covers every authoritative table and column of the live schema', async () => {
    const schema = await withSql((sql) => {
      const tables = sql
        .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
        .toArray()
        .map((row) => row.name)
        .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('_cf_') && !name.startsWith('__cf_'));
      const columns: Record<string, Array<{ name: string; type: string; required: number; pk: number }>> = {};
      for (const table of tables) {
        columns[table] = sql.exec<{ name: string; type: string; required: number; pk: number }>(
          `SELECT name, type, "notnull" AS required, pk FROM pragma_table_info(?) ORDER BY cid`, table,
        ).toArray();
      }
      return { tables, columns };
    });
    const perObject = new Set(['operator_audit', 'schema_migrations', 'schema_migration_progress']);
    expect(schema.tables.filter((table) => !perObject.has(table)).sort())
      .toEqual([...BACKUP_FAMILY_NAMES].sort());
    for (const family of BACKUP_FAMILIES) {
      const live = schema.columns[family.name];
      expect(live.map((column) => column.name), family.name).toEqual(family.columns.map((column) => column.name));
      for (const column of family.columns) {
        const actual = live.find((candidate) => candidate.name === column.name)!;
        expect(actual.type.toLowerCase(), `${family.name}.${column.name}`).toBe(column.type);
        const nullable = actual.required === 0 && actual.pk === 0;
        expect(nullable, `${family.name}.${column.name}`).toBe(column.nullable);
      }
      expect(live.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => column.name)).toEqual([...family.key]);
    }
  });

  it('backup export is refused while the workspace is open or draining', async () => {
    const stub = workspaceStub();
    expect(await stub.exportBackupPage({ watermark: null, family: 'studies', cursor: null, pageSize: 10 })).toEqual({ status: 'not-frozen' });
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = 'draining'`));
    expect(await stub.exportBackupPage({ watermark: null, family: 'studies', cursor: null, pageSize: 10 })).toEqual({ status: 'not-frozen' });
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET maintenance_state = 'open'`));
  });

  it('a frozen workspace exports every family in bounded pages under one watermark, preserving JSON types and absolute expiries', async () => {
    await withSql(seedSource);
    expect(await withSql(danglingReferences)).toEqual({});
    sourceRows = await withSql(familyRows);
    expect(await workspaceStub().readExportStudy({ actor: OWNER_ACTOR, studyId: 's-3' })).toMatchObject({ status: 'found' });
    backup = await exportBackup(2);
    const validation = await validateBackupLines(backup.lines);
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') return;
    for (const family of BACKUP_FAMILY_NAMES) {
      expect(validation.counts[family], family).toBe(sourceRows[family].length);
    }
    expect(validation.manifest).toMatchObject({
      formatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceWorkspaceId: testEnv.WORKSPACE_ID,
      watermark: { maintenanceVersion: 5, mutationSeq: 12 },
    });
    expect(manifestOf(backup.records).families.find((family) => family.name === 'budget_members')!.chunks).toHaveLength(2);
    const links = chunksOf(backup.records).filter((chunk) => chunk.family === 'participant_links').flatMap((chunk) => chunk.rows);
    expect(links.map((row) => row.expires_at)).toEqual([PAST, FUTURE, null, null]);
    const text = backup.lines.join('\n');
    expect(text).not.toMatch(/PARTICIPANT_TOKEN_SECRET|OPERATOR_TOKEN|sk-synthetic|synthetic-participant-secret|synthetic-rate-limit-salt/);
  });

  it('a watermark change between pages is detected (mutation sequence or maintenance version)', async () => {
    const stub = workspaceStub();
    const first = await stub.exportBackupPage({ watermark: null, family: 'studies', cursor: null, pageSize: 1 }) as BackupPage;
    expect(first).toMatchObject({ status: 'ok', watermark: { maintenanceVersion: 5, mutationSeq: 12 } });
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET mutation_seq = mutation_seq + 1`));
    expect(await stub.exportBackupPage({ watermark: first.watermark!, family: 'studies', cursor: first.nextCursor!, pageSize: 1 }))
      .toEqual({ status: 'watermark-changed' });
    await withSql((sql) => sql.exec(`UPDATE workspace_meta SET mutation_seq = 12`));

    expect(await transition('frozen', 'recovery')).toMatchObject({ status: 'transitioned', state: 'recovery', version: 6 });
    expect(await stub.exportBackupPage({ watermark: first.watermark!, family: 'studies', cursor: first.nextCursor!, pageSize: 1 }))
      .toEqual({ status: 'watermark-changed' });
    expect(await stub.exportBackupPage({ watermark: null, family: 'studies', cursor: null, pageSize: 1 }))
      .toMatchObject({ status: 'ok', watermark: { maintenanceVersion: 6, mutationSeq: 12 } });
  });
});

describe('operational backup import', () => {
  it('import refuses a populated workspace and a workspace outside recovery', async () => {
    const manifest = manifestOf(backup.records);
    const meta = chunksOf(backup.records)[0];
    expect(await importChunk(manifest, meta)).toEqual({ status: 'not-empty' });

    await reset();
    expect(await workspaceStub().readiness()).toEqual({ status: 'ready', maintenance: 'open' });
    expect(await importChunk(manifest, meta)).toEqual({ status: 'not-recovery' });
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned', state: 'recovery' });
  });

  it('import rejects out-of-order, corrupt and malformed chunks with counts and an error class only', async () => {
    const manifest = manifestOf(backup.records);
    const chunks = chunksOf(backup.records);
    const studies = chunks.find((chunk) => chunk.family === 'studies')!;
    expect(await importChunk(manifest, studies)).toEqual({ status: 'rejected', errorClass: 'family-order' });

    expect(await importChunk(manifest, chunks[0])).toEqual({ status: 'accepted', family: 'workspace_meta', index: 0, duplicate: false });
    expect(await importChunk(manifest, chunks[0])).toEqual({ status: 'accepted', family: 'workspace_meta', index: 0, duplicate: true });

    const tampered = { ...studies, rows: studies.rows.map((row, index) => (index === 0 ? { ...row, revision: 3 } : row)) };
    const corrupt = await importChunk(manifest, tampered);
    expect(corrupt).toEqual({ status: 'rejected', errorClass: 'checksum-mismatch', counts: { rows: studies.rows.length } });

    const extraRows = studies.rows.map((row) => ({ ...row, api_key: 'x' }));
    const extra = await importChunk(manifest, { ...studies, rows: extraRows, sha256: await chunkChecksum(extraRows) });
    expect(extra).toEqual({ status: 'rejected', errorClass: 'row-invalid', counts: { rows: studies.rows.length, invalid: studies.rows.length } });

    const undescribed = studies.rows.map((row, index) => (index === 1 ? { ...row, revision: 7 } : row));
    expect(await importChunk(manifest, { ...studies, rows: undescribed, sha256: await chunkChecksum(undescribed) }))
      .toEqual({ status: 'rejected', errorClass: 'checksum-mismatch', counts: { rows: studies.rows.length } });
    expect(await importChunk(manifest, { ...studies, index: 5 }))
      .toEqual({ status: 'rejected', errorClass: 'chunk-unexpected', counts: { rows: studies.rows.length } });

    expect(await importChunk({ ...manifest, exportedAt: manifest.exportedAt + 1 }, studies)).toEqual({ status: 'rejected', errorClass: 'manifest-mismatch' });
    const { families: _families, watermark: _watermark, exportedAt: _exportedAt, ...subset } = importManifestOf(manifest);
    expect(await workspaceStub().importBackupChunk({ manifest: subset as never, chunk: null, finalize: true, now: Date.now() }))
      .toEqual({ status: 'rejected', errorClass: 'manifest-invalid' });

    const early = await importChunk(manifest, null, true);
    expect(early).toEqual({ status: 'rejected', errorClass: 'chunk-missing', counts: { 'studies.chunks': 0, 'studies.expected': 2 } });
    for (const outcome of [corrupt, extra, early]) expect(JSON.stringify(outcome)).not.toMatch(/Étude|研究|s-1|CONTENT|speech/);

    expect(await withSql((sql) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies`).one().n)).toBe(0);
    expect(await workspaceStub().activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toEqual({ status: 'conflict' });
  });

  it('import reproduces counts, checksums, references and original expiries; duplicate chunks are idempotent', async () => {
    const manifest = manifestOf(backup.records);
    for (const chunk of chunksOf(backup.records).slice(1)) {
      expect(await importChunk(manifest, chunk)).toEqual({ status: 'accepted', family: chunk.family, index: chunk.index, duplicate: false });
    }
    for (const chunk of chunksOf(backup.records)) {
      expect(await importChunk(manifest, chunk)).toMatchObject({ status: 'accepted', duplicate: true });
    }
    const counts = Object.fromEntries(manifest.families.map((family) => [family.name, family.count]));
    expect(await importChunk(manifest, null, true)).toEqual({ status: 'finalized', counts });
    expect(await importChunk(manifest, null, true)).toEqual({ status: 'finalized', counts });

    expect(await withSql(danglingReferences)).toEqual({});
    const restored = await withSql(familyRows);
    for (const family of BACKUP_FAMILY_NAMES.filter((name) => name !== 'workspace_meta')) {
      expect(restored[family], family).toEqual(sourceRows[family]);
    }
    expect(restored.participant_links.map((row) => row.expires_at)).toEqual([PAST, FUTURE, null, null]);
    const meta = restored.workspace_meta[0];
    expect(meta).toMatchObject({ workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH, maintenance_state: 'recovery' });
    expect(meta.mutation_seq as number).toBeGreaterThan(12);

    const again = await exportBackup(2);
    expect((await validateBackupLines(again.lines)).status).toBe('valid');
    const original = manifestOf(backup.records).families.filter((family) => family.name !== 'workspace_meta');
    const reproduced = manifestOf(again.records).families.filter((family) => family.name !== 'workspace_meta');
    expect(reproduced).toEqual(original);

    const conflicting = chunksOf(backup.records).find((chunk) => chunk.family === 'participant_links')!;
    const changedRows = conflicting.rows.map((row) => ({ ...row, expires_at: FUTURE + 1 }));
    expect(await importChunk(manifest, { ...conflicting, rows: changedRows, sha256: await chunkChecksum(changedRows) }))
      .toEqual({ status: 'rejected', errorClass: 'chunk-conflict', counts: { rows: changedRows.length } });
  });

  it('imported nonterminal jobs stay held until activation reconciles them to recovery-required', async () => {
    const stub = workspaceStub();
    expect(await transition('recovery', 'open')).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
    expect(await withSql((sql) => sql.exec<{ state: string }>(`SELECT state FROM analysis_jobs WHERE interview_id = 'iv-2'`).one().state)).toBe('pending');

    expect(await stub.activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toEqual({ status: 'activated', reconciledJobs: 1 });
    expect(await withSql((sql) => sql
      .exec<Row>(`SELECT state, next_due_at, failure_kind FROM analysis_jobs WHERE interview_id = 'iv-2'`).one()))
      .toEqual({ state: 'recovery-required', next_due_at: null, failure_kind: 'timeout' });
    expect(await withSql((sql) => sql
      .exec<Row>(`SELECT status, recovery_required, failure_kind FROM analysis WHERE interview_id = 'iv-2'`).one()))
      .toEqual({ status: 'failed', recovery_required: 1, failure_kind: 'timeout' });
    expect(await transition('recovery', 'open')).toMatchObject({ status: 'transitioned', state: 'open' });
    expect(queueSends).toEqual([]);
  });

  it('import refuses a backup whose epoch was not rotated, and finalize refuses dangling references', async () => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 1 };
    const metaFor = (epoch: string): Row => ({
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: epoch, maintenance_state: 'frozen',
      maintenance_version: 1, mutation_seq: 1, created_at: NOW, updated_at: NOW,
    });

    const sameEpoch = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const sameEpochMeta = await sameEpoch.chunk('workspace_meta', [metaFor(testEnv.ANALYSIS_RECOVERY_EPOCH)], watermark);
    const sameEpochManifest = (await sameEpoch.finish()).manifest.manifest;
    expect(await importChunk(sameEpochManifest, sameEpochMeta)).toEqual({ status: 'rejected', errorClass: 'epoch-not-rotated' });

    const dangling = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const danglingMeta = await dangling.chunk('workspace_meta', [metaFor(OLD_EPOCH)], watermark);
    const validStudy = await dangling.chunk('studies', [{
      id: 's-valid', config_json: '{"id":"s-valid","name":"Valid"}', revision: 1, created_at: NOW, updated_at: NOW,
      interview_count: 0, is_locked: 0, sample_fixture: 0,
    }], watermark);
    const orphan = await dangling.chunk('interviews', [{
      id: 'iv-orphan', study_id: 's-missing', record_json: interviewRecord('iv-orphan', 's-missing'), fingerprint: 'a'.repeat(64),
      created_at: NOW, completed_at: NOW, participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null,
    }], watermark);
    const danglingManifest = (await dangling.finish()).manifest.manifest;
    expect(await importChunk(danglingManifest, danglingMeta)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(danglingManifest, validStudy)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(danglingManifest, orphan)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(danglingManifest, null, true))
      .toEqual({ status: 'rejected', errorClass: 'reference-invalid', counts: { 'interviews.study_id': 1 } });
    await withSql((sql) => {
      expect(sql.exec('SELECT id FROM studies').toArray()).toEqual([]);
      expect(sql.exec('SELECT id FROM projects').toArray()).toEqual([]);
      expect(sql.exec('SELECT study_id FROM study_revisions').toArray()).toEqual([]);
      expect(sql.exec('SELECT id FROM _import_studies').toArray()).toEqual([{ id: 's-valid' }]);
    });
    expect(await importChunk(danglingManifest, null, true))
      .toEqual({ status: 'rejected', errorClass: 'reference-invalid', counts: { 'interviews.study_id': 1 } });
    expect(await transition('recovery', 'open')).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
  });

  it('an import is bound to one backup file; a second backup of the same source cannot be mixed in', async () => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const study = { id: 's-mix', config_json: JSON.stringify({ id: 's-mix', name: 'Mix' }), revision: 1, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0 };
    async function backupAt(mutationSeq: number, consentExpiry: number) {
      const watermark = { maintenanceVersion: 1, mutationSeq };
      const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
      const meta = await writer.chunk('workspace_meta', [{
        singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH, maintenance_state: 'frozen',
        maintenance_version: 1, mutation_seq: mutationSeq, created_at: NOW, updated_at: NOW,
      }], watermark);
      const studies = await writer.chunk('studies', [study], watermark);
      const consents = await writer.chunk('consents', [{ session_digest: 'd'.repeat(64), study_id: 's-mix', record_json: '{"version":1}', expires_at: consentExpiry }], watermark);
      return { manifest: (await writer.finish()).manifest.manifest, meta, studies, consents };
    }
    const a = await backupAt(1, PAST);
    const b = await backupAt(2, FUTURE);
    const page = { watermark: null, family: 'studies', cursor: null, pageSize: 10 };
    const before = await workspaceStub().exportBackupPage(page) as BackupPage;
    expect(before.status).toBe('ok');
    expect(await importChunk(a.manifest, a.meta)).toMatchObject({ status: 'accepted', duplicate: false });
    expect(await importChunk(a.manifest, a.studies)).toMatchObject({ status: 'accepted', duplicate: false });
    expect(await workspaceStub().exportBackupPage(page)).toEqual({ status: 'not-frozen' });
    expect(await workspaceStub().exportBackupPage({ ...page, watermark: before.watermark! })).toEqual({ status: 'not-frozen' });

    expect(await importChunk(b.manifest, b.consents)).toEqual({ status: 'rejected', errorClass: 'manifest-mismatch' });
    expect(await importChunk(a.manifest, b.consents)).toEqual({ status: 'rejected', errorClass: 'checksum-mismatch', counts: { rows: 1 } });
    expect(await importChunk(a.manifest, null, true))
      .toEqual({ status: 'rejected', errorClass: 'chunk-missing', counts: { 'consents.chunks': 0, 'consents.expected': 1 } });
    expect(await importChunk(a.manifest, a.consents)).toMatchObject({ status: 'accepted', duplicate: false });
    expect(await importChunk(a.manifest, null, true)).toMatchObject({ status: 'finalized' });
    expect(await withSql(danglingReferences)).toEqual({});

    const activated = await workspaceStub().exportBackupPage({ watermark: null, family: 'studies', cursor: null, pageSize: 10 }) as BackupPage;
    expect(await workspaceStub().activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toEqual({ status: 'activated', reconciledJobs: 0 });
    expect(await workspaceStub().exportBackupPage({ watermark: activated.watermark!, family: 'studies', cursor: null, pageSize: 10 }))
      .toEqual({ status: 'watermark-changed' });
  });

  it('the source metadata row must match the manifest watermark; oversized rows and SQL constraint violations are refused with counts only', async () => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 1 };
    const metaRow: Row = {
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH, maintenance_state: 'frozen',
      maintenance_version: 1, mutation_seq: 1, created_at: NOW, updated_at: NOW,
    };
    const study = (id: string, revision = 1): Row => ({ id, config_json: JSON.stringify({ id, name: 'Size' }), revision, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0 });
    const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const meta = await writer.chunk('workspace_meta', [metaRow], watermark);
    const studies = await writer.chunk('studies', [study('s-size')], watermark);
    const zeroRevision = await writer.chunk('studies', [study('s-zero', 0)], watermark);
    const huge = await writer.chunk('interviews', [{
      id: 'iv-huge', study_id: 's-size', record_json: interviewRecord('iv-huge', 's-size', { padding: 'x'.repeat(2_200_000) }),
      fingerprint: 'a'.repeat(64), created_at: NOW, completed_at: NOW, participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null,
    }], watermark);
    const manifest = (await writer.finish()).manifest.manifest;

    const drifted = [{ ...metaRow, mutation_seq: 2 }];
    const driftedManifest = structuredClone(manifest);
    driftedManifest.families[0].chunks[0].sha256 = await chunkChecksum(drifted);
    expect(await importChunk(driftedManifest, { ...meta, rows: drifted, sha256: driftedManifest.families[0].chunks[0].sha256 }))
      .toEqual({ status: 'rejected', errorClass: 'watermark-changed' });

    expect(await importChunk(manifest, meta)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, studies)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, zeroRevision)).toEqual({ status: 'rejected', errorClass: 'row-invalid' });
    expect(await withSql((sql) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM _import_studies`).one().n)).toBe(1);
    const oversized = await importChunk(manifest, huge);
    expect(oversized).toEqual({ status: 'rejected', errorClass: 'row-too-large', counts: { rows: 1, oversized: 1 } });
    expect(JSON.stringify(oversized)).not.toMatch(/iv-huge|s-size|xxxx/);
    expect(await withSql((sql) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews`).one().n)).toBe(0);
  });

  it('a format 4 row is held to format 4: its size counts its own columns, and what it required may not be NULL', async () => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 1 };
    const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const meta = await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 1, created_at: NOW, updated_at: NOW,
    }], watermark);
    const shell = JSON.stringify({ id: 'sb', name: '' });
    const room = MAX_ROW_BYTES - 2 - 48 - utf8Bytes(shell);
    const config = JSON.stringify({ id: 'sb', name: 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2) });
    expect(2 + 48 + utf8Bytes(config)).toBe(MAX_ROW_BYTES);
    const atCeiling = await writer.chunk('studies', [{
      id: 'sb', config_json: config, revision: 1, created_at: NOW, updated_at: NOW,
      interview_count: 0, is_locked: 0, sample_fixture: 0,
    }], watermark);
    const unrecorded = [{
      id: 'iv-null', study_id: 'sb', record_json: null, fingerprint: null, created_at: NOW, completed_at: NOW,
      participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null,
    }];
    const manifest = (await writer.finish()).manifest.manifest;
    const interviews = manifest.families.find((family) => family.name === 'interviews')!;
    interviews.count = 1;
    interviews.chunks = [{ index: 0, rows: 1, sha256: await chunkChecksum(unrecorded) }];
    expect(await importChunk(manifest, meta)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, atCeiling)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, { family: 'interviews', index: 0, rows: unrecorded, sha256: interviews.chunks[0].sha256 } as unknown as BackupChunkRecord))
      .toMatchObject({ status: 'rejected', errorClass: 'row-invalid' });
    expect(await withSql((sql) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews`).one().n)).toBe(0);
  });

  it.each([3, 4] as const)('format%s (5.4.6/5.4.7) import converts to Schema 6 cleanly, revoking behind-revision links only in format 3', async (version) => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 0 };
    const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const meta = await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 0, created_at: NOW, updated_at: NOW,
    }], watermark);
    const studies = await writer.chunk('studies', [{
      id: 'link-study',
      config_json: JSON.stringify({ id: 'link-study', name: 'Link synthetic study', aiProvider: 'openai', aiModel: 'gpt-fixture', linksEnabled: true }),
      revision: 2, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0,
    }], watermark);
    const current = 'a'.repeat(64);
    const behind = 'b'.repeat(64);
    const links = await writer.chunk('participant_links', [current, behind].map((id) => ({
      id, study_id: 'link-study', study_revision: id === current ? 2 : 1, created_at: NOW, expires_at: null, revoked_at: null,
    })), watermark);
    const written = (await writer.finish()).manifest.manifest;
    const manifest: BackupManifest = { ...written, formatVersion: version, schemaVersion: version };
    for (const chunk of [meta, studies, links]) expect(await importChunk(manifest, chunk)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, null, true)).toMatchObject({ status: 'finalized' });
    expect(await withSql(danglingReferences)).toEqual({});

    const revoked = await withSql((sql) => sql.exec<{ id: string; revoked_at: number | null }>(
      'SELECT id, revoked_at FROM participant_links ORDER BY id').toArray());
    expect(revoked.map((row) => [row.id, row.revoked_at !== null])).toEqual([[current, false], [behind, version === 3]]);
    const finalized = await withSql((sql) => sql.exec<{ detail_json: string }>(
      "SELECT detail_json FROM operator_audit WHERE action = 'import.finalize'").one().detail_json);
    expect(JSON.parse(finalized)).toMatchObject({ revokedLinks: version === 3 ? 1 : 0 });

    expect(await workspaceStub().activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toMatchObject({ status: 'activated' });
    expect(await workspaceStub().bootstrapOwner({ email: OWNER_ACTOR.email, now: NOW })).toMatchObject({ status: 'created' });
    expect(await transition('recovery', 'open')).toMatchObject({ status: 'transitioned', state: 'open' });
    const enter = (linkId: string) => workspaceStub().enterLink({ linkId, now: Date.now(), presentedSessions: [] });
    expect((await enter(current)).status).toBe('offered');
    expect((await enter(behind)).status).toBe(version === 3 ? 'revoked' : 'offered');
  });

  it('import refuses a backup format this build does not know and a workspace at a schema this build does not write', async () => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 0 };
    const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const meta = await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 0, created_at: NOW, updated_at: NOW,
    }], watermark);
    const manifest = (await writer.finish()).manifest.manifest;
    const newer = {
      ...manifest,
      formatVersion: BACKUP_FORMAT_VERSION + 1,
      schemaVersion: CURRENT_SCHEMA_VERSION + 1,
    } as unknown as BackupManifest;
    expect(await importChunk(newer, meta)).toEqual({ status: 'rejected', errorClass: 'format-unsupported' });

    const futureVersion = CURRENT_SCHEMA_VERSION + 1;
    await withSql((sql) => sql.exec(
      'INSERT INTO schema_migrations (version, checksum, applied_at, min_reader_version) VALUES (?, ?, ?, ?)',
      futureVersion, 'f'.repeat(8), NOW, CURRENT_SCHEMA_VERSION));
    expect(await importChunk(manifest, meta)).toEqual({ status: 'rejected', errorClass: 'schema-unsupported' });
    await withSql((sql) => sql.exec('DELETE FROM schema_migrations WHERE version = ?', futureVersion));
    expect(await importChunk(manifest, meta)).toMatchObject({ status: 'accepted' });
  });

  it.each([1, 2] as const)('legacy format%s imports into Schema 6 with unfiled studies grouped cleanly and zero dangling references', async (version) => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const watermark = { maintenanceVersion: 1, mutationSeq: 0 };
    const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const meta = await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 0, created_at: NOW, updated_at: NOW,
    }], watermark);
    const studies = await writer.chunk('studies', [{
      id: 'legacy-study', config_json: JSON.stringify({ id: 'legacy-study', name: 'Legacy synthetic study' }),
      revision: 1, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0,
    }], watermark);
    const current = (await writer.finish()).manifest.manifest;
    const legacy: BackupManifest = {
      ...current,
      formatVersion: version,
      schemaVersion: version,
      families: current.families.filter((family) => !['projects', 'study_projects', ...(version === 1 ? ['exploration_answers'] : [])].includes(family.name)),
    };
    expect(await importChunk(legacy, meta)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(legacy, studies)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(legacy, null, true)).toMatchObject({ status: 'finalized', counts: { studies: 1, interviews: 0 } });
    expect(await withSql(danglingReferences)).toEqual({});
    expect(await workspaceStub().activateRecoveryEpoch({ expectedActivatedEpoch: OLD_EPOCH, now: Date.now() })).toMatchObject({ status: 'activated' });
    expect(await workspaceStub().bootstrapOwner({ email: OWNER_ACTOR.email, now: NOW })).toMatchObject({ status: 'created' });
    expect(await transition('recovery', 'open')).toMatchObject({ status: 'transitioned', state: 'open' });
    expect(await workspaceStub().readStudy({ actor: OWNER_ACTOR, studyId: 'legacy-study' })).toMatchObject({ status: 'found', study: { revision: 2 } });
    expect(await withSql((sql) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM exploration_answers`).one().n)).toBe(0);
    expect(await withSql((sql) => sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM projects').one().n)).toBe(1);
  });

  it.each([
    ['a session whose link belongs to another study', 'sessions.link_id',
      (rows: Record<string, Row[]>) => { rows.sessions[0].link_id = '3'.repeat(64); }],
    ['an interview numbered at its study\'s next number', 'studies.next_interview_number',
      (rows: Record<string, Row[]>) => { rows.studies.find((row) => row.id === 's-3')!.next_interview_number = 1; }],
    ['a version whose protocol a reader cannot project', 'study_revisions.protocol_json',
      (rows: Record<string, Row[]>) => { rows.study_revisions.find((row) => row.study_id === 's-3')!.protocol_json = '{"name":"no guide"}'; }],
    ['a decision filed under another target\'s key', 'researcher_decisions.target_key',
      (rows: Record<string, Row[]>) => { rows.researcher_decisions[0].target_key = '["passage","passage-2"]'; }],
    ['a stimulus event whose turn is missing or not a participant answer', 'session_stimulus_events.for_seq',
      (rows: Record<string, Row[]>) => {
        rows.session_stimulus_events.push({
          session_digest: rows.sessions[0].id_digest,
          for_seq: 1, // seq 1 in seedSource is an 'interviewer' turn, not 'participant'!
          ord: 0,
          at_ms: 500,
          kind: 'ready',
          label: 'Loaded',
          detail: null,
        });
      }],
    ['an imported interview with no participant turn', 'imported_interviews.participant_turn',
      (rows: Record<string, Row[]>) => {
        rows.studies.find((row) => row.id === 's-3')!.next_interview_number = 3;
        rows.interviews.push({
          id: 'iv-imp-bad', study_id: 's-3', record_json: null, fingerprint: null, created_at: NOW, completed_at: NOW,
          participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null, number: 2, session_digest: null, ending: null,
        });
        rows.imported_interviews.push({
          interview_id: 'iv-imp-bad', study_id: 's-3', idempotency_key: 'bad-imp-key', request_sha256: 'a'.repeat(64),
          language: 'en', imported_at: NOW, imported_by: 'person-1', conducted_at: null, source_label: null,
        });
        rows.imported_turns.push({
          interview_id: 'iv-imp-bad', seq: 1, role: 'interviewer', speaker: 'Interviewer', text: 'Question with no participant turn.',
          offset_ms: null,
        });
      }],
  ] as const)('finalize refuses a restore holding %s, and the workspace stays in recovery', async (_case, check, damage) => {
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    const rows = structuredClone(sourceRows);
    damage(rows);
    const meta = rows.workspace_meta[0];
    const watermark = { maintenanceVersion: meta.maintenance_version as number, mutationSeq: meta.mutation_seq as number };
    const writer = new BackupWriter({ schemaVersion: CURRENT_SCHEMA_VERSION, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const chunks: BackupChunkRecord[] = [];
    for (const family of BACKUP_FAMILY_NAMES) if (rows[family].length > 0) chunks.push(await writer.chunk(family, rows[family], watermark));
    const manifest = (await writer.finish()).manifest.manifest;
    for (const chunk of chunks) expect(await importChunk(manifest, chunk)).toMatchObject({ status: 'accepted' });
    expect(await importChunk(manifest, null, true)).toEqual({ status: 'rejected', errorClass: 'reference-invalid', counts: { [check]: 1 } });
    expect((await metaRow()).maintenance_state).toBe('recovery');
  });

  it.each(['missing-study', 'missing-project', 'fenced-study', 'duplicate', 'invalid-project'] as const)(
    'rejects %s project import and remains in recovery', async (fault) => {
      await reset();
      expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
      const watermark = { maintenanceVersion: 1, mutationSeq: 0 };
      const writer = new BackupWriter({ schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
      const chunks: BackupChunkRecord[] = [];
      chunks.push(await writer.chunk('workspace_meta', [{
        singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
        maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 0, created_at: NOW, updated_at: NOW,
      }], watermark));
      chunks.push(await writer.chunk('studies', [{
        id: 'project-study', config_json: JSON.stringify({ id: 'project-study' }),
        revision: 1, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0,
      }], watermark));
      if (fault === 'fenced-study') {
        chunks.push(await writer.chunk('deletion_fences', [{
          kind: 'study', target_id: 'project-study', deleted_at: NOW, expires_at: FUTURE, sample_fixture: 0,
        }], watermark));
      }
      const pid = '00000000-0000-4000-8000-000000000001';
      chunks.push(await writer.chunk('projects', [{
        id: pid, name: fault === 'invalid-project' ? ' padded ' : 'Valid', created_at: NOW, updated_at: NOW,
      }], watermark));
      const member = {
        study_id: fault === 'missing-study' ? 'missing' : 'project-study',
        project_id: fault === 'missing-project' ? '00000000-0000-4000-8000-000000000002' : pid,
      };
      chunks.push(await writer.chunk('study_projects', fault === 'duplicate' ? [member, member] : [member], watermark));
      const manifest = (await writer.finish()).manifest.manifest;
      let rejected = false;
      for (const chunk of chunks) {
        const outcome = await importChunk(manifest, chunk);
        if (outcome.status === 'rejected') {
          rejected = true;
          break;
        }
        expect(outcome.status).toBe('accepted');
      }
      if (!rejected) expect(await importChunk(manifest, null, true)).toMatchObject({ status: 'rejected', errorClass: 'reference-invalid' });
      expect(await withSql((sql) => sql.exec<{ maintenance_state: string }>('SELECT maintenance_state FROM workspace_meta').one().maintenance_state)).toBe('recovery');
    },
  );

  it('bounds serialized JSONL chunk bytes under BACKUP_MAX_PAGE_BYTES when round-tripping multiple 900 KiB control/quote-heavy HTML stimuli', async () => {
    await reset();
    await withSql((sql) => {
      seedSource(sql);
      // 5 * ~900 KiB raw UTF-8 (~4.5 MiB raw), where `\u000b` expands 6x (`\u000b`) in JSON (~5.4 MiB per row, ~27 MiB across 5 rows > 24 MiB import limit).
      const escapedHeavyBody = `${'\u000b'.repeat(895_000)}${'"\\'.repeat(1_000)}`;
      for (let idx = 1; idx <= 5; idx += 1) {
        const html = `<!doctype html><html><body>${idx}:${escapedHeavyBody}</body></html>`;
        const byteLength = utf8Bytes(html);
        const sha256 = createHash('sha256').update(html, 'utf8').digest('hex');
        insert(sql, 'study_stimuli', {
          study_id: 's-3',
          id: `stim-heavy-${idx}`,
          sha256,
          html,
          byte_length: byteLength,
          created_at: NOW + idx,
          created_by: 'person-1',
        });
      }
      sql.exec(`UPDATE workspace_meta SET mutation_seq = mutation_seq + 1`);
    });

    const exported = await exportBackup(500);
    for (const line of exported.lines) {
      expect(utf8Bytes(line)).toBeLessThanOrEqual(BACKUP_MAX_PAGE_BYTES);
    }
    const validated = await validateBackupLines(exported.lines);
    expect(validated.status).toBe('valid');
    if (validated.status !== 'valid') throw new Error('expected valid');
    const stimDesc = validated.manifest.families.find((f) => f.name === 'study_stimuli')!;
    expect(stimDesc.count).toBe(5);
    expect(stimDesc.chunks.length).toBe(5);

    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    for (const chunk of chunksOf(exported.records)) {
      expect(await importChunk(validated.manifest, chunk)).toMatchObject({ status: 'accepted' });
    }
    expect(await importChunk(validated.manifest, null, true)).toMatchObject({
      status: 'finalized',
      counts: expect.objectContaining({ study_stimuli: 5 }),
    });
    expect(await withSql(danglingReferences)).toEqual({});
  });
});


describe('Schema 8 and Backup Format 8 recording offsets and reference checks', () => {
  beforeEach(async () => {
    await reset();
  });

  function seedTimedImport(sql: Sql): void {
    sql.exec(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number, session_digest, ending)
       VALUES ('iv-timed', 's-3', NULL, NULL, ?, ?, 2, NULL, NULL)`,
      NOW, NOW,
    );
    sql.exec(
      `INSERT INTO imported_interviews (interview_id, study_id, idempotency_key, request_sha256, language, imported_at, imported_by, conducted_at, source_label)
       VALUES ('iv-timed', 's-3', 'timed-backup-import-01', ?, 'en', ?, 'person-1', NULL, 'Timed field audio')`,
      'b'.repeat(64), NOW,
    );
    const turns: Array<[number, string, string, string, number | null]> = [
      [1, 'participant', 'Nurse P', 'Zero second words.', 0],
      [2, 'interviewer', 'Dr Q', 'Question at fourteen thirty two.', 872_000],
      [3, 'participant', 'Nurse P', 'Untimed closing words.', null],
    ];
    for (const [seq, role, speaker, text, offsetMs] of turns) {
      sql.exec(
        'INSERT INTO imported_turns (interview_id, seq, role, speaker, text, offset_ms) VALUES (?, ?, ?, ?, ?, ?)',
        'iv-timed', seq, role, speaker, text, offsetMs,
      );
    }
    sql.exec(`UPDATE studies SET next_interview_number = 3 WHERE id = 's-3'`);
  }

  async function restoreAll(manifest: BackupManifest, chunks: BackupChunkRecord[]) {
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    for (const chunk of chunks) {
      expect(await importChunk(manifest, chunk)).toMatchObject({ status: 'accepted' });
    }
    const finalized = await importChunk(manifest, null, true);
    return finalized;
  }

  it('Format 8 exports and restores non-null and null offset_ms and grouped explorations with zero dangling references', async () => {
    await withSql((sql) => {
      seedSource(sql);
      seedTimedImport(sql);
      const groupedAnswer = {
        id: 'answer-grouped-backup', studyId: 's-1', question: 'Compare these two interviews in groups?',
        scope: {
          studyId: 's-1',
          selection: { groups: [
            { id: 'bg-1', label: 'First group', interviewIds: ['iv-1'] },
            { id: 'bg-2', label: 'Second group', interviewIds: ['iv-2'] },
          ] },
          sources: [
            { interviewId: 'iv-1', studyRevision: 2, contentHash: '4'.repeat(64) },
            { interviewId: 'iv-2', studyRevision: 2, contentHash: '5'.repeat(64) },
          ],
          totalSaved: 2, selectedCount: 2, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 0,
          sourceFingerprint: '6'.repeat(64),
        },
        status: 'running', createdAt: NOW, updatedAt: NOW, requestFingerprint: '7'.repeat(64),
      };
      sql.exec(
        `INSERT INTO exploration_answers (id, study_id, record_json, request_fingerprint, created_at, updated_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'running')`,
        groupedAnswer.id, groupedAnswer.studyId, JSON.stringify(groupedAnswer),
        groupedAnswer.requestFingerprint, NOW, NOW,
      );
    });
    expect(await withSql(danglingReferences)).toEqual({});

    const exported = await exportBackup(2);
    const validation = await validateBackupLines(exported.lines);
    expect(validation.status).toBe('valid');
    if (validation.status !== 'valid') throw new Error('expected valid Format 8 backup');
    expect(validation.manifest).toMatchObject({ formatVersion: 8, schemaVersion: 8 });
    expect(BACKUP_FORMAT_VERSION).toBe(8);

    await reset();
    expect(await restoreAll(validation.manifest, chunksOf(exported.records))).toMatchObject({ status: 'finalized' });
    expect(await withSql(danglingReferences)).toEqual({});
    expect(
      await withSql((sql) => sql.exec('SELECT seq, offset_ms FROM imported_turns WHERE interview_id = ? ORDER BY seq', 'iv-timed').toArray()),
    ).toEqual([
      { seq: 1, offset_ms: 0 },
      { seq: 2, offset_ms: 872_000 },
      { seq: 3, offset_ms: null },
    ]);
    const restoredGroupRow = await withSql((sql) =>
      sql.exec<{ record_json: string }>(`SELECT record_json FROM exploration_answers WHERE id = 'answer-grouped-backup'`).one()
    );
    expect(JSON.parse(restoredGroupRow.record_json).scope.selection.groups).toEqual([
      { id: 'bg-1', label: 'First group', interviewIds: ['iv-1'] },
      { id: 'bg-2', label: 'Second group', interviewIds: ['iv-2'] },
    ]);
  });

  it('Format 7 backup imports into Schema 8 with offset_ms defaulting to NULL and restores cleanly', async () => {
    await withSql((sql) => {
      seedSource(sql);
      seedTimedImport(sql);
    });
    const meta = await metaRow();
    const watermark = { maintenanceVersion: meta.maintenance_version as number, mutationSeq: meta.mutation_seq as number };
    const rows = await withSql(familyRows);
    const writer7 = new BackupWriter({
      schemaVersion: 7,
      formatVersion: 7,
      sourceWorkspaceId: testEnv.WORKSPACE_ID,
      exportedAt: NOW,
      watermark,
    });
    const chunks7: BackupChunkRecord[] = [];
    for (const family of BACKUP_FAMILY_NAMES) {
      const familyRowsForFormat = family === 'imported_turns'
        ? rows[family].map(({ offset_ms: _omitted, ...rest }) => rest)
        : rows[family];
      if (familyRowsForFormat.length > 0) chunks7.push(await writer7.chunk(family, familyRowsForFormat, watermark));
    }
    const finished7 = await writer7.finish();
    expect(finished7.manifest.manifest).toMatchObject({ formatVersion: 7, schemaVersion: 7 });
    const fullValidation = await validateBackupLines(
      [...chunks7, finished7.manifest, finished7.trailer].map(encodeBackupRecord),
    );
    expect(fullValidation.status).toBe('valid');
    if (fullValidation.status !== 'valid') throw new Error('expected valid Format 7 backup');

    await reset();
    expect(await restoreAll(fullValidation.manifest, chunks7)).toMatchObject({ status: 'finalized' });
    expect(await withSql(danglingReferences)).toEqual({});
    expect(
      await withSql((sql) => sql.exec('SELECT seq, offset_ms FROM imported_turns WHERE interview_id = ? ORDER BY seq', 'iv-timed').toArray()),
    ).toEqual([
      { seq: 1, offset_ms: null },
      { seq: 2, offset_ms: null },
      { seq: 3, offset_ms: null },
    ]);
  });

  it('importBackupChunk rejects out-of-range imported_turns offset_ms while accepting bounds and null', async () => {
    const watermark = { maintenanceVersion: 1, mutationSeq: 0 };
    const metaRowValue = {
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 1, mutation_seq: 0, created_at: NOW, updated_at: NOW,
    };
    const baseTurn = { interview_id: 'iv-offset-bound', seq: 1, role: 'participant', speaker: null, text: 'Bounded words.' };

    const sendTurnsOnFreshTarget = async (rows: Array<Record<string, string | number | null>>) => {
      await reset();
      expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
      const writer = new BackupWriter({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        sourceWorkspaceId: testEnv.WORKSPACE_ID,
        exportedAt: NOW,
        watermark,
      });
      const metaChunk = await writer.chunk('workspace_meta', [metaRowValue], watermark);
      await writer.chunk('imported_turns', [{ ...baseTurn, offset_ms: null }], watermark);
      const manifest = (await writer.finish()).manifest.manifest;
      const desc = manifest.families.find((family) => family.name === 'imported_turns')!;
      const sha256 = await chunkChecksum(rows);
      desc.count = rows.length;
      desc.chunks = [{ index: 0, rows: rows.length, sha256 }];
      expect(await importChunk(manifest, metaChunk)).toMatchObject({ status: 'accepted' });
      return workspaceStub().importBackupChunk({
        manifest: importManifestOf(manifest),
        chunk: { family: 'imported_turns', index: 0, sha256, rows },
        now: Date.now(),
      });
    };

    for (const offset_ms of [-1, MAX_RECORDING_OFFSET_MS + 1, 1.5]) {
      expect(await sendTurnsOnFreshTarget([{ ...baseTurn, offset_ms }])).toEqual({
        status: 'rejected', errorClass: 'row-invalid', counts: { rows: 1, invalid: 1 },
      });
      expect(await withSql((sql) => sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM imported_turns').one().n)).toBe(0);
    }

    const goodRows = [
      { ...baseTurn, seq: 1, offset_ms: 0 },
      { ...baseTurn, seq: 2, offset_ms: MAX_RECORDING_OFFSET_MS },
      { ...baseTurn, seq: 3, offset_ms: null },
    ];
    expect(await sendTurnsOnFreshTarget(goodRows)).toMatchObject({ status: 'accepted' });
    expect(
      await withSql((sql) => sql.exec('SELECT seq, offset_ms FROM imported_turns ORDER BY seq').toArray()),
    ).toEqual([
      { seq: 1, offset_ms: 0 },
      { seq: 2, offset_ms: MAX_RECORDING_OFFSET_MS },
      { seq: 3, offset_ms: null },
    ]);
  });

  it('danglingReferences and restore finalize name analysis_runs.spec_revision when a run points at a missing revision', async () => {
    await withSql(seedSource);
    expect(await withSql(danglingReferences)).toEqual({});
    await withSql((sql) => {
      sql.exec(`UPDATE analysis_runs SET spec_revision = 999 WHERE id = 'run-2'`);
    });
    expect(await withSql(danglingReferences)).toEqual({ 'analysis_runs.spec_revision': 1 });

    const exported = await exportBackup(50);
    const validation = await validateBackupLines(exported.lines);
    if (validation.status !== 'valid') throw new Error('expected valid container backup');
    await reset();
    expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
    for (const chunk of chunksOf(exported.records)) {
      expect(await importChunk(validation.manifest, chunk)).toMatchObject({ status: 'accepted' });
    }
    expect(await importChunk(validation.manifest, null, true)).toEqual({
      status: 'rejected',
      errorClass: 'reference-invalid',
      counts: { 'analysis_runs.spec_revision': 1 },
    });
    expect((await metaRow()).maintenance_state).toBe('recovery');
  });

  it('importBackupChunk rejects exploration_answers with partial/non-covering or untrimmed selection.groups', async () => {
    await withSql(seedSource);
    const watermark = { maintenanceVersion: 5, mutationSeq: 12 };
    const writer = new BackupWriter({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      sourceWorkspaceId: testEnv.WORKSPACE_ID,
      exportedAt: NOW,
      watermark,
    });
    const metaChunk = await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 5, mutation_seq: 12, created_at: NOW, updated_at: NOW,
    }], watermark);
    const baseAnswer = {
      id: 'answer-bad-groups-backup',
      studyId: 's-1',
      question: 'Compare these two interviews in groups?',
      scope: {
        studyId: 's-1',
        selection: {
          groups: [
            { id: 'bg-1', label: 'First group', interviewIds: ['iv-1'] },
            { id: 'bg-2', label: 'Second group', interviewIds: ['iv-2'] },
          ],
        },
        sources: [
          { interviewId: 'iv-1', studyRevision: 2, contentHash: '4'.repeat(64) },
          { interviewId: 'iv-2', studyRevision: 2, contentHash: '5'.repeat(64) },
        ],
        totalSaved: 2, selectedCount: 2, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 0,
        sourceFingerprint: '6'.repeat(64),
      },
      status: 'running',
      createdAt: NOW,
      updatedAt: NOW,
      requestFingerprint: '7'.repeat(64),
    };
    await writer.chunk('exploration_answers', [{
      id: baseAnswer.id, study_id: baseAnswer.studyId, record_json: JSON.stringify(baseAnswer),
      request_fingerprint: baseAnswer.requestFingerprint, created_at: NOW, updated_at: NOW, status: 'running',
    }], watermark);
    const baseManifest = (await writer.finish()).manifest.manifest;

    const sendAnswerRow = async (answerObj: Record<string, unknown>) => {
      await reset();
      expect(await transition('open', 'recovery')).toMatchObject({ status: 'transitioned' });
      const rows = [{
        id: baseAnswer.id, study_id: baseAnswer.studyId, record_json: JSON.stringify(answerObj),
        request_fingerprint: baseAnswer.requestFingerprint, created_at: NOW, updated_at: NOW, status: 'running',
      }];
      const sha256 = await chunkChecksum(rows);
      const manifest = structuredClone(baseManifest);
      const desc = manifest.families.find((family) => family.name === 'exploration_answers')!;
      desc.count = 1;
      desc.chunks = [{ index: 0, rows: 1, sha256 }];
      expect(await importChunk(manifest, metaChunk)).toMatchObject({ status: 'accepted' });
      return workspaceStub().importBackupChunk({
        manifest: importManifestOf(manifest),
        chunk: { family: 'exploration_answers', index: 0, sha256, rows },
        now: Date.now(),
      });
    };

    const partial = structuredClone(baseAnswer);
    partial.scope.selection.groups = [
      { id: 'bg-1', label: 'First group', interviewIds: ['iv-1'] },
      { id: 'bg-2', label: 'Second group', interviewIds: ['iv-1'] },
    ];
    expect(await sendAnswerRow(partial)).toEqual({
      status: 'rejected', errorClass: 'row-invalid', counts: { rows: 1, invalid: 1 },
    });

    const nonCovering = structuredClone(baseAnswer);
    nonCovering.scope.sources.push({ interviewId: 'iv-3', studyRevision: 2, contentHash: '8'.repeat(64) });
    nonCovering.scope.totalSaved = 3;
    nonCovering.scope.selectedCount = 3;
    expect(await sendAnswerRow(nonCovering)).toEqual({
      status: 'rejected', errorClass: 'row-invalid', counts: { rows: 1, invalid: 1 },
    });

    const untrimmed = structuredClone(baseAnswer);
    untrimmed.scope.selection.groups[0].label = ' First group ';
    expect(await sendAnswerRow(untrimmed)).toEqual({
      status: 'rejected', errorClass: 'row-invalid', counts: { rows: 1, invalid: 1 },
    });
  });
});
