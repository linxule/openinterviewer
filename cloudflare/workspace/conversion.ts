// The one-time conversion of a 5.x workspace into 6.0's stored model, as a
// step migration that runs after migration 5 while the workspace is frozen.
// Every unit is bounded and records how far it got, so a cut between any two
// units resumes where it stopped. Each step selects only rows it has not yet
// converted, so a unit never runs twice on the same row.
//
// It refuses to touch a workspace that holds anything unless the workspace is
// frozen: it clears each study's configuration and drops the consents that
// let a 5.x participant finish.
//
// Links need nothing here: below schema 4 a link behind its study's revision
// was revoked by migration 4 (or by the importer, before this runs), and from
// schema 4 on such a link is valid, so this conversion revokes none.

import { bumpMutationSeq } from './context';
import type { StudyConfig } from '../../src/types';
import { isInterviewLanguage, type InterviewLanguage } from '../../src/lib/i18n/languages';
import type { ModelChoice, Protocol } from '../../src/lib/protocol/types';
import { storedModelOf, upgradeProtocol, type V5Transport } from '../../src/lib/protocol/upgrade';
import { DEFAULT_MODEL_BY_PROVIDER, isProviderType } from '../../src/lib/providerRegistry';
import { CONVERSION_SCHEMA_VERSION, statementsStep, type Migration, type MigrationSql, type MigrationStep } from './schema';

/** A 5.x study configuration written as the protocol of stored words that 5.4 rendered (src/lib/protocol). */
export type UpgradeProtocol = (
  config: StudyConfig,
  options: { defaultModel: ModelChoice; transport: V5Transport; readingLanguage: InterviewLanguage },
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

export const CONVERSION_VERSION = CONVERSION_SCHEMA_VERSION;

/** Resolves the installation's conversion inputs from its Worker environment. */
export function conversionInputsFromEnv(env: Readonly<Record<string, unknown>>): ConversionInputs {
  const provider = isProviderType(env.AI_PROVIDER) ? env.AI_PROVIDER : 'gemini';
  return {
    upgradeProtocol,
    defaultModel: { provider, model: DEFAULT_MODEL_BY_PROVIDER[provider] },
    transport: env.AI_TRANSPORT === 'direct' ? 'direct' : 'cloudflare-gateway',
    readingLanguage: isInterviewLanguage(env.ANALYSIS_LANGUAGE) ? env.ANALYSIS_LANGUAGE : 'en',
  };
}
/** The project that receives every study 5.x left in no project. */
export const UNFILED_PROJECT_NAME = 'Studies from before 6.0';
/** Studies converted or numbered per unit. */
export const STUDIES_PER_UNIT = 25;

/** Raised by every unit of the conversion while the workspace holds studies or interviews and is not frozen. */
export class ConversionRefused extends Error {
  constructor(readonly state: string | null) {
    super(`the 6.0 conversion runs only on a frozen workspace; this one is ${state ?? 'not set up'}`);
    this.name = 'ConversionRefused';
  }
}

const HOLDS_ANYTHING = `SELECT EXISTS (SELECT 1 FROM studies) OR EXISTS (SELECT 1 FROM interviews) AS n`;

export function requireFrozen(sql: MigrationSql): void {
  if (sql.exec<{ n: number }>(HOLDS_ANYTHING).one().n === 0) return;
  const state = sql.exec<{ maintenance_state: string }>(`SELECT maintenance_state FROM workspace_meta`).toArray()[0]?.maintenance_state ?? null;
  if (state !== 'frozen') throw new ConversionRefused(state);
}

/** `step`, refused unless requireFrozen passes in the same unit. */
function frozenOnly(step: MigrationStep): MigrationStep {
  return {
    name: step.name,
    fingerprint: `${HOLDS_ANYTHING}\u0000${step.fingerprint}`,
    run(sql, cursor, now) {
      requireFrozen(sql);
      return step.run(sql, cursor, now);
    },
  };
}

const FILE_FROM_STUDY_PROJECTS = `UPDATE studies SET project_id = (
   SELECT sp.project_id FROM study_projects sp JOIN projects p ON p.id = sp.project_id WHERE sp.study_id = studies.id)
  WHERE project_id IS NULL`;
const COUNT_UNFILED = `SELECT COUNT(*) AS n FROM studies WHERE project_id IS NULL`;
const CREATE_UNFILED_PROJECT = `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`;
const FILE_UNFILED = `UPDATE studies SET project_id = ? WHERE project_id IS NULL`;

const fileUnfiledStudies: MigrationStep = {
  name: 'file every study in a project',
  fingerprint: [FILE_FROM_STUDY_PROJECTS, COUNT_UNFILED, CREATE_UNFILED_PROJECT, UNFILED_PROJECT_NAME, FILE_UNFILED].join('\u0000'),
  run(sql, _cursor, now) {
    sql.exec(FILE_FROM_STUDY_PROJECTS);
    if (sql.exec<{ n: number }>(COUNT_UNFILED).one().n > 0) {
      const projectId = crypto.randomUUID();
      sql.exec(CREATE_UNFILED_PROJECT, projectId, UNFILED_PROJECT_NAME, now, now);
      sql.exec(FILE_UNFILED, projectId);
    }
    return null;
  },
};

/**
 * Each 5.x study's configuration becomes a new revision, one past its
 * current one, so the written-out page is never read as what an earlier
 * participant saw. The study is converted once its configuration is gone.
 */
const UNCONVERTED = `SELECT id, config_json, revision FROM studies WHERE config_json IS NOT NULL ORDER BY id LIMIT ?`;
// A plain INSERT: a revision that exists already is an error, never replaced.
const INSERT_REVISION = `INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, ?, ?, NULL, ?)`;
const MARK_CONVERTED = `UPDATE studies SET revision = ?, collecting = ?, config_json = NULL WHERE id = ?`;

function writeRevisions({ upgradeProtocol, defaultModel, transport, readingLanguage }: ConversionInputs): MigrationStep {
  return {
    name: 'write each 5.x study as a revision',
    // The inputs are part of it: a resume with other inputs would write a mixed record.
    fingerprint: [UNCONVERTED, STUDIES_PER_UNIT, INSERT_REVISION, MARK_CONVERTED, JSON.stringify({ defaultModel, transport, readingLanguage })].join('\u0000'),
    run(sql, _cursor, now) {
      const rows = sql.exec<{ id: string; config_json: string; revision: number }>(UNCONVERTED, STUDIES_PER_UNIT).toArray();
      for (const row of rows) {
        const config = JSON.parse(row.config_json) as StudyConfig;
        const protocol = upgradeProtocol(config, { defaultModel, transport, readingLanguage });
        const revision = row.revision + 1;
        sql.exec(INSERT_REVISION, row.id, revision, now, JSON.stringify(protocol));
        // A study the upgrade gave the default model disclosed no provider; it opens only when the researcher says so.
        sql.exec(MARK_CONVERTED, revision, config.linksEnabled === false || storedModelOf(config) === null ? 'paused' : 'open', row.id);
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
const NEXT_STUDIES = `SELECT id FROM studies WHERE ? IS NULL OR id > ? ORDER BY id LIMIT ?`;
const NUMBER_STUDY = `UPDATE interviews SET number = numbered.n
   FROM (SELECT i.id, ROW_NUMBER() OVER (ORDER BY i.created_at, i.id) - 1
                + (SELECT next_interview_number FROM studies WHERE id = ?) AS n
           FROM interviews i WHERE i.study_id = ? AND i.number IS NULL) AS numbered
  WHERE interviews.id = numbered.id`;
const ADVANCE_NEXT_NUMBER = `UPDATE studies SET next_interview_number = MAX(next_interview_number,
   1 + COALESCE((SELECT MAX(number) FROM interviews WHERE study_id = ?), 0)) WHERE id = ?`;

const numberInterviews: MigrationStep = {
  name: 'number interviews in creation order',
  fingerprint: [NEXT_STUDIES, STUDIES_PER_UNIT, NUMBER_STUDY, ADVANCE_NEXT_NUMBER].join('\u0000'),
  run(sql, cursor) {
    const studies = sql.exec<{ id: string }>(NEXT_STUDIES, cursor, cursor, STUDIES_PER_UNIT).toArray();
    for (const { id } of studies) {
      sql.exec(NUMBER_STUDY, id, id);
      sql.exec(ADVANCE_NEXT_NUMBER, id, id);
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

/** No 6.0 scheduler runs 5.x jobs. Preserve their outcome on both the job and the interview, without dispatching. */
export function retireLegacyAnalysis(sql: SqlStorage, now: number): number {
  const jobs = sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM analysis_jobs WHERE state IN ('pending', 'claimed', 'started')`)
    .one().n;
  const analyses = sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM analysis WHERE status IN ('pending', 'running')`)
    .one().n;
  if (jobs > 0) {
    sql.exec(`UPDATE analysis_jobs SET state = 'recovery-required', failure_kind = 'timeout',
      terminal_at = ?, terminal_receipt_json = json_object('claimNonce', NULL, 'state', 'recovery-required', 'at', ?),
      next_due_at = NULL, dispatch_state = 'none', claim_nonce = NULL, claim_expires_at = NULL, updated_at = ?
      WHERE state IN ('pending', 'claimed', 'started')`, now, now, now);
  }
  if (analyses > 0) {
    sql.exec(`UPDATE analysis SET status = 'failed', failure_kind = 'timeout', recovery_required = 1, updated_at = ?
      WHERE status IN ('pending', 'running')`, now);
  }
  if (jobs > 0 || analyses > 0) bumpMutationSeq(sql, now);
  return jobs;
}

/** The one-time conversion as migration 6. */
export function conversionMigration(inputs: ConversionInputs): Migration {
  return {
    version: CONVERSION_VERSION,
    name: 'convert 5.x studies, interviews and projects',
    steps: [fileUnfiledStudies, writeRevisions(inputs), numberInterviews, dropFiveX].map(frozenOnly),
  };
}
