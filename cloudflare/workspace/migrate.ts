// SQLite migration runner for the WorkspaceStore Durable Object.
//
// A statement migration runs in one transactionSync together with its ledger
// row, so an interrupted migration leaves neither partial schema nor a
// completion record, and the next object start retries it.
//
// A step migration does bounded units of work, each in its own transactionSync
// together with the position it reached, so a cut between any two units
// resumes from that position on the next object start. Its ledger row commits
// with its last unit.
//
// Reader compatibility: a build serves a database only when every applied
// migration it does not know declares a `min_reader_version` at or below the
// build's own highest migration. That is what lets an N−1 build keep serving
// an N database (and N's pending jobs) during a rollback window; any other
// newer schema refuses readiness and every mutation. A step migration this
// build does not know that is part-way applied always refuses, and so does one
// whose steps' SQL or inputs differ from the ones that wrote its position.

import { MIGRATIONS, migrationChecksum, type Migration } from './schema';

export type SchemaRefusal = 'newer-incompatible' | 'checksum-mismatch' | 'ledger-gap' | 'progress-invalid';

export type SchemaOutcome =
  | { status: 'ready'; storedVersion: number; applied: number[] }
  | { status: 'schema-unsupported'; storedVersion: number; reason: SchemaRefusal };

type LedgerRow = { version: number; checksum: string; min_reader_version: number };
type ProgressRow = { version: number; checksum: string; step: number; cursor: string | null };

const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  min_reader_version INTEGER NOT NULL CHECK (min_reader_version >= 1)
)`;

/** The unit a step migration reached; one row while it is part-way applied. */
const PROGRESS_DDL = `CREATE TABLE IF NOT EXISTS schema_migration_progress (
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL,
  step INTEGER NOT NULL CHECK (step >= 0),
  cursor TEXT
)`;

export function tableExists(sql: SqlStorage, name: string): boolean {
  return sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`, name).toArray().length > 0;
}

function minReaderOf(migration: Migration): number {
  return migration.minReaderVersion ?? migration.version;
}

function recordApplied(sql: SqlStorage, migration: Migration, now: number): void {
  sql.exec(
    `INSERT INTO schema_migrations (version, checksum, applied_at, min_reader_version) VALUES (?, ?, ?, ?)`,
    migration.version,
    migrationChecksum(migration),
    now,
    minReaderOf(migration),
  );
}

function applySteps(storage: DurableObjectStorage, migration: Extract<Migration, { steps: unknown }>, now: number): void {
  const sql = storage.sql;
  const checksum = migrationChecksum(migration);
  const stored = sql
    .exec<ProgressRow>(`SELECT version, checksum, step, cursor FROM schema_migration_progress WHERE version = ?`, migration.version)
    .toArray()[0];
  let position = stored ? { step: stored.step, cursor: stored.cursor } : { step: 0, cursor: null as string | null };
  while (position.step < migration.steps.length) {
    position = storage.transactionSync(() => {
      const cursor = migration.steps[position.step].run(sql, position.cursor, now);
      const next = cursor === null ? { step: position.step + 1, cursor: null } : { step: position.step, cursor };
      if (next.step === migration.steps.length) {
        sql.exec(`DELETE FROM schema_migration_progress WHERE version = ?`, migration.version);
        recordApplied(sql, migration, now);
      } else {
        sql.exec(
          `INSERT INTO schema_migration_progress (version, checksum, step, cursor) VALUES (?, ?, ?, ?)
           ON CONFLICT (version) DO UPDATE SET step = excluded.step, cursor = excluded.cursor`,
          migration.version,
          checksum,
          next.step,
          next.cursor,
        );
      }
      return next;
    });
  }
}

/** Validate the stored ledger against this build, then apply its pending migrations in order. */
export function applyMigrations(
  storage: DurableObjectStorage,
  migrations: ReadonlyArray<Migration> = MIGRATIONS,
  now: number = Date.now(),
): SchemaOutcome {
  const sql = storage.sql;
  sql.exec(LEDGER_DDL);
  sql.exec(PROGRESS_DDL);
  const ledger = sql
    .exec<LedgerRow>(`SELECT version, checksum, min_reader_version FROM schema_migrations ORDER BY version`)
    .toArray();
  const storedVersion = ledger.length > 0 ? ledger[ledger.length - 1].version : 0;
  const buildVersion = migrations.length > 0 ? migrations[migrations.length - 1].version : 0;

  for (const [index, row] of ledger.entries()) {
    if (row.version !== index + 1) return { status: 'schema-unsupported', storedVersion, reason: 'ledger-gap' };
    if (row.version > buildVersion) {
      if (row.min_reader_version > buildVersion) {
        return { status: 'schema-unsupported', storedVersion, reason: 'newer-incompatible' };
      }
      continue;
    }
    const known = migrations.find((migration) => migration.version === row.version);
    if (!known || migrationChecksum(known) !== row.checksum) {
      return { status: 'schema-unsupported', storedVersion, reason: 'checksum-mismatch' };
    }
  }
  for (const row of sql.exec<ProgressRow>(`SELECT version, checksum, step, cursor FROM schema_migration_progress`).toArray()) {
    const known = migrations.find((migration) => migration.version === row.version);
    if (!known) return { status: 'schema-unsupported', storedVersion, reason: 'newer-incompatible' };
    if (row.version !== storedVersion + 1 || migrationChecksum(known) !== row.checksum) {
      return { status: 'schema-unsupported', storedVersion, reason: 'checksum-mismatch' };
    }
    // A finished step migration leaves no progress row, so a stored position must name one of its steps.
    if (!('steps' in known) || row.step >= known.steps.length) {
      return { status: 'schema-unsupported', storedVersion, reason: 'progress-invalid' };
    }
  }

  const applied: number[] = [];
  for (const migration of migrations) {
    if (migration.version <= storedVersion) continue;
    if ('steps' in migration) {
      applySteps(storage, migration, now);
    } else {
      storage.transactionSync(() => {
        for (const statement of migration.statements) sql.exec(statement);
        recordApplied(sql, migration, now);
      });
    }
    applied.push(migration.version);
  }
  return { status: 'ready', storedVersion: Math.max(storedVersion, buildVersion), applied };
}
