import { expect } from 'vitest';
import { applyMigrations } from '../../cloudflare/workspace/migrate';
import { MIGRATIONS } from '../../cloudflare/workspace/schema';

/** Drops every table this build made and applies the first `version` migrations: an object as that release left it. */
export function rewindTo(state: DurableObjectState, version: number): void {
  const sql = state.storage.sql;
  const tables = sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray()
    .map((row) => row.name)
    .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('_cf_') && !name.startsWith('__cf_'));
  for (const name of tables) sql.exec(`DROP TABLE ${name}`);
  expect(applyMigrations(state.storage, MIGRATIONS.slice(0, version))).toMatchObject({ status: 'ready' });
}
