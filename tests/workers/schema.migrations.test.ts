// Schema migrations against the real WorkspaceStore SQLite.
// Covers a fresh ledger, an interrupted migration, tampered and gapped
// ledgers, an unsupported future schema, and the N−1 → N → N−1 rollback
// rehearsal with pending and completed runs. N−1 is this build's schema version;
// N is a synthetic migration CURRENT_SCHEMA_VERSION + 1 applied with the production runner.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import {
  CURRENT_SCHEMA_VERSION,
  LINK_REVOCATION_SCHEMA,
  MIGRATIONS,
  migrationChecksum,
  POST_CONVERSION_MIGRATIONS,
  type Migration,
} from '../../cloudflare/workspace/schema';
import { conversionInputsFromEnv, conversionMigration } from '../../cloudflare/workspace/conversion';
import { applyMigrations } from '../../cloudflare/workspace/migrate';
import { makeProtocol } from '../fixtures/protocol';
import { rewindTo } from './migrationFixtures';
import { randomHex64, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import {
  captureQueue,
  DEFAULT_PROJECT_ID,
  deliver,
  installProviderFixture,
  jobRow,
  OWNER_ACTOR,
  readingRow,
  resetWorkspace,
  seedJob,
  sqlRows,
  type QueueCapture,
} from './jobFixtures';

const N = CURRENT_SCHEMA_VERSION + 1;

function fullMigrations(): Migration[] {
  return [...MIGRATIONS, conversionMigration(conversionInputsFromEnv(testEnv as never)), ...POST_CONVERSION_MIGRATIONS];
}

const ADDITIVE_N: Migration = {
  version: N,
  name: 'synthetic additive migration',
  minReaderVersion: CURRENT_SCHEMA_VERSION,
  statements: [
    'ALTER TABLE analysis_runs ADD COLUMN st09_priority INTEGER',
    'CREATE TABLE st09_n_only (id TEXT PRIMARY KEY, note TEXT NOT NULL)',
  ],
};

const INCOMPATIBLE_N: Migration = {
  version: N,
  name: 'synthetic incompatible migration',
  statements: ['CREATE TABLE st09_incompatible (id TEXT PRIMARY KEY)'],
};

type Ledger = { version: number; checksum: string; min_reader_version: number };

function ledger(state: DurableObjectState): Ledger[] {
  return state.storage.sql
    .exec<Ledger>('SELECT version, checksum, min_reader_version FROM schema_migrations ORDER BY version')
    .toArray();
}

function tableExists(state: DurableObjectState, name: string): boolean {
  return state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, name).toArray().length > 0;
}

function scratchObject(label: string): DurableObjectStub {
  return testEnv.WORKSPACE_STORE.getByName(`st09-scratch-${label}`);
}

async function removeSyntheticSchema(): Promise<void> {
  await runInDurableObject(workspaceStub(), (_instance, state) => {
    const sql = state.storage.sql;
    sql.exec('DELETE FROM schema_migrations WHERE version > ?', CURRENT_SCHEMA_VERSION);
    sql.exec('DROP TABLE IF EXISTS st09_n_only');
    sql.exec('DROP TABLE IF EXISTS st09_incompatible');
    const columns = sql.exec(`SELECT name FROM pragma_table_info('analysis_runs') WHERE name = 'st09_priority'`).toArray();
    if (columns.length > 0) sql.exec('ALTER TABLE analysis_runs DROP COLUMN st09_priority');
  });
  await evictDurableObject(workspaceStub());
}

describe('migration runner', () => {
  it('records every applied migration with its checksum and reader compatibility', async () => {
    const rows = await runInDurableObject(scratchObject('fresh'), (_instance, state) => ledger(state));
    expect(rows).toEqual(fullMigrations().map((migration) => ({
      version: migration.version,
      checksum: migrationChecksum(migration),
      min_reader_version: migration.version,
    })));
  });

  it('upgrades actual schema1 through schema2..5, keeping study columns in order and notebook rows', async () => {
    await runInDurableObject(scratchObject('projects-upgrade'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 1);
      const before = sql.exec("SELECT name FROM pragma_table_info('studies')").toArray();
      sql.exec("INSERT INTO studies VALUES (?, ?, 1, 1, 1, 0, 0, 0)", 'legacy', JSON.stringify({ id: 'legacy' }));
      expect(applyMigrations(state.storage, MIGRATIONS.slice(0, 2))).toMatchObject({ status: 'ready', applied: [2] });
      sql.exec("INSERT INTO exploration_answers VALUES ('answer', 'legacy', '{}', 'fp', 1, 1, 'failed')");
      expect(applyMigrations(state.storage)).toMatchObject({ status: 'ready', applied: [3, 4, 5] });
      expect(sql.exec("SELECT name FROM pragma_table_info('studies')").toArray())
        .toEqual([...before, { name: 'project_id' }, { name: 'collecting' }, { name: 'next_interview_number' }]);
      expect(sql.exec('SELECT id FROM studies').toArray()).toEqual([{ id: 'legacy' }]);
      expect(sql.exec('SELECT id FROM exploration_answers').toArray()).toEqual([{ id: 'answer' }]);
      expect(sql.exec('SELECT * FROM study_projects').toArray()).toEqual([]);
      expect(applyMigrations(state.storage, MIGRATIONS.slice(0, 2)))
        .toEqual({ status: 'schema-unsupported', storedVersion: 5, reason: 'newer-incompatible' });
    });
  });

  it('interrupted migration3 rolls back its tables and ledger; the real migration then succeeds', async () => {
    await runInDurableObject(scratchObject('projects-interrupted'), (_instance, state) => {
      rewindTo(state, 2);
      const migration = MIGRATIONS[2];
      if (!('statements' in migration)) throw new Error('migration 3 is a statement migration');
      expect(() => applyMigrations(state.storage, [...MIGRATIONS.slice(0, 2),
        { ...migration, statements: [...migration.statements, 'INSERT INTO missing_table VALUES (1)'] }])).toThrow();
      expect(tableExists(state, 'projects')).toBe(false);
      expect(tableExists(state, 'study_projects')).toBe(false);
      expect(ledger(state).map((row) => row.version)).toEqual([1, 2]);
      expect(applyMigrations(state.storage)).toMatchObject({ status: 'ready', applied: [3, 4, 5] });
    });
  });

  it('an interrupted migration leaves no partial schema or ledger row and is retried on the next start', async () => {
    const base = fullMigrations();
    const broken: Migration = {
      version: N,
      name: 'interrupted migration',
      statements: [
        'CREATE TABLE st09_partial (id TEXT PRIMARY KEY)',
        `INSERT INTO st09_partial (id) VALUES ('first')`,
        `INSERT INTO st09_table_that_does_not_exist (id) VALUES ('boom')`,
      ],
    };
    await runInDurableObject(scratchObject('interrupted'), (_instance, state) => {
      expect(() => applyMigrations(state.storage, [...base, broken])).toThrow();
      expect(tableExists(state, 'st09_partial')).toBe(false);
      expect(ledger(state).map((row) => row.version)).toEqual(base.map((migration) => migration.version));

      const fixed: Migration = { ...broken, statements: broken.statements.slice(0, 2) };
      expect(applyMigrations(state.storage, [...base, fixed])).toEqual({ status: 'ready', storedVersion: N, applied: [N] });
      expect(state.storage.sql.exec('SELECT id FROM st09_partial').toArray()).toEqual([{ id: 'first' }]);
      expect(applyMigrations(state.storage, [...base, fixed])).toEqual({ status: 'ready', storedVersion: N, applied: [] });
    });
  });

  it('refuses a ledger whose checksum differs from this build and applies nothing', async () => {
    const base = fullMigrations();
    await runInDurableObject(scratchObject('checksum'), (_instance, state) => {
      state.storage.sql.exec(`UPDATE schema_migrations SET checksum = 'fnv1a:00000000' WHERE version = 1`);
      expect(applyMigrations(state.storage, [...base, ADDITIVE_N]))
        .toEqual({ status: 'schema-unsupported', storedVersion: CURRENT_SCHEMA_VERSION, reason: 'checksum-mismatch' });
      expect(tableExists(state, 'st09_n_only')).toBe(false);
    });
  });

  it('refuses a ledger with a gap, even when every newer row claims compatibility', async () => {
    const base = fullMigrations();
    await runInDurableObject(scratchObject('gap'), (_instance, state) => {
      state.storage.sql.exec(
        'INSERT INTO schema_migrations (version, checksum, applied_at, min_reader_version) VALUES (?, ?, 0, 1)',
        N + 1,
        'fnv1a:00000000',
      );
      expect(applyMigrations(state.storage, base)).toEqual({ status: 'schema-unsupported', storedVersion: N + 1, reason: 'ledger-gap' });
    });
  });

  it('serves a newer schema only when every unknown migration declares this build a compatible reader', async () => {
    const base = fullMigrations();
    await runInDurableObject(scratchObject('newer'), (_instance, state) => {
      expect(applyMigrations(state.storage, [...base, ADDITIVE_N])).toMatchObject({ status: 'ready', applied: [N] });
      expect(applyMigrations(state.storage, base)).toEqual({ status: 'ready', storedVersion: N, applied: [] });
      state.storage.sql.exec('UPDATE schema_migrations SET min_reader_version = ? WHERE version = ?', N, N);
      expect(applyMigrations(state.storage, base))
        .toEqual({ status: 'schema-unsupported', storedVersion: N, reason: 'newer-incompatible' });
    });
  });
});

describe('WorkspaceStore across schema versions', () => {
  let queue: QueueCapture;

  beforeEach(async () => {
    await resetWorkspace();
    queue = captureQueue();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeSyntheticSchema();
    expect(await workspaceStub().readiness()).toEqual({ status: 'ready', maintenance: 'open' });
  });

  it('an unsupported future schema refuses readiness, reads, mutations and dispatch, and keeps a wake-up', async () => {
    const job = await seedJob({ provider: 'openai' });
    const base = fullMigrations();
    await runInDurableObject(workspaceStub(), (_instance, state) => {
      expect(applyMigrations(state.storage, [...base, INCOMPATIBLE_N])).toMatchObject({ status: 'ready', applied: [N] });
    });
    await evictDurableObject(workspaceStub());

    const stub = workspaceStub();
    expect(await stub.readiness()).toEqual({ status: 'held', reason: 'schema-unsupported' });
    expect(await stub.readStudy({ actor: OWNER_ACTOR, studyId: job.studyId })).toEqual({ status: 'held', reason: 'schema-unsupported' });
    expect(await stub.saveRevision({
      actor: OWNER_ACTOR,
      projectId: DEFAULT_PROJECT_ID,
      studyId: crypto.randomUUID(),
      expectedRevision: 0,
      protocol: makeProtocol(),
      idempotencyKey: 'held-schema-key-0001',
      now: T0,
    })).toEqual({ status: 'held', reason: 'schema-unsupported' });
    expect(await stub.listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId })).toEqual({ status: 'held', reason: 'schema-unsupported' });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(queue.messages).toEqual([]);
    expect(await jobRow(job.runId)).toMatchObject({ state: 'pending' });
    const alarm = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(await sqlRows('SELECT COUNT(*) AS n FROM studies')).toEqual([{ n: 1 }]);
  });

  it('N−1 → N → N−1 → N keeps serving pending and completed runs and N\'s data', async () => {
    const stub = workspaceStub();
    const provider = installProviderFixture({ kind: 'success' });
    const base = fullMigrations();

    const completed = await seedJob({ provider: 'openai' });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(queue.messages).toHaveLength(1);
    expect((await deliver([queue.messages[0]])).explicitAcks).toHaveLength(1);
    expect(await jobRow(completed.runId)).toMatchObject({ state: 'complete' });
    const pending = await seedJob({ provider: 'openai' });

    await runInDurableObject(stub, (_instance, state) => {
      expect(applyMigrations(state.storage, [...base, ADDITIVE_N])).toEqual({ status: 'ready', storedVersion: N, applied: [N] });
      state.storage.sql.exec(`INSERT INTO st09_n_only (id, note) VALUES ('n-row', 'written by N')`);
      state.storage.sql.exec('UPDATE analysis_runs SET st09_priority = 5 WHERE id = ?', pending.runId);
    });

    await evictDurableObject(stub);
    expect(await stub.readiness()).toEqual({ status: 'ready', maintenance: 'open' });
    expect(await stub.listReadings({ actor: OWNER_ACTOR, interviewId: completed.interviewId })).toMatchObject({
      status: 'readings',
      readings: [{ runId: completed.runId, state: 'complete' }],
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(queue.messages).toHaveLength(2);
    expect((await deliver([queue.messages[1]])).explicitAcks).toHaveLength(1);
    expect(await jobRow(pending.runId)).toMatchObject({ state: 'complete' });
    expect(await readingRow(pending.interviewId)).toMatchObject({ run_id: pending.runId });
    const later = await seedJob({ provider: 'openai' });
    expect(await jobRow(later.runId)).toMatchObject({ state: 'pending' });
    expect(provider.requests).toHaveLength(2);
    expect(provider.unexpected).toEqual([]);

    expect(await sqlRows('SELECT st09_priority AS priority FROM analysis_runs WHERE id = ?', pending.runId)).toEqual([{ priority: 5 }]);
    expect(await sqlRows('SELECT id, note FROM st09_n_only')).toEqual([{ id: 'n-row', note: 'written by N' }]);

    await runInDurableObject(stub, (_instance, state) => {
      expect(applyMigrations(state.storage, [...base, ADDITIVE_N])).toEqual({ status: 'ready', storedVersion: N, applied: [] });
    });
  });
});

describe('migration 4: links an edit had replaced', () => {
  it('revokes links behind their study, once, and leaves current, already revoked and orphaned links alone', async () => {
    await runInDurableObject(scratchObject('link-revocation'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, LINK_REVOCATION_SCHEMA - 1);
      sql.exec("INSERT INTO studies VALUES ('study', '{}', 3, 1, 1, 0, 0, 0)");
      const link = (studyId: string, studyRevision: number, values: { expiresAt?: number; revokedAt?: number } = {}) => {
        const id = randomHex64();
        sql.exec(
          'INSERT INTO participant_links (id, study_id, study_revision, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)',
          id, studyId, studyRevision, T0 - 10_000, values.expiresAt ?? null, values.revokedAt ?? null,
        );
        return id;
      };
      const current = link('study', 3);
      const behind = link('study', 2);
      const revokedBehind = link('study', 1, { revokedAt: T0 - 5_000 });
      const expiredBehind = link('study', 1, { expiresAt: T0 - 1 });
      const orphan = link('study-that-was-deleted', 1);

      const before = Date.now();
      expect(applyMigrations(state.storage)).toMatchObject({ status: 'ready', applied: [LINK_REVOCATION_SCHEMA, 5] });
      const revokedAt = (id: string) => sql.exec<{ revoked_at: number | null }>('SELECT revoked_at FROM participant_links WHERE id = ?', id).one().revoked_at;
      expect(revokedAt(current)).toBeNull();
      for (const replaced of [behind, expiredBehind]) {
        const at = revokedAt(replaced);
        expect(Number.isSafeInteger(at)).toBe(true);
        expect(Math.abs(at! - before)).toBeLessThan(60_000);
      }
      expect(revokedAt(revokedBehind)).toBe(T0 - 5_000);
      expect(revokedAt(orphan)).toBeNull();
    });
  });
});

describe('migration 7: imported interviews and prototype stimuli', () => {
  it('upgrades a Schema 6 workspace via POST_CONVERSION_MIGRATIONS, preserving 5.x and 6.0 interviews, indexes, and enforcing 3-way origin exclusivity', async () => {
    await runInDurableObject(scratchObject('migration-7'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 5);
      const conversion = conversionMigration(conversionInputsFromEnv(testEnv as never));
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversion])).toMatchObject({
        status: 'ready',
        storedVersion: 6,
        applied: [6],
      });

      // Seed one 5.x record_json interview and one 6.0 session_digest interview at Schema 6.
      sql.exec(
        `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Field project', ?, ?)`,
        DEFAULT_PROJECT_ID, T0, T0,
      );
      sql.exec(
        `INSERT INTO studies (id, revision, created_at, updated_at, project_id, collecting, next_interview_number)
         VALUES ('study-m7', 1, ?, ?, ?, 'open', 3)`,
        T0, T0, DEFAULT_PROJECT_ID,
      );
      sql.exec(
        `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number)
         VALUES ('iv-v5', 'study-m7', '{"id":"iv-v5"}', ?, ?, ?, 1)`,
        'a'.repeat(64), T0, T0,
      );
      sql.exec(
        `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
         VALUES (?, 'study-m7', 'link-1', 1, 'en', ?, ?, ?, ?, 'concluded')`,
        'b'.repeat(64), T0, T0, T0 + 1000, T0,
      );
      sql.exec(
        `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
         VALUES ('iv-v6', 'study-m7', ?, ?, 2, ?, 'concluded')`,
        T0, T0, 'b'.repeat(64),
      );

      // Schema 6 rejected the 3rd origin (record_json IS NULL AND session_digest IS NULL).
      expect(() =>
        sql.exec(
          `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
           VALUES ('iv-imp', 'study-m7', ?, ?, 3, NULL, NULL)`,
          T0, T0,
        ),
      ).toThrow();

      // Apply Migration 7 from POST_CONVERSION_MIGRATIONS (before Migration 8).
      const migration7 = POST_CONVERSION_MIGRATIONS.filter((migration) => migration.version === 7);
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversion, ...migration7])).toEqual({
        status: 'ready',
        storedVersion: 7,
        applied: [7],
      });

      // Preserves both existing rows and all 4 indexes on interviews.
      expect(sql.exec('SELECT id, number, ending FROM interviews ORDER BY number').toArray()).toEqual([
        { id: 'iv-v5', number: 1, ending: null },
        { id: 'iv-v6', number: 2, ending: 'concluded' },
      ]);
      const indexes = sql
        .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'interviews' AND name LIKE 'interviews_by_%' ORDER BY name`)
        .toArray()
        .map((r) => r.name);
      expect(indexes).toEqual(['interviews_by_created', 'interviews_by_number', 'interviews_by_session', 'interviews_by_study']);

      // Creates all 4 Schema 7 tables.
      for (const table of ['imported_interviews', 'imported_turns', 'study_stimuli', 'session_stimulus_events']) {
        expect(tableExists(state, table)).toBe(true);
      }

      // Allows the 3rd origin (imported: record_json IS NULL AND session_digest IS NULL AND ending IS NULL AND number IS NOT NULL)
      // while still rejecting hybrid or malformed combinations.
      sql.exec(
        `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
         VALUES ('iv-imp', 'study-m7', ?, ?, 3, NULL, NULL)`,
        T0, T0,
      );
      expect(() =>
        sql.exec(
          `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number, session_digest, ending)
           VALUES ('iv-hybrid', 'study-m7', '{}', ?, ?, ?, 4, ?, 'concluded')`,
          'c'.repeat(64), T0, T0, 'd'.repeat(64),
        ),
      ).toThrow();
      expect(() =>
        sql.exec(
          `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending)
           VALUES ('iv-bad-ending', 'study-m7', ?, ?, 5, NULL, 'concluded')`,
          T0, T0,
        ),
      ).toThrow();
    });
  });
});


describe('migration 8: imported transcript recording offsets', () => {
  it('migrates 6 -> 7 -> 8 preserving Schema 7 imported turns, adds nullable offset_ms, and refuses a Schema 7 build reader', async () => {
    await runInDurableObject(scratchObject('migration-8'), (_instance, state) => {
      const sql = state.storage.sql;
      const conversion = conversionMigration(conversionInputsFromEnv(testEnv as never));
      const migration7 = POST_CONVERSION_MIGRATIONS.filter((migration) => migration.version === 7);
      const through7 = [...MIGRATIONS, conversion, ...migration7];
      const through8 = [...MIGRATIONS, conversion, ...POST_CONVERSION_MIGRATIONS];

      rewindTo(state, 5);
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversion])).toMatchObject({
        status: 'ready', storedVersion: 6, applied: [6],
      });
      expect(tableExists(state, 'imported_turns')).toBe(false);

      expect(applyMigrations(state.storage, through7)).toEqual({
        status: 'ready', storedVersion: 7, applied: [7],
      });
      sql.exec(
        `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Migration 8 project', ?, ?)`,
        DEFAULT_PROJECT_ID, T0, T0,
      );
      sql.exec(
        `INSERT INTO studies (id, revision, created_at, updated_at, project_id, next_interview_number) VALUES ('study-m8', 1, ?, ?, ?, 2)`,
        T0, T0, DEFAULT_PROJECT_ID,
      );
      sql.exec(
        `INSERT INTO interviews (id, study_id, created_at, completed_at, number) VALUES ('iv-m8', 'study-m8', ?, ?, 1)`,
        T0, T0,
      );
      sql.exec(
        `INSERT INTO imported_interviews (interview_id, study_id, idempotency_key, request_sha256, language, imported_at, imported_by)
         VALUES ('iv-m8', 'study-m8', 'm8-key', ?, 'en', ?, 'person-m8')`,
        'a'.repeat(64), T0,
      );
      sql.exec(
        `INSERT INTO imported_turns (interview_id, seq, role, speaker, text) VALUES
         ('iv-m8', 1, 'interviewer', 'Dr A', 'First question.'),
         ('iv-m8', 2, 'participant', 'P1', 'First answer.')`,
      );
      const before8 = sql.exec<Record<string, SqlStorageValue>>('SELECT * FROM imported_turns ORDER BY seq').toArray();
      expect(before8).toHaveLength(2);
      expect(Object.hasOwn(before8[0], 'offset_ms')).toBe(false);

      expect(applyMigrations(state.storage, through8)).toEqual({
        status: 'ready', storedVersion: 8, applied: [8],
      });
      const columns = sql
        .exec<{ name: string; type: string; required: number }>(`SELECT name, type, "notnull" AS required FROM pragma_table_info('imported_turns')`)
        .toArray();
      expect(columns.at(-1)).toEqual({ name: 'offset_ms', type: 'INTEGER', required: 0 });
      expect(sql.exec('SELECT seq, offset_ms FROM imported_turns ORDER BY seq').toArray()).toEqual([
        { seq: 1, offset_ms: null },
        { seq: 2, offset_ms: null },
      ]);
      expect(sql.exec('SELECT min_reader_version FROM schema_migrations WHERE version = 8').one())
        .toEqual({ min_reader_version: 8 });
      expect(applyMigrations(state.storage, through8)).toMatchObject({ status: 'ready', storedVersion: 8, applied: [] });

      sql.exec(`UPDATE imported_turns SET offset_ms = 872000 WHERE interview_id = 'iv-m8' AND seq = 2`);
      expect(applyMigrations(state.storage, through7)).toEqual({
        status: 'schema-unsupported', storedVersion: 8, reason: 'newer-incompatible',
      });
      expect(sql.exec('SELECT offset_ms FROM imported_turns WHERE interview_id = ? AND seq = 2', 'iv-m8').one())
        .toEqual({ offset_ms: 872000 });
    });
  });
});
