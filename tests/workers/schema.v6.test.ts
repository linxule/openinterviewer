// 6.0's tables against the real WorkspaceStore SQLite: the constraints that
// make wrong rows unwritable, migration 5 over a 5.4 database, the
// conversion of a 5.4 backup, and resumption after a cut between units.
import { describe, expect, it } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { applyMigrations } from '../../cloudflare/workspace/migrate';
import { COPY_UNIT_ROWS, LINK_LABEL_SQL, MIGRATIONS, migrationChecksum, type Migration, type MigrationStep } from '../../cloudflare/workspace/schema';
import {
  CONVERSION_VERSION,
  STUDIES_PER_UNIT,
  UNFILED_PROJECT_NAME,
  conversionMigration,
  type ConversionInputs,
} from '../../cloudflare/workspace/conversion';
import { BackupWriter, importManifestOf, type BackupChunkRecord } from '../../src/lib/backup/format';
import { upgradeProtocol } from '../../src/lib/protocol/upgrade';
import type { StudyConfig } from '../../src/types';
import { studyConfig } from './fixtures';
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
      for (const createdAt of days) {
        const { label } = state.storage.sql.exec<{ label: string }>(`SELECT ${LINK_LABEL_SQL} AS label FROM (SELECT ? AS created_at)`, createdAt).one();
        expect(label).toBe(defaultLinkLabel(createdAt));
      }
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
          name: step.name,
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
    await writer.chunk('workspace_meta', [{ singleton: 1, workspace_id: testEnv.WORKSPACE_ID, activated_epoch: OLD_EPOCH,
      maintenance_state: 'frozen', maintenance_version: 2, mutation_seq: 9, created_at: 1, updated_at: 1 }], watermark),
    await writer.chunk('studies', [
      study('s-filed', 1, config('s-filed', { linksEnabled: false })),
      study('s-no-model', 1, config('s-no-model', { aiProvider: undefined, aiModel: undefined })),
      study('s-open', 2, config('s-open')),
    ], watermark),
    // Two interviews created at the same moment are ordered by id.
    await writer.chunk('interviews', [
      interview('iv-b', 's-open', NOW), interview('iv-a', 's-open', NOW), interview('iv-z', 's-open', NOW - 1),
      interview('iv-filed', 's-filed', NOW),
    ], watermark),
    // Behind its study's revision but valid in 5.4: it stays valid.
    await writer.chunk('participant_links', [
      { id: '1'.repeat(64), study_id: 's-open', study_revision: 1, created_at: Date.UTC(2026, 5, 1), expires_at: null, revoked_at: null },
    ], watermark),
    await writer.chunk('consents', [{ session_digest: 'd'.repeat(64), study_id: 's-open', record_json: '{}', expires_at: NOW + 1 }], watermark),
    await writer.chunk('projects', [{ id: '00000000-0000-4000-8000-00000000000a', name: 'Filed', created_at: NOW, updated_at: NOW }], watermark),
    await writer.chunk('study_projects', [{ study_id: 's-filed', project_id: '00000000-0000-4000-8000-00000000000a' }], watermark),
  ];
  return { manifest: importManifestOf((await writer.finish()).manifest.manifest), chunks };
}

describe('the conversion of a 5.4 installation (migration 6)', () => {
  it('files unfiled studies in one project, writes each study as a revision, numbers interviews by creation order, and drops 5.x tables', async () => {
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

    const inputs = upgrading();
    const result = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(sql.exec('SELECT label, revoked_at FROM participant_links').one()).toEqual({ label: 'Link made 1 Jun 2026', revoked_at: null });
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(inputs)], NOW))
        .toMatchObject({ status: 'ready', applied: [CONVERSION_VERSION] });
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
        link: sql.exec('SELECT revoked_at FROM participant_links').one(),
        gone: sql.exec(`SELECT name FROM sqlite_master WHERE name IN ('consents', 'study_projects', 'login_attempts')`).toArray(),
      };
    });
    await reset();

    const unfiled = result.projects.find((project) => project.name === UNFILED_PROJECT_NAME)!;
    expect(result.projects.map((project) => project.name)).toEqual(['Filed', UNFILED_PROJECT_NAME]);
    expect(result.studies).toEqual([
      { id: 's-filed', revision: 2, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: '00000000-0000-4000-8000-00000000000a', collecting: 'paused', next_interview_number: 2 },
      // 5.4 refused to run a study with no model: it gets the default and waits, paused.
      { id: 's-no-model', revision: 2, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: unfiled.id, collecting: 'paused', next_interview_number: 1 },
      { id: 's-open', revision: 3, created_at: NOW, updated_at: NOW, sample_fixture: 0,
        project_id: unfiled.id, collecting: 'open', next_interview_number: 4 },
    ]);
    expect(result.revisions).toEqual([
      { study_id: 's-filed', revision: 2, created_by: null, name: 'Étude s-filed', model: 'claude-fixture' },
      { study_id: 's-no-model', revision: 2, created_by: null, name: 'Étude s-no-model', model: DEFAULT_MODEL.model },
      { study_id: 's-open', revision: 3, created_by: null, name: 'Étude s-open', model: 'claude-fixture' },
    ]);
    expect(inputs.calls).toEqual([
      { id: 's-filed', model: 'claude-fixture' }, { id: 's-no-model', model: DEFAULT_MODEL.model }, { id: 's-open', model: 'claude-fixture' },
    ]);
    expect(result.numbers).toEqual([
      { id: 'iv-a', number: 2 }, { id: 'iv-b', number: 3 }, { id: 'iv-filed', number: 1 }, { id: 'iv-z', number: 1 },
    ]);
    expect(result.link).toEqual({ revoked_at: null });
    expect(result.gone).toEqual([]);
  });

  it('resumes after a cut between two units, converting no study twice', async () => {
    await runInDurableObject(scratch('cut-6'), (_instance, state) => {
      const sql = state.storage.sql;
      const total = STUDIES_PER_UNIT + 5;
      for (let index = 0; index < total; index += 1) {
        const id = `s-${String(index).padStart(3, '0')}`;
        sql.exec(`INSERT INTO studies (id, config_json, revision, created_at, updated_at) VALUES (?, ?, 1, ?, ?)`, id, config(id), index, index);
      }
      const failing = upgrading({ failOnCall: STUDIES_PER_UNIT + 2 });
      expect(() => applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(failing)], NOW)).toThrow('cut');
      expect(sql.exec('SELECT version, step FROM schema_migration_progress').toArray()).toEqual([{ version: CONVERSION_VERSION, step: 1 }]);
      expect(sql.exec('SELECT COUNT(*) AS n FROM study_revisions').one()).toEqual({ n: STUDIES_PER_UNIT });

      const rest = upgrading();
      expect(applyMigrations(state.storage, [...MIGRATIONS, conversionMigration(rest)], NOW))
        .toMatchObject({ status: 'ready', applied: [CONVERSION_VERSION] });
      expect(rest.calls).toHaveLength(total - STUDIES_PER_UNIT);
      expect(sql.exec('SELECT COUNT(*) AS n, MIN(revision) AS low, MAX(revision) AS high FROM study_revisions').one())
        .toEqual({ n: total, low: 2, high: 2 });
    });
  });
});
