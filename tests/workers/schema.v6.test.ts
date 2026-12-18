// 6.0's tables against the real WorkspaceStore SQLite: the constraints that
// make wrong rows unwritable, migration 5 over a 5.4 database, migration 6
// in-place conversion, Format 3/4 backup import conversion, and resumption
// after a cut between units — with danglingReferences(sql) === {} verified.
import { describe, expect, it } from 'vitest';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { applyMigrations } from '../../cloudflare/workspace/migrate';
import { danglingReferences, transitionMaintenance } from '../../cloudflare/workspace/operator';
import {
  COPY_UNIT_ROWS,
  CopyCountMismatch,
  CURRENT_SCHEMA_VERSION,
  LINK_LABEL_SQL,
  MIGRATIONS,
  POST_CONVERSION_MIGRATIONS,
  UNDATED_LINK_LABEL,
  copyStep,
  migrationChecksum,
  type Migration,
  type MigrationStep,
} from '../../cloudflare/workspace/schema';
import {
  CONVERSION_VERSION,
  ConversionRefused,
  STUDIES_PER_UNIT,
  UNFILED_PROJECT_NAME,
  conversionMigration,
  type ConversionInputs,
} from '../../cloudflare/workspace/conversion';
import { BackupWriter, importManifestOf, type BackupChunkRecord } from '../../src/lib/backup/format';
import { upgradeProtocol } from '../../src/lib/protocol/upgrade';
import type { StudyConfig } from '../../src/types';
import { studyConfig, T0 } from './fixtures';
import { budget } from './conversationFixtures';
import { OWNER } from './peopleFixtures';
import { defaultLinkLabel } from '../../src/lib/storage/types';
import { rewindTo } from './migrationFixtures';
import { testEnv, workspaceStub } from './helpers';

const NOW = Date.UTC(2026, 10, 30, 12);
const OLD_EPOCH = `ep_${'0'.repeat(31)}f`;
const DEFAULT_MODEL = { provider: 'openai', model: 'gpt-default' } as const;

function scratch(label: string): DurableObjectStub {
  return testEnv.WORKSPACE_STORE.getByName(`v6-scratch-${label}`);
}

/** The real `upgradeProtocol`, recording the model each study was given; `failOnCall` cuts the run there. */
function upgrading(options: { failOnCall?: number } = {}): ConversionInputs & { calls: Array<{ id: string; model: string }> } {
  const calls: Array<{ id: string; model: string }> = [];
  return {
    calls,
    defaultModel: DEFAULT_MODEL,
    transport: 'cloudflare-gateway',
    readingLanguage: 'en',
    upgradeProtocol(config, inputs) {
      const protocol = upgradeProtocol(config, inputs);
      calls.push({ id: config.id, model: protocol.models.interview.model });
      if (calls.length === options.failOnCall) throw new Error('cut');
      return protocol;
    },
  };
}

/** The operator's freeze, as the upgrade runs under it. */
function freeze(sql: SqlStorage): void {
  sql.exec(`INSERT INTO workspace_meta (singleton, workspace_id, activated_epoch, maintenance_state, maintenance_version, mutation_seq, created_at, updated_at)
    VALUES (1, ?, ?, 'frozen', 1, 0, 1, 1)
    ON CONFLICT (singleton) DO UPDATE SET maintenance_state = 'frozen'`, testEnv.WORKSPACE_ID, OLD_EPOCH);
}

function config(id: string, overrides: Partial<StudyConfig> = {}): string {
  return JSON.stringify(studyConfig(id, { name: `Étude ${id}`, aiProvider: 'claude', aiModel: 'claude-fixture', linksEnabled: true, ...overrides }));
}

describe('6.0 tables refuse what must not be stored', () => {
  it('a study revision cannot be updated, a project has one owner, and an interview number is used once per study', async () => {
    await runInDurableObject(scratch('constraints'), (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO study_revisions VALUES ('s', 1, 1, NULL, '{}')`);
      expect(() => sql.exec(`UPDATE study_revisions SET protocol_json = '{"x":1}' WHERE study_id = 's'`)).toThrow(/insert-only/);
      expect(sql.exec(`SELECT protocol_json FROM study_revisions`).one()).toEqual({ protocol_json: '{}' });

      sql.exec(`INSERT INTO project_members VALUES ('p', 'a', 'owner'), ('p', 'b', 'write'), ('q', 'b', 'owner')`);
      expect(() => sql.exec(`UPDATE project_members SET role = 'owner' WHERE project_id = 'p' AND person_id = 'b'`)).toThrow(/UNIQUE/);
      expect(() => sql.exec(`INSERT INTO project_members VALUES ('p', 'c', 'owner')`)).toThrow(/UNIQUE/);

      const interview = (id: string, studyId: string, number: number) => sql.exec(
        `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number) VALUES (?, ?, '{}', 'f', 1, 1, ?)`,
        id, studyId, number,
      );
      interview('i-1', 's', 1);
      interview('i-2', 't', 1);
      expect(() => interview('i-3', 's', 1)).toThrow(/UNIQUE/);
    });
  });

  it('a passage is the model\'s (with its reading and reason) or a person\'s (placed, codebook code only), never both or neither', async () => {
    await runInDurableObject(scratch('passages'), (_instance, state) => {
      const sql = state.storage.sql;
      const passage = (id: string, values: Record<string, string | number | null>) => {
        const row = { id, interview_id: 'i', text: 'words', ...values };
        const columns = Object.keys(row);
        sql.exec(`INSERT INTO passages (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...Object.values(row));
      };
      const placed = { span_turn: 2, span_start: 0, span_end: 5 };
      passage('model-unplaced', { reading_id: 'r', model_reason: 'Why.', code_proposed: 'Weather' });
      passage('person', { added_by: 'p', ...placed, code_id: 'c' });

      expect(() => passage('both', { reading_id: 'r', added_by: 'p', model_reason: 'Why.', ...placed })).toThrow(/CHECK/);
      expect(() => passage('neither', { ...placed })).toThrow(/CHECK/);
      expect(() => passage('person-unplaced', { added_by: 'p' })).toThrow(/CHECK/);
      expect(() => passage('person-proposed', { added_by: 'p', ...placed, code_proposed: 'New' })).toThrow(/CHECK/);
      expect(() => passage('person-reason', { added_by: 'p', ...placed, model_reason: 'Why.' })).toThrow(/CHECK/);
      expect(() => passage('model-no-reason', { reading_id: 'r' })).toThrow(/CHECK/);
      expect(() => passage('empty-span', { added_by: 'p', span_turn: 2, span_start: 3, span_end: 3 })).toThrow(/CHECK/);
      expect(sql.exec('SELECT id FROM passages ORDER BY id').toArray()).toEqual([{ id: 'model-unplaced' }, { id: 'person' }]);
    });
  });
});

describe('migration 5 over a 5.4 database', () => {
  it('keeps every 5.x row as it was, labels each link by its creation date, and gives new columns their defaults', async () => {
    await runInDurableObject(scratch('from-5.4'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 4);
      sql.exec(`INSERT INTO studies VALUES ('s', ?, 2, 1, 2, 1, 1, 0)`, config('s'));
      sql.exec(`INSERT INTO interviews VALUES ('i', 's', '{"id":"i"}', 'f', 10, 11, 'session', 'link', 0, 2)`);
      sql.exec(`INSERT INTO participant_links VALUES ('link', 's', 2, ?, NULL, NULL)`, Date.UTC(2026, 11, 2, 23, 59));
      const before = {
        studies: sql.exec('SELECT * FROM studies').toArray(),
        interviews: sql.exec('SELECT * FROM interviews').toArray(),
        links: sql.exec('SELECT * FROM participant_links').toArray(),
      };

      expect(applyMigrations(state.storage)).toMatchObject({ status: 'ready', applied: [5] });
      expect(sql.exec('SELECT * FROM studies').toArray())
        .toEqual(before.studies.map((row) => ({ ...row, project_id: null, collecting: 'open', next_interview_number: 1 })));
      expect(sql.exec('SELECT * FROM interviews').toArray())
        .toEqual(before.interviews.map((row) => ({ ...row, number: null, session_digest: null, ending: null })));
      expect(sql.exec('SELECT * FROM participant_links').toArray())
        .toEqual(before.links.map((row) => ({ ...row, label: 'Link made 2 Dec 2026' })));
      expect(sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_next'`).one()).toEqual({ n: 0 });
    });
  });

  it('labels a 5.x link with the same words a link made today gets', async () => {
    await runInDurableObject(scratch('labels'), (_instance, state) => {
      const days = [Date.UTC(2024, 1, 29, 23, 59, 59, 999), Date.UTC(2026, 0, 1), Date.UTC(2026, 11, 31, 12)];
      for (let month = 0; month < 12; month += 1) days.push(Date.UTC(2025, month, 9 + month, 6));
      const labelOf = (createdAt: number) =>
        state.storage.sql.exec<{ label: string | null }>(`SELECT ${LINK_LABEL_SQL} AS label FROM (SELECT ? AS created_at)`, createdAt).one().label;
      for (const createdAt of days) expect(labelOf(createdAt)).toBe(defaultLinkLabel(createdAt));
      expect(labelOf(Date.UTC(10000, 0, 1))).toBe(UNDATED_LINK_LABEL);
    });
  });

  it('stops before replacing anything when a copy holds a different number of rows than its table', async () => {
    await runInDurableObject(scratch('short-copy'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 4);
      sql.exec(`INSERT INTO interviews VALUES (NULL, 's', '{}', 'f', 1, 1, NULL, NULL, 0, NULL), ('i', 's', '{}', 'f', 2, 2, NULL, NULL, 0, NULL)`);

      expect(() => applyMigrations(state.storage)).toThrow(CopyCountMismatch);
      expect(() => applyMigrations(state.storage)).toThrow('it holds 2 rows and its copy 1');
      expect(sql.exec('SELECT COUNT(*) AS n FROM interviews').one()).toEqual({ n: 2 });
      expect(sql.exec(`SELECT name FROM pragma_table_info('interviews') WHERE name = 'number'`).toArray()).toEqual([]);
      expect(sql.exec('SELECT MAX(version) AS v FROM schema_migrations').one()).toEqual({ v: 4 });
    });
  });

  it('refuses to resume a half-done step under different SQL, or at a step past the last', async () => {
    await runInDurableObject(scratch('changed-step'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 4);
      const five = MIGRATIONS[4];
      if (!('steps' in five)) throw new Error('migration 5 is a step migration');
      sql.exec(`INSERT INTO schema_migration_progress VALUES (5, ?, 2, 'i-0001')`, migrationChecksum(five));
      const changed: Migration = {
        ...five,
        steps: five.steps.map((step) => step.name !== 'copy interviews' ? step : copyStep(step.name, 'interviews', 'interviews_next',
          'id, study_id, record_json, fingerprint, created_at, completed_at, participant_session_id, link_id, sample_fixture, study_revision',
          'length(record_json)')),
      };
      expect(applyMigrations(state.storage, [...MIGRATIONS.slice(0, 4), changed]))
        .toMatchObject({ status: 'schema-unsupported', reason: 'checksum-mismatch' });

      sql.exec(`UPDATE schema_migration_progress SET step = ?`, five.steps.length);
      expect(applyMigrations(state.storage)).toMatchObject({ status: 'schema-unsupported', reason: 'progress-invalid' });
    });
  });

  it('resumes after a cut between two units of a copy, copying no row twice', async () => {
    await runInDurableObject(scratch('cut-5'), (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 4);
      const total = COPY_UNIT_ROWS + 50;
      for (let index = 0; index < total; index += 1) {
        sql.exec(`INSERT INTO interviews VALUES (?, 's', '{}', 'f', ?, ?, NULL, NULL, 0, NULL)`, `i-${String(index).padStart(4, '0')}`, index, index);
      }
      const five = MIGRATIONS[4];
      if (!('steps' in five)) throw new Error('migration 5 is a step migration');
      let copies = 0;
      const cut: Migration = {
        ...five,
        steps: five.steps.map((step): MigrationStep => step.name !== 'copy interviews' ? step : {
          ...step,
          run(stepSql, cursor, now) {
            copies += 1;
            if (copies === 2) throw new Error('cut');
            return step.run(stepSql, cursor, now);
          },
        }),
      };
      expect(() => applyMigrations(state.storage, [...MIGRATIONS.slice(0, 4), cut])).toThrow('cut');
      expect(sql.exec('SELECT version, step, cursor FROM schema_migration_progress').toArray())
        .toEqual([{ version: 5, step: 2, cursor: `i-${String(COPY_UNIT_ROWS - 1).padStart(4, '0')}` }]);
      expect(sql.exec('SELECT COUNT(*) AS n FROM interviews_next').one()).toEqual({ n: COPY_UNIT_ROWS });

      expect(applyMigrations(state.storage)).toMatchObject({ status: 'ready', applied: [5] });
      expect(sql.exec('SELECT COUNT(*) AS n FROM interviews').one()).toEqual({ n: total });
      expect(sql.exec('SELECT * FROM schema_migration_progress').toArray()).toEqual([]);
      expect(sql.exec('SELECT checksum FROM schema_migrations WHERE version = 5').one()).toEqual({ checksum: migrationChecksum(five) });
    });
  });

  it('refuses a part-applied migration this build does not know', async () => {
    await runInDurableObject(scratch('unknown-progress'), (_instance, state) => {
      rewindTo(state, 5);
      state.storage.sql.exec(`INSERT INTO schema_migration_progress VALUES (99, 'fnv1a:00000000', 0, NULL)`);
      expect(applyMigrations(state.storage)).toMatchObject({ status: 'schema-unsupported', reason: 'newer-incompatible' });
    });
  });
});

/** A 5.4 operator backup (format 4) of a small installation. */
async function fiveFourBackup(): Promise<{ manifest: ReturnType<typeof importManifestOf>; chunks: BackupChunkRecord[] }> {
  const watermark = { maintenanceVersion: 2, mutationSeq: 9 };
  const writer = new BackupWriter({
    schemaVersion: 4, formatVersion: 4, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark,
  });
  const record = (id: string, studyId: string) => JSON.stringify({
    id, studyId, studyName: 'Étude', participantProfile: { id: `p-${id}`, fields: [], rawContext: '', timestamp: NOW },
    transcript: [{ id: 'm-1', role: 'user', content: 'words', timestamp: NOW }], synthesis: null,
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    createdAt: NOW, completedAt: NOW, status: 'completed',
  });
  const study = (id: string, revision: number, configJson: string) => ({
    id, config_json: configJson, revision, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0,
  });
  const interview = (id: string, studyId: string, createdAt: number) => ({
    id, study_id: studyId, record_json: record(id, studyId), fingerprint: 'a'.repeat(64), created_at: createdAt, completed_at: createdAt,
    participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null,
  });
  const chunks = [
    await writer.chunk('workspace_meta', [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 2, mutation_seq: 9, created_at: 1, updated_at: 1,
    }], watermark),
    await writer.chunk('studies', [
      study('s-filed', 1, config('s-filed', { linksEnabled: false })),
      study('s-no-model', 1, config('s-no-model', { aiProvider: undefined, aiModel: undefined })),
      study('s-open', 2, config('s-open')),
    ], watermark),
    await writer.chunk('interviews', [
      interview('iv-b', 's-open', NOW), interview('iv-a', 's-open', NOW), interview('iv-z', 's-open', NOW - 1),
      interview('iv-filed', 's-filed', NOW),
    ], watermark),
    await writer.chunk('participant_links', [
      { id: '1'.repeat(64), study_id: 's-open', study_revision: 1, created_at: Date.UTC(2026, 5, 1), expires_at: null, revoked_at: null },
    ], watermark),
    await writer.chunk('consents', [{ session_digest: 'd'.repeat(64), study_id: 's-open', record_json: '{}', expires_at: NOW + 1 }], watermark),
    await writer.chunk('projects', [{ id: '00000000-0000-4000-8000-00000000000a', name: 'Filed', created_at: NOW, updated_at: NOW }], watermark),
    await writer.chunk('study_projects', [{ study_id: 's-filed', project_id: '00000000-0000-4000-8000-00000000000a' }], watermark),
  ];
  return { manifest: importManifestOf((await writer.finish()).manifest.manifest), chunks };
}

describe('the conversion of a 5.4 installation (migration 6 & format 4 import)', () => {
  it('converts a 5.4 format-4 backup on finalize: files unfiled studies, writes each study as a revision, numbers interviews, drops 5.x tables, and leaves zero dangling references', async () => {
    await reset();
    const stub = workspaceStub();
    const meta = await runInDurableObject(stub, (_instance, state) => state.storage.sql
      .exec<{ maintenance_version: number }>('SELECT maintenance_version FROM workspace_meta').one());
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: meta.maintenance_version, nextState: 'recovery', now: NOW }))
      .toMatchObject({ status: 'transitioned' });
    const backup = await fiveFourBackup();
    for (const chunk of backup.chunks) {
      expect(await stub.importBackupChunk({ manifest: backup.manifest, chunk, now: NOW })).toMatchObject({ status: 'accepted' });
    }
    expect(await stub.importBackupChunk({ manifest: backup.manifest, chunk: null, finalize: true, now: NOW })).toMatchObject({ status: 'finalized' });

    const result = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(danglingReferences(sql)).toEqual({});
      return {
        projects: sql.exec('SELECT id, name FROM projects ORDER BY name').toArray(),
        studies: sql.exec('SELECT * FROM studies ORDER BY id').toArray(),
        revisions: sql.exec<{ study_id: string; revision: number; created_by: string | null; protocol_json: string }>(
          'SELECT study_id, revision, created_by, protocol_json FROM study_revisions ORDER BY study_id').toArray()
          .map(({ protocol_json, ...row }) => {
            const protocol = JSON.parse(protocol_json) as { name: string; models: { interview: { model: string } } };
            return { ...row, name: protocol.name, model: protocol.models.interview.model };
          }),
        numbers: sql.exec('SELECT id, number FROM interviews ORDER BY id').toArray(),
        link: sql.exec('SELECT label, revoked_at FROM participant_links').one(),
        gone: sql.exec(`SELECT name FROM sqlite_master WHERE name IN ('consents', 'study_projects', 'login_attempts', '_import_studies', '_import_study_projects')`).toArray(),
      };
    });
    await reset();

    const unfiled = result.projects.find((project) => project.name === UNFILED_PROJECT_NAME)!;
    expect(result.projects.map((project) => project.name)).toEqual(['Filed', UNFILED_PROJECT_NAME]);
    expect(result.studies).toEqual([
      {
        id: 's-filed', revision: 2, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: '00000000-0000-4000-8000-00000000000a', collecting: 'paused', next_interview_number: 2,
      },
      {
        id: 's-no-model', revision: 2, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: unfiled.id, collecting: 'paused', next_interview_number: 1,
      },
      {
        id: 's-open', revision: 3, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: unfiled.id, collecting: 'open', next_interview_number: 4,
      },
    ]);
    expect(result.revisions).toEqual([
      { study_id: 's-filed', revision: 2, created_by: null, name: 'Étude s-filed', model: 'claude-fixture' },
      { study_id: 's-no-model', revision: 2, created_by: null, name: 'Étude s-no-model', model: 'gpt-6.2-sol' },
      { study_id: 's-open', revision: 3, created_by: null, name: 'Étude s-open', model: 'claude-fixture' },
    ]);
    expect(result.numbers).toEqual([
      { id: 'iv-a', number: 2 }, { id: 'iv-b', number: 3 }, { id: 'iv-filed', number: 1 }, { id: 'iv-z', number: 1 },
    ]);
    expect(result.link).toEqual({ label: 'Link made 1 Jun 2026', revoked_at: null });
    expect(result.gone).toEqual([]);
  });

  it('touches nothing in a workspace that is not frozen, and runs on an empty one', async () => {
    await runInDurableObject(scratch('open-6'), (_instance, state) => {
      rewindTo(state, 5);
      const sql = state.storage.sql;
      freeze(sql);
      sql.exec(`UPDATE workspace_meta SET maintenance_state = 'open'`);
      sql.exec(`INSERT INTO studies (id, config_json, revision, created_at, updated_at) VALUES ('s', ?, 1, 1, 1)`, config('s'));
      expect(() => applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(upgrading())], NOW)).toThrow(ConversionRefused);
      expect(sql.exec('SELECT revision, config_json IS NOT NULL AS kept FROM studies').one()).toEqual({ revision: 1, kept: 1 });
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: 0 });
      expect(sql.exec('SELECT COUNT(*) AS n FROM schema_migration_progress').one()).toEqual({ n: 0 });
    });
    await runInDurableObject(scratch('empty-6'), (_instance, state) => {
      rewindTo(state, 5);
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(upgrading()), ...POST_CONVERSION_MIGRATIONS], NOW))
        .toMatchObject({ status: 'ready', applied: [CONVERSION_VERSION, 7, CURRENT_SCHEMA_VERSION] });
      expect(danglingReferences(state.storage.sql)).toEqual({});
    });
  });

  it('initialization resumes a committed conversion unit with its original installation settings', async () => {
    await reset();
    const stub = workspaceStub();
    await runInDurableObject(stub, async (instance, state) => {
      rewindTo(state, 5);
      state.storage.kv.delete('conversion.inputs');
      state.storage.kv.delete('conversion.legacy-analysis-retired');
      const sql = state.storage.sql;
      freeze(sql);
      sql.exec('UPDATE workspace_meta SET activated_epoch = ?', testEnv.ANALYSIS_RECOVERY_EPOCH);
      for (let i = 0; i <= STUDIES_PER_UNIT; i++) {
        const id = String(i).padStart(3, '0');
        sql.exec('INSERT INTO studies (id, config_json, revision, created_at, updated_at) VALUES (?, ?, 1, 1, 1)',
          id, JSON.stringify({ id, name: id }));
      }
      sql.exec(`INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at)
        VALUES ('iv', '000', ?, 'f', 1, 1)`, JSON.stringify({
        id: 'iv', studyId: '000', status: 'completed', createdAt: 1, completedAt: 1,
        transcript: [{ id: 'm', role: 'user', content: 'Synthetic answer', timestamp: 1 }],
      }));
      sql.exec(`INSERT INTO analysis (interview_id, status, current_generation, attempts, last_attempt_at, updated_at)
        VALUES ('iv', 'pending', 1, 0, 1, 1)`);
      sql.exec(`INSERT INTO analysis_jobs (job_id, interview_id, generation, recovery_epoch, state, input_json,
        requested_provider, requested_model, allocated_at, updated_at, dispatch_state, next_due_at)
        VALUES ('job', 'iv', 1, ?, 'pending', '{}', 'openai', 'model', 1, 1, 'sent', 1)`, OLD_EPOCH);
      sql.exec(`CREATE TRIGGER cut BEFORE INSERT ON study_revisions WHEN NEW.study_id = '${String(STUDIES_PER_UNIT).padStart(3, '0')}'
        BEGIN SELECT RAISE(ABORT, 'cut between units'); END`);
      const object = instance as unknown as { env: Record<string, unknown>; initState: unknown };
      object.env = { ...object.env, ANALYSIS_LANGUAGE: 'fr' };
      object.initState = { status: 'unconfigured' };
      await expect(instance.readiness()).rejects.toThrow('cut between units');
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: STUDIES_PER_UNIT });
      expect(sql.exec('SELECT version FROM schema_migration_progress').one()).toEqual({ version: 6 });
      sql.exec('DROP TRIGGER cut');
    });
    await evictDurableObject(stub);
    expect(await stub.readiness()).toEqual({ status: 'ready', maintenance: 'frozen' });
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(sql.exec(`SELECT DISTINCT json_extract(protocol_json, '$.reading.language') AS language FROM study_revisions`).toArray())
        .toEqual([{ language: 'fr' }]);
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: STUDIES_PER_UNIT + 1 });
      expect(sql.exec('SELECT state, next_due_at FROM analysis_jobs').one()).toEqual({ state: 'recovery-required', next_due_at: null });
      expect(sql.exec('SELECT status, recovery_required FROM analysis').one()).toEqual({ status: 'failed', recovery_required: 1 });
      expect(danglingReferences(sql)).toEqual({});
    });
    expect(await stub.bootstrapOwner({ email: OWNER.email, now: T0 })).toMatchObject({ status: 'created' });
    expect(await stub.transitionMaintenance({ expectedState: 'frozen', expectedVersion: 1, nextState: 'open', now: T0 }))
      .toMatchObject({ status: 'transitioned' });
    expect(await stub.requestReading({ actor: OWNER, interviewId: 'iv', expectedGeneration: 0,
      idempotencyKey: 'fresh-reading-after-upgrade', budget: budget(), now: T0 }))
      .toMatchObject({ status: 'accepted', generation: 1 });
  });

  it('resumes after a cut between two units, converting no study twice', async () => {
    await runInDurableObject(scratch('cut-6'), (_instance, state) => {
      rewindTo(state, 5);
      const sql = state.storage.sql;
      freeze(sql);
      const total = STUDIES_PER_UNIT + 5;
      for (let index = 0; index < total; index += 1) {
        const id = `s-${String(index).padStart(3, '0')}`;
        sql.exec(`INSERT INTO studies (id, config_json, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)`, id, config(id), index, index);
      }
      const failing = upgrading({ failOnCall: STUDIES_PER_UNIT + 2 });
      expect(() => applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(failing)], NOW)).toThrow('cut');
      expect(sql.exec('SELECT version, step FROM schema_migration_progress').toArray()).toEqual([{ version: CONVERSION_VERSION, step: 1 }]);
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: STUDIES_PER_UNIT });

      const otherDefault = { ...upgrading(), defaultModel: { provider: 'openai', model: 'gpt-other' } } as const;
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(otherDefault)], NOW))
        .toMatchObject({ status: 'schema-unsupported', reason: 'checksum-mismatch' });

      const rest = upgrading();
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(rest), ...POST_CONVERSION_MIGRATIONS], NOW))
        .toMatchObject({ status: 'ready', applied: [CONVERSION_VERSION, 7, CURRENT_SCHEMA_VERSION] });
      expect(rest.calls).toHaveLength(total - STUDIES_PER_UNIT);
      expect(sql.exec('SELECT COUNT(*) AS n, MIN(revision) AS low, MAX(revision) AS high FROM study_revisions').one())
        .toEqual({ n: total, low: 2, high: 2 });
      expect(danglingReferences(sql)).toEqual({});
    });
  });
});

type Row = Record<string, string | number | null>;

function releasedRows(): Record<string, Row[]> {
  const record = (id: string, studyId: string) => JSON.stringify({
    id, studyId, studyName: 'Étude', participantProfile: { id: `p-${id}`, fields: [], rawContext: '', timestamp: NOW },
    transcript: [{ id: 'm-1', role: 'user', content: 'Des mots — 言葉', timestamp: NOW }], synthesis: null,
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    createdAt: NOW, completedAt: NOW, status: 'completed',
  });
  const study = (id: string, revision: number, configJson: string): Row => ({
    id, config_json: configJson, revision, created_at: NOW, updated_at: NOW, interview_count: 0, is_locked: 0, sample_fixture: 0,
  });
  const interview = (id: string, studyId: string, createdAt: number): Row => ({
    id, study_id: studyId, record_json: record(id, studyId), fingerprint: 'a'.repeat(64), created_at: createdAt, completed_at: createdAt,
    participant_session_id: null, link_id: null, sample_fixture: 0, study_revision: null,
  });
  const link = (digit: string, revision: number, revokedAt: number | null): Row => ({
    id: digit.repeat(64), study_id: 's-two', study_revision: revision, created_at: Date.UTC(2026, 2, 14), expires_at: null, revoked_at: revokedAt,
  });
  return {
    workspace_meta: [{
      singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH, maintenance_state: 'frozen',
      maintenance_version: 3, mutation_seq: 7, created_at: 1, updated_at: 1,
    }],
    studies: [study('s-paused', 1, config('s-paused', { linksEnabled: false })), study('s-two', 2, config('s-two'))],
    interviews: [
      interview('iv-2', 's-two', NOW), interview('iv-1', 's-two', NOW), interview('iv-0', 's-two', NOW - 1),
      interview('iv-p', 's-paused', NOW),
    ],
    participant_links: [link('1', 1, null), link('2', 2, null), link('3', 1, NOW - 5)],
    consents: [{ session_digest: 'd'.repeat(64), study_id: 's-two', record_json: '{}', expires_at: NOW + 1 }],
    projects: [{ id: '00000000-0000-4000-8000-0000000000aa', name: 'Filed', created_at: NOW, updated_at: NOW }],
    study_projects: [{ study_id: 's-paused', project_id: '00000000-0000-4000-8000-0000000000aa' }],
  };
}

function insertRow(sql: SqlStorage, table: string, row: Row): void {
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, ...columns.map((column) => row[column]));
}

function converted(sql: SqlStorage) {
  return {
    studies: sql.exec(`SELECT s.id, s.revision, s.collecting, s.next_interview_number, p.name AS project
      FROM studies s JOIN projects p ON p.id = s.project_id ORDER BY s.id`).toArray(),
    revisions: sql.exec('SELECT study_id, revision, created_by FROM study_revisions ORDER BY study_id').toArray(),
    numbers: sql.exec('SELECT id, number FROM interviews ORDER BY id').toArray(),
    links: sql.exec('SELECT substr(id, 1, 1) AS link, revoked_at IS NOT NULL AS revoked, label FROM participant_links ORDER BY id').toArray(),
  };
}

describe('a released 5.4.x installation (schema and format 3)', () => {
  const expected = {
    studies: [
      { id: 's-paused', revision: 2, collecting: 'paused', next_interview_number: 2, project: 'Filed' },
      { id: 's-two', revision: 3, collecting: 'open', next_interview_number: 4, project: UNFILED_PROJECT_NAME },
    ],
    revisions: [{ study_id: 's-paused', revision: 2, created_by: null }, { study_id: 's-two', revision: 3, created_by: null }],
    numbers: [{ id: 'iv-0', number: 1 }, { id: 'iv-1', number: 2 }, { id: 'iv-2', number: 3 }, { id: 'iv-p', number: 1 }],
    links: [
      { link: '1', revoked: 1, label: 'Link made 14 Mar 2026' },
      { link: '2', revoked: 0, label: 'Link made 14 Mar 2026' },
      { link: '3', revoked: 1, label: 'Link made 14 Mar 2026' },
    ],
  };

  it('upgrades in place through migrations 4, 5 and the conversion with zero dangling references', async () => {
    const result = await runInDurableObject(scratch('released-live'), async (_instance, state) => {
      const sql = state.storage.sql;
      rewindTo(state, 3);
      for (const [table, rows] of Object.entries(releasedRows())) for (const row of rows) insertRow(sql, table, row);
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(upgrading()), ...POST_CONVERSION_MIGRATIONS], NOW))
        .toMatchObject({ status: 'ready', applied: [4, 5, CONVERSION_VERSION, 7, CURRENT_SCHEMA_VERSION] });
      expect(danglingReferences(sql)).toEqual({});

      const ws = { sql, storage: state.storage, env: { ...testEnv, ANALYSIS_RECOVERY_EPOCH: OLD_EPOCH }, objectName: testEnv.WORKSPACE_ID };
      const reopen = { expectedState: 'frozen', expectedVersion: 3, nextState: 'open', now: NOW } as const;
      expect(await transitionMaintenance(ws, reopen)).toEqual({ status: 'no-installation-owner' });
      sql.exec(`INSERT INTO people (id, email, name, installation_owner, created_at) VALUES ('p-1', 'admin@example.edu', NULL, 1, ?)`, NOW);
      expect(await transitionMaintenance(ws, reopen)).toMatchObject({ status: 'transitioned', state: 'open' });
      return converted(sql);
    });
    expect(result).toEqual(expected);
  });

  it('restores from its format-3 backup and converts on finalize to the same installation with zero dangling references', async () => {
    await reset();
    const stub = workspaceStub();
    const meta = await runInDurableObject(stub, (_instance, state) => state.storage.sql
      .exec<{ maintenance_version: number }>('SELECT maintenance_version FROM workspace_meta').one());
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: meta.maintenance_version, nextState: 'recovery', now: NOW }))
      .toMatchObject({ status: 'transitioned' });
    const rows = releasedRows();
    const watermark = { maintenanceVersion: 3, mutationSeq: 7 };
    const writer = new BackupWriter({ schemaVersion: 3, formatVersion: 3, sourceWorkspaceId: testEnv.WORKSPACE_ID, exportedAt: NOW, watermark });
    const chunks: BackupChunkRecord[] = [];
    for (const [family, familyRows] of Object.entries(rows)) chunks.push(await writer.chunk(family, familyRows, watermark));
    const manifest = importManifestOf((await writer.finish()).manifest.manifest);
    for (const chunk of chunks) expect(await stub.importBackupChunk({ manifest, chunk, now: NOW })).toMatchObject({ status: 'accepted' });
    expect(await stub.importBackupChunk({ manifest, chunk: null, finalize: true, now: NOW })).toMatchObject({ status: 'finalized' });

    const result = await runInDurableObject(stub, (_instance, state) => {
      expect(danglingReferences(state.storage.sql)).toEqual({});
      return converted(state.storage.sql);
    });
    await reset();
    expect(result).toEqual(expected);
  });
});

describe('a 5.x study holding only an id and a name', () => {
  it('converts with the rest, paused, and does not stop the installation; so does a study naming a provider 5.4 did not know', async () => {
    await runInDurableObject(scratch('bare-6'), (_instance, state) => {
      rewindTo(state, 5);
      const sql = state.storage.sql;
      freeze(sql);
      sql.exec(`INSERT INTO studies (id, config_json, revision, created_at, updated_at) VALUES
        ('s-bare', '{"id":"s-bare","name":"Bare"}', 1, 1, 1), ('s-full', ?, 1, 1, 1), ('s-unknown', ?, 1, 1, 1)`,
        config('s-full'), JSON.stringify({ ...JSON.parse(config('s-unknown')), aiProvider: 'acme', aiModel: 'acme-1' }));
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(upgrading()), ...POST_CONVERSION_MIGRATIONS], NOW))
        .toMatchObject({ status: 'ready', applied: [CONVERSION_VERSION, 7, CURRENT_SCHEMA_VERSION] });
      expect(sql.exec('SELECT id, collecting FROM studies ORDER BY id').toArray()).toEqual([
        { id: 's-bare', collecting: 'paused' }, { id: 's-full', collecting: 'open' }, { id: 's-unknown', collecting: 'paused' },
      ]);
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: 3 });
      expect(danglingReferences(sql)).toEqual({});
    });
  });
});
