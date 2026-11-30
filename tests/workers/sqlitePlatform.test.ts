// SQLite behaviour of the Durable Object that the workspace schema relies on:
// an insert-only table enforced by a trigger (and what it does not stop), and ALTER TABLE ... DROP COLUMN
// on the populated studies table.
import { describe, expect, it } from 'vitest';
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { testEnv } from './helpers';
import { rewindTo } from './migrationFixtures';

/** A second object of the namespace: migrations run, but it never initializes as the workspace. */
function scratchObject(label: string): DurableObjectStub {
  return testEnv.WORKSPACE_STORE.getByName(`sqlite-platform-${label}`);
}

describe('Durable Object SQLite', () => {
  it('a trigger refuses UPDATE on an insert-only table, rolls back its transaction, and survives eviction', async () => {
    const stub = scratchObject('trigger');
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec(`CREATE TABLE revisions (
        study_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        protocol_json TEXT NOT NULL,
        PRIMARY KEY (study_id, revision)
      )`);
      sql.exec(`CREATE TRIGGER revisions_insert_only BEFORE UPDATE ON revisions
        BEGIN SELECT RAISE(ABORT, 'revisions are insert-only'); END`);
      sql.exec(`INSERT INTO revisions VALUES ('s', 1, '{"v":1}')`);

      expect(() => sql.exec(`UPDATE revisions SET protocol_json = '{"v":2}' WHERE study_id = 's'`))
        .toThrow(/revisions are insert-only/);
      expect(() => state.storage.transactionSync(() => {
        sql.exec(`INSERT INTO revisions VALUES ('s', 2, '{"v":2}')`);
        sql.exec(`UPDATE revisions SET protocol_json = '{}' WHERE revision = 1`);
      })).toThrow(/revisions are insert-only/);
      expect(sql.exec('SELECT revision, protocol_json FROM revisions').toArray())
        .toEqual([{ revision: 1, protocol_json: '{"v":1}' }]);

      // The trigger stops UPDATE only. A plain INSERT of a stored revision fails on the
      // key; INSERT OR REPLACE deletes and re-inserts it unseen, so the writers never use it.
      expect(() => sql.exec(`INSERT INTO revisions VALUES ('s', 1, '{"v":"again"}')`)).toThrow(/UNIQUE constraint failed/);
      sql.exec(`INSERT OR REPLACE INTO revisions VALUES ('s', 1, '{"v":"replaced"}')`);
      expect(sql.exec('SELECT protocol_json FROM revisions').one()).toEqual({ protocol_json: '{"v":"replaced"}' });

      sql.exec(`INSERT INTO revisions VALUES ('s', 2, '{"v":2}')`);
      sql.exec(`DELETE FROM revisions WHERE study_id = 's'`);
      expect(sql.exec('SELECT COUNT(*) AS n FROM revisions').one()).toEqual({ n: 0 });
      sql.exec(`INSERT INTO revisions VALUES ('s', 1, '{"v":1}')`);
    });

    await evictDurableObject(stub);
    await runInDurableObject(stub, (_instance, state) => {
      expect(() => state.storage.sql.exec(`UPDATE revisions SET revision = 9`)).toThrow(/revisions are insert-only/);
    });
  });

  it('drops config_json, is_locked and interview_count from the populated studies table and keeps its rows', async () => {
    await runInDurableObject(scratchObject('drop-column'), (_instance, state) => {
      rewindTo(state, 4);
      const sql = state.storage.sql;
      const columns = () => sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('studies')`).toArray().map((row) => row.name);
      sql.exec(`INSERT INTO studies (id, config_json, revision, created_at, updated_at, interview_count, is_locked, sample_fixture)
        VALUES ('a', '{"name":"A"}', 3, 10, 20, 2, 1, 0), ('b', '{"name":"B"}', 1, 11, 21, 0, 0, 1)`);

      sql.exec('ALTER TABLE studies DROP COLUMN config_json');
      sql.exec('ALTER TABLE studies DROP COLUMN is_locked');
      sql.exec('ALTER TABLE studies DROP COLUMN interview_count');

      expect(columns()).toEqual(['id', 'revision', 'created_at', 'updated_at', 'sample_fixture']);
      expect(sql.exec('SELECT * FROM studies ORDER BY id').toArray()).toEqual([
        { id: 'a', revision: 3, created_at: 10, updated_at: 20, sample_fixture: 0 },
        { id: 'b', revision: 1, created_at: 11, updated_at: 21, sample_fixture: 1 },
      ]);
      expect(sql.exec(`SELECT name FROM sqlite_master WHERE name = 'studies_by_created'`).toArray()).toEqual([{ name: 'studies_by_created' }]);
    });
  });
});
