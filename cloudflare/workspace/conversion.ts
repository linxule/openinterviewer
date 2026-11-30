// The one-time conversion of a 5.x workspace into 6.0's stored model, as a
// step migration that runs after migration 5 while the workspace is frozen.
// Every unit is bounded and records how far it got, so a cut between any two
// units resumes where it stopped. Each step selects only rows it has not yet
// converted, so a unit never runs twice on the same row.
//
// Links need nothing here: below schema 4 a link behind its study's revision
// was revoked by migration 4 (or by the importer, before this runs), and from
// schema 4 on such a link is valid, so this conversion revokes none.

import type { StudyConfig } from '../../src/types';
import type { InterviewLanguage } from '../../src/lib/i18n/languages';
import type { ModelChoice, Protocol } from '../../src/lib/protocol/types';
import type { V5Transport } from '../../src/lib/protocol/upgrade';
import { statementsStep, type Migration, type MigrationStep } from './schema';

/** A 5.x study configuration written as the protocol of stored words that 5.4 rendered (src/lib/protocol). */
export type UpgradeProtocol = (
  config: StudyConfig,
  options: { model: ModelChoice; transport: V5Transport; readingLanguage: InterviewLanguage },
) => Protocol;

export type ConversionInputs = {
  upgradeProtocol: UpgradeProtocol;
  /** The installation's default, given to a study that names no model; such a study is left paused. */
  defaultModel: ModelChoice;
  /** How the 5.x installation sent responses to providers; the upgraded consent page says so as its page did. */
  transport: V5Transport;
  /** The installation's analysis language, read once. */
  readingLanguage: InterviewLanguage;
};

export const CONVERSION_VERSION = 6;
/** The project that receives every study 5.x left in no project. */
export const UNFILED_PROJECT_NAME = 'Studies from before 6.0';
/** Studies converted or numbered per unit. */
export const STUDIES_PER_UNIT = 25;

const fileUnfiledStudies: MigrationStep = {
  name: 'file every study in a project',
  run(sql, _cursor, now) {
    sql.exec(
      `UPDATE studies SET project_id = (
         SELECT sp.project_id FROM study_projects sp JOIN projects p ON p.id = sp.project_id WHERE sp.study_id = studies.id)
        WHERE project_id IS NULL`,
    );
    const unfiled = sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE project_id IS NULL`).one().n;
    if (unfiled > 0) {
      const projectId = crypto.randomUUID();
      sql.exec(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`, projectId, UNFILED_PROJECT_NAME, now, now);
      sql.exec(`UPDATE studies SET project_id = ? WHERE project_id IS NULL`, projectId);
    }
    return null;
  },
};

/**
 * Each 5.x study's configuration becomes a new revision, one past its
 * current one, so the written-out page is never read as what an earlier
 * participant saw. The study is converted once its configuration is gone.
 */
function writeRevisions({ upgradeProtocol, defaultModel, transport, readingLanguage }: ConversionInputs): MigrationStep {
  return {
    name: 'write each 5.x study as a revision',
    run(sql, _cursor, now) {
      const rows = sql
        .exec<{ id: string; config_json: string; revision: number }>(
          `SELECT id, config_json, revision FROM studies WHERE config_json IS NOT NULL ORDER BY id LIMIT ?`,
          STUDIES_PER_UNIT,
        )
        .toArray();
      for (const row of rows) {
        const config = JSON.parse(row.config_json) as StudyConfig;
        const named = config.aiProvider && config.aiModel ? { provider: config.aiProvider, model: config.aiModel } : null;
        const protocol = upgradeProtocol(config, { model: named ?? defaultModel, transport, readingLanguage });
        const revision = row.revision + 1;
        sql.exec(
          `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, ?, ?, NULL, ?)`,
          row.id, revision, now, JSON.stringify(protocol),
        );
        sql.exec(
          `UPDATE studies SET revision = ?, collecting = ?, config_json = NULL WHERE id = ?`,
          revision, config.linksEnabled === false || named === null ? 'paused' : 'open', row.id,
        );
      }
      return rows.length === 0 ? null : rows[rows.length - 1].id;
    },
  };
}

/**
 * Interviews without a number get one, per study, in the order 5.4 lists
 * them: creation time, ties broken by id. The next number is one past the
 * highest ever given, so a number is never reused.
 */
const numberInterviews: MigrationStep = {
  name: 'number interviews in creation order',
  run(sql, cursor) {
    const studies = sql
      .exec<{ id: string }>(`SELECT id FROM studies WHERE ? IS NULL OR id > ? ORDER BY id LIMIT ?`, cursor, cursor, STUDIES_PER_UNIT)
      .toArray();
    for (const { id } of studies) {
      sql.exec(
        `UPDATE interviews SET number = numbered.n
           FROM (SELECT i.id, ROW_NUMBER() OVER (ORDER BY i.created_at, i.id) - 1
                        + (SELECT next_interview_number FROM studies WHERE id = ?) AS n
                   FROM interviews i WHERE i.study_id = ? AND i.number IS NULL) AS numbered
          WHERE interviews.id = numbered.id`,
        id, id,
      );
      sql.exec(
        `UPDATE studies SET next_interview_number = MAX(next_interview_number,
           1 + COALESCE((SELECT MAX(number) FROM interviews WHERE study_id = ?), 0)) WHERE id = ?`,
        id, id,
      );
    }
    return studies.length === 0 ? null : studies[studies.length - 1].id;
  },
};

/** What only 5.x read: the configuration columns, consents, study_projects and the sign-in budget. */
const dropFiveX = statementsStep('drop what only 5.x read', [
  `CREATE TABLE studies_next (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
    project_id TEXT NOT NULL,
    collecting TEXT NOT NULL DEFAULT 'open' CHECK (collecting IN ('open', 'paused')),
    next_interview_number INTEGER NOT NULL DEFAULT 1 CHECK (next_interview_number >= 1)
  )`,
  `INSERT INTO studies_next (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
   SELECT id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number FROM studies ORDER BY id`,
  // Each index goes before its table.
  'DROP INDEX studies_by_created',
  'DROP INDEX studies_by_project',
  'DROP TABLE studies',
  'ALTER TABLE studies_next RENAME TO studies',
  'CREATE INDEX studies_by_created ON studies (created_at, id)',
  'CREATE INDEX studies_by_project ON studies (project_id, created_at, id)',
  'DROP INDEX consents_by_expiry',
  'DROP INDEX consents_by_study',
  'DROP TABLE consents',
  'DROP INDEX study_projects_by_project',
  'DROP TABLE study_projects',
  'DROP INDEX login_attempts_by_expiry',
  'DROP TABLE login_attempts',
]);

/** The conversion as migration 6. Slice 7 appends it to MIGRATIONS with the real `upgradeProtocol`. */
export function conversionMigration(inputs: ConversionInputs): Migration {
  return {
    version: CONVERSION_VERSION,
    name: 'convert 5.x studies, interviews and projects',
    steps: [fileUnfiledStudies, writeRevisions(inputs), numberInterviews, dropFiveX],
  };
}
