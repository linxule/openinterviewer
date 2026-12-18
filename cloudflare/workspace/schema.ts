// Numbered SQLite migrations for the WorkspaceStore Durable Object.
// Rules: bound parameters only; a migration is recorded only after its
// statements (or its last step) succeed inside the same transactionSync;
// unknown newer versions refuse service. Never edit a released migration: add
// a new one. A table that changes shape is rebuilt with its existing columns
// first, in their order, and new columns after them.
//
// Self-contained (no imports): the build reads it in plain Node.

/** The part of the object's SQL API a step uses; `ctx.storage.sql` is one. */
export interface MigrationSql {
  exec<T extends Record<string, ArrayBuffer | string | number | null>>(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): T[]; one(): T };
}

/** One bounded unit of a step migration (migrate.ts runs it in a transaction with the position it reaches). */
export type MigrationStep = {
  name: string;
  /**
   * What the step does, as text: its SQL and any inputs it was built with. Part
   * of the migration's checksum with its name, so a build or inputs that would
   * do something else refuse to resume a half-done step.
   */
  fingerprint: string;
  /** Does one bounded unit of work; returns the cursor to continue from, or null once the step is done. */
  run(sql: MigrationSql, cursor: string | null, now: number): string | null;
};

export type Migration = {
  version: number;
  name: string;
  /**
   * Oldest build, identified by its highest known migration, that may still
   * serve a database with this migration applied. Defaults to the migration's
   * own version, so older builds refuse it. Declare a lower value only for a
   * change older builds can ignore: new nullable or defaulted columns, or new
   * tables they never read. An N−1 build must keep serving N's pending jobs.
   * Not part of the checksum, which covers the statements or the steps.
   */
  minReaderVersion?: number;
} & (
  | { statements: string[] }
  /** Work too large for one transaction, done in bounded units that resume after a cut. */
  | { steps: ReadonlyArray<MigrationStep> }
);

/** A step that runs fixed statements in one unit. */
export function statementsStep(name: string, statements: ReadonlyArray<string>): MigrationStep {
  return {
    name,
    fingerprint: statements.join('\u0000'),
    run(sql) {
      for (const statement of statements) sql.exec(statement);
      return null;
    },
  };
}

/** The label of a link made before labels whose time SQLite cannot write as a date (past year 9999). */
export const UNDATED_LINK_LABEL = 'Link made before 6.0';

/**
 * The label of a link made before labels, from its `created_at`: the text
 * defaultLinkLabel (src/lib/storage/types.ts) gives, "Link made 2 Dec 2026"
 * in UTC, or UNDATED_LINK_LABEL; never NULL. A test holds the two to the same text.
 */
export const LINK_LABEL_SQL = `COALESCE('Link made ' || CAST(strftime('%d', created_at / 1000, 'unixepoch') AS INTEGER) || ' '
  || substr('JanFebMarAprMayJunJulAugSepOctNovDec', 3 * CAST(strftime('%m', created_at / 1000, 'unixepoch') AS INTEGER) - 2, 3)
  || ' ' || strftime('%Y', created_at / 1000, 'unixepoch'), '${UNDATED_LINK_LABEL}')`;

/** Rows copied per unit, at most; a unit also stops before it passes COPY_UNIT_BYTES of stored text, in bytes. */
export const COPY_UNIT_ROWS = 200;
export const COPY_UNIT_BYTES = 8 * 1024 * 1024;

/**
 * Copies `from` into `to` in id order, a bounded unit at a time. Each unit
 * copies the rows after the cursor up to the last one that fits, so a unit
 * committed before a cut is never copied twice. `bytes` is an SQL expression
 * for a row's stored text size in bytes; `values` the SQL that gives
 * `columns`, when it is not the same columns of `from`. A row with no id is
 * never copied: the count check before the swap stops the migration on it.
 */
export function copyStep(name: string, from: string, to: string, columns: string, bytes: string, values = columns): MigrationStep {
  const select = `SELECT id, ${bytes} AS bytes FROM ${from} WHERE ? IS NULL OR id > ? ORDER BY id LIMIT ?`;
  const insert = `INSERT INTO ${to} (${columns}) SELECT ${values} FROM ${from} WHERE (? IS NULL OR id > ?) AND id <= ? ORDER BY id`;
  return {
    name,
    fingerprint: `${select}\u0000${insert}\u0000${COPY_UNIT_ROWS}\u0000${COPY_UNIT_BYTES}`,
    run(sql, cursor) {
      const rows = sql.exec<{ id: string; bytes: number }>(select, cursor, cursor, COPY_UNIT_ROWS).toArray();
      if (rows.length === 0) return null;
      let last = rows[0].id;
      let total = 0;
      for (const row of rows) {
        if (total > 0 && total + row.bytes > COPY_UNIT_BYTES) break;
        total += row.bytes;
        last = row.id;
      }
      sql.exec(insert, cursor, cursor, last);
      return last;
    },
  };
}

/** Raised when a copy holds fewer or more rows than its source; the originals are untouched. */
export class CopyCountMismatch extends Error {
  // Plain fields: scripts/cloudflare/build.mjs loads this file in Node with type stripping only.
  readonly table: string;
  readonly source: number;
  readonly copied: number;
  constructor(table: string, source: number, copied: number) {
    super(`migration stopped before replacing ${table}: it holds ${source} rows and its copy ${copied}`);
    this.name = 'CopyCountMismatch';
    this.table = table;
    this.source = source;
    this.copied = copied;
  }
}

/**
 * Replaces each table by its copy, in one unit: first every copy's row count
 * is compared with its source's, and on any difference the migration stops
 * with CopyCountMismatch before anything is dropped.
 */
export function replaceStep(name: string, pairs: ReadonlyArray<readonly [string, string]>, statements: ReadonlyArray<string>): MigrationStep {
  const count = (table: string) => `SELECT COUNT(*) AS n FROM ${table}`;
  return {
    name,
    fingerprint: [...pairs.flatMap(([from, to]) => [count(from), count(to)]), ...statements].join('\u0000'),
    run(sql) {
      for (const [from, to] of pairs) {
        const source = sql.exec<{ n: number }>(count(from)).one().n;
        const copied = sql.exec<{ n: number }>(count(to)).one().n;
        if (source !== copied) throw new CopyCountMismatch(from, source, copied);
      }
      for (const statement of statements) sql.exec(statement);
      return null;
    },
  };
}

/**
 * Below schema 4 a link behind its study's revision was unusable without
 * being revoked. This records those links as revoked, once, where the study
 * still exists. Statements take no parameters, so the time is SQLite's clock in
 * milliseconds. A backup below schema 4 holds the same state; its import runs this too.
 */
export const LINK_REVOCATION_SCHEMA = 4;
export const REVOKE_REPLACED_LINKS = `UPDATE participant_links
   SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
 WHERE revoked_at IS NULL
   AND study_revision < (SELECT revision FROM studies WHERE studies.id = participant_links.study_id)`;

export const MIGRATIONS: ReadonlyArray<Migration> = [
  {
    version: 1,
    name: 'initial workspace schema',
    statements: [
      `CREATE TABLE workspace_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        workspace_id TEXT NOT NULL,
        activated_epoch TEXT NOT NULL,
        maintenance_state TEXT NOT NULL CHECK (maintenance_state IN ('open','draining','frozen','recovery')),
        maintenance_version INTEGER NOT NULL CHECK (maintenance_version >= 0),
        mutation_seq INTEGER NOT NULL CHECK (mutation_seq >= 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE studies (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        interview_count INTEGER NOT NULL CHECK (interview_count >= 0),
        is_locked INTEGER NOT NULL CHECK (is_locked IN (0, 1)),
        sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1))
      )`,
      `CREATE INDEX studies_by_created ON studies (created_at, id)`,
      // study_revision is the record's own captured studyRevision, copied out
      // of record_json for aggregate eligibility; NULL for legacy records
      // without one (readers then fall back to the immutable record).
      `CREATE TABLE interviews (
        id TEXT PRIMARY KEY,
        study_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
        participant_session_id TEXT,
        link_id TEXT,
        sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
        study_revision INTEGER
      )`,
      `CREATE INDEX interviews_by_study ON interviews (study_id, created_at, id)`,
      `CREATE INDEX interviews_by_created ON interviews (created_at, id)`,
      `CREATE TABLE analysis (
        interview_id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('pending','running','complete','failed')),
        current_generation INTEGER NOT NULL CHECK (current_generation >= 0),
        attempts INTEGER NOT NULL CHECK (attempts >= 0),
        last_attempt_at INTEGER NOT NULL,
        failure_kind TEXT,
        recovery_required INTEGER NOT NULL DEFAULT 0 CHECK (recovery_required IN (0, 1)),
        study_revision INTEGER,
        synthesis_json TEXT,
        provenance_json TEXT,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE analysis_jobs (
        job_id TEXT PRIMARY KEY,
        interview_id TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation >= 1),
        recovery_epoch TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending','claimed','started','complete','failed','recovery-required','cancelled')),
        input_json TEXT NOT NULL,
        requested_provider TEXT NOT NULL,
        requested_model TEXT NOT NULL,
        allocated_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        dispatch_state TEXT NOT NULL CHECK (dispatch_state IN ('unsent','reserved','sent','none')),
        dispatch_attempts INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0),
        next_due_at INTEGER,
        claim_nonce TEXT,
        claimed_at INTEGER,
        claim_expires_at INTEGER,
        started_at INTEGER,
        terminal_at INTEGER,
        failure_kind TEXT,
        terminal_receipt_json TEXT,
        UNIQUE (interview_id, generation)
      )`,
      // One active generation per interview, enforced by the database as well
      // as by the allocation transaction.
      `CREATE UNIQUE INDEX analysis_jobs_one_active ON analysis_jobs (interview_id)
        WHERE state IN ('pending','claimed','started')`,
      `CREATE INDEX analysis_jobs_due ON analysis_jobs (next_due_at) WHERE next_due_at IS NOT NULL`,
      `CREATE INDEX analysis_jobs_terminal ON analysis_jobs (terminal_at) WHERE terminal_at IS NOT NULL`,
      `CREATE TABLE aggregates (
        study_id TEXT PRIMARY KEY,
        aggregate_json TEXT NOT NULL,
        saved_at INTEGER NOT NULL
      )`,
      `CREATE TABLE participant_links (
        id TEXT PRIMARY KEY,
        study_id TEXT NOT NULL,
        study_revision INTEGER NOT NULL CHECK (study_revision >= 1),
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        revoked_at INTEGER
      )`,
      `CREATE INDEX participant_links_by_study ON participant_links (study_id, created_at, id)`,
      `CREATE INDEX participant_links_by_expiry ON participant_links (expires_at) WHERE expires_at IS NOT NULL`,
      `CREATE TABLE consents (
        session_digest TEXT PRIMARY KEY,
        study_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX consents_by_expiry ON consents (expires_at)`,
      `CREATE INDEX consents_by_study ON consents (study_id)`,
      `CREATE TABLE idempotency_receipts (
        operation_family TEXT NOT NULL,
        key_digest TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        target_id TEXT,
        disposition TEXT NOT NULL,
        result_json TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (operation_family, key_digest)
      )`,
      `CREATE INDEX idempotency_receipts_by_expiry ON idempotency_receipts (expires_at)`,
      `CREATE INDEX idempotency_receipts_by_target ON idempotency_receipts (operation_family, target_id)`,
      // First-consumption windows (greeting/interview): the window opens at the
      // first successful charge and lasts window_seconds; it never slides.
      `CREATE TABLE budget_windows (
        scope_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL CHECK (count >= 0),
        window_seconds INTEGER NOT NULL CHECK (window_seconds > 0),
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX budget_windows_by_expiry ON budget_windows (expires_at)`,
      // Fixed epoch-aligned windows with idempotent membership (save admission).
      `CREATE TABLE budget_members (
        plan_key TEXT NOT NULL,
        member TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (plan_key, member)
      )`,
      `CREATE INDEX budget_members_by_expiry ON budget_members (expires_at)`,
      // Deleted targets stay fenced through the replay horizon: delayed
      // messages, replays and imports can never recreate them. A fence with
      // sample_fixture = 1 was written by sample-workspace clear; only a later
      // fixture seed may recreate those fixed ids.
      `CREATE TABLE deletion_fences (
        kind TEXT NOT NULL CHECK (kind IN ('study','interview')),
        target_id TEXT NOT NULL,
        deleted_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
        PRIMARY KEY (kind, target_id)
      )`,
      `CREATE INDEX deletion_fences_by_expiry ON deletion_fences (expires_at)`,
      `CREATE TABLE operator_audit (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        action TEXT NOT NULL,
        detail_json TEXT NOT NULL
      )`,
      // Researcher sign-in attempt budget: one row per salted client
      // digest plus one global row, each a fixed window opened by its first
      // counted attempt; `attempts` is failures plus attempts still being
      // verified (see login.ts). Per-object operational state like
      // operator_audit: excluded from operational backups and from the
      // research mutation sequence.
      `CREATE TABLE login_attempts (
        scope_key TEXT PRIMARY KEY,
        attempts INTEGER NOT NULL CHECK (attempts >= 0),
        expires_at INTEGER NOT NULL
      )`,
      `CREATE INDEX login_attempts_by_expiry ON login_attempts (expires_at)`,
    ],
  },
  {
    version: 2,
    name: 'durable study exploration notebook',
    // Older builds omit notebooks from delete, export and operational backup.
    // They must refuse the upgraded workspace, not silently lose artifacts.
    minReaderVersion: 2,
    statements: [
      `CREATE TABLE exploration_answers (
        id TEXT PRIMARY KEY,
        study_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','complete','failed','recovery-required'))
      )`,
      `CREATE INDEX exploration_answers_by_study ON exploration_answers (study_id, created_at, id)`,
    ],
  },
  {
    version: 3,
    name: 'standalone research projects',
    minReaderVersion: 3,
    statements: [
      `CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        created_at INTEGER NOT NULL CHECK (created_at >= 0),
        updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
      )`,
      `CREATE INDEX projects_by_created ON projects (created_at, id)`,
      `CREATE TABLE study_projects (study_id TEXT PRIMARY KEY, project_id TEXT NOT NULL)`,
      `CREATE INDEX study_projects_by_project ON study_projects (project_id, study_id)`,
    ],
  },
  {
    version: LINK_REVOCATION_SCHEMA,
    name: 'revoke participant links replaced by a study edit',
    statements: [REVOKE_REPLACED_LINKS],
  },
  {
    version: 5,
    name: 'studies as revisions, sessions and turns, readings, people and memos',
    steps: [
      statementsStep('create the tables', [
        // ---- Rebuilt tables: the 5.x columns first, in their order, then the new ones.
        // A 5.x study keeps its configuration until the conversion writes it as a
        // revision; a study saved by this release has none.
        `CREATE TABLE studies_next (
          id TEXT PRIMARY KEY,
          config_json TEXT,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          interview_count INTEGER NOT NULL DEFAULT 0 CHECK (interview_count >= 0),
          is_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0, 1)),
          sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
          project_id TEXT,
          collecting TEXT NOT NULL DEFAULT 'open' CHECK (collecting IN ('open', 'paused')),
          next_interview_number INTEGER NOT NULL DEFAULT 1 CHECK (next_interview_number >= 1)
        )`,
        // One row per kept interview of either release. A 5.x row keeps the
        // record it was saved with; a 6.0 row holds its ending, and its words
        // are the session's turns. completed_at is when the interview ended.
        `CREATE TABLE interviews_next (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          record_json TEXT,
          fingerprint TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER NOT NULL,
          participant_session_id TEXT,
          link_id TEXT,
          sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
          study_revision INTEGER,
          number INTEGER CHECK (number >= 1),
          session_digest TEXT,
          ending TEXT CHECK (ending IN ('concluded', 'finished', 'lapsed', 'ended-by-researcher', 'link-revoked')),
          CHECK ((record_json IS NULL) = (session_digest IS NOT NULL)),
          CHECK ((record_json IS NULL) = (fingerprint IS NULL)),
          CHECK ((session_digest IS NULL) = (ending IS NULL)),
          CHECK (session_digest IS NULL OR (number IS NOT NULL AND participant_session_id IS NULL
            AND link_id IS NULL AND study_revision IS NULL))
        )`,
        // study_revision is a 5.x link's revision, read only by the schema-4 rule.
        `CREATE TABLE participant_links_next (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          study_revision INTEGER CHECK (study_revision >= 1),
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          revoked_at INTEGER,
          label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80)
        )`,

        // ---- People and membership.
        `CREATE TABLE people (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
          name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 200),
          installation_owner INTEGER NOT NULL DEFAULT 0 CHECK (installation_owner IN (0, 1)),
          created_at INTEGER NOT NULL
        )`,
        `CREATE TABLE project_members (
          project_id TEXT NOT NULL,
          person_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('read', 'write', 'owner')),
          PRIMARY KEY (project_id, person_id)
        )`,
        `CREATE UNIQUE INDEX project_members_one_owner ON project_members (project_id) WHERE role = 'owner'`,
        `CREATE INDEX project_members_by_person ON project_members (person_id, project_id)`,

        // ---- Study revisions: insert-only. created_by is the person who saved
        // it; NULL for the conversion of a 5.x study.
        `CREATE TABLE study_revisions (
          study_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          created_at INTEGER NOT NULL,
          created_by TEXT,
          protocol_json TEXT NOT NULL,
          PRIMARY KEY (study_id, revision)
        )`,
        `CREATE TRIGGER study_revisions_insert_only BEFORE UPDATE ON study_revisions
          BEGIN SELECT RAISE(ABORT, 'study revisions are insert-only'); END`,

        // ---- The conversation.
        `CREATE TABLE sessions (
          id_digest TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          link_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          language TEXT NOT NULL,
          accepted_at INTEGER NOT NULL,
          last_turn_at INTEGER NOT NULL,
          ends_by INTEGER NOT NULL,
          ended_at INTEGER,
          ended_how TEXT CHECK (ended_how IN ('concluded', 'finished', 'lapsed', 'ended-by-researcher', 'link-revoked', 'withdrawn')),
          CHECK ((ended_at IS NULL) = (ended_how IS NULL))
        )`,
        `CREATE INDEX sessions_open_by_study ON sessions (study_id, revision) WHERE ended_at IS NULL`,
        `CREATE INDEX sessions_open_by_link ON sessions (link_id) WHERE ended_at IS NULL`,
        `CREATE INDEX sessions_open_by_last_turn ON sessions (last_turn_at) WHERE ended_at IS NULL`,
        `CREATE INDEX sessions_open_by_ends_by ON sessions (ends_by) WHERE ended_at IS NULL`,
        // An interviewer turn's reply_json holds covered, revisit, profile,
        // concludes and execution; a participant turn has its message id.
        `CREATE TABLE turns (
          session_digest TEXT NOT NULL,
          seq INTEGER NOT NULL CHECK (seq >= 1),
          at INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('participant', 'interviewer')),
          text TEXT NOT NULL,
          message_id TEXT,
          reply_json TEXT,
          PRIMARY KEY (session_digest, seq),
          CHECK ((role = 'participant') = (message_id IS NOT NULL)),
          CHECK ((role = 'interviewer') = (reply_json IS NOT NULL)),
          CHECK (role = 'interviewer' OR length(text) <= 20000)
        )`,
        `CREATE UNIQUE INDEX turns_by_message ON turns (session_digest, message_id) WHERE message_id IS NOT NULL`,
        // request_id is the participant's "Ask again" request, for replay.
        `CREATE TABLE turn_attempts (
          session_digest TEXT NOT NULL,
          for_seq INTEGER NOT NULL CHECK (for_seq >= 0),
          attempt INTEGER NOT NULL CHECK (attempt >= 1),
          claimed_at INTEGER NOT NULL,
          outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'replied', 'failed', 'uncertain')),
          request_id TEXT,
          PRIMARY KEY (session_digest, for_seq, attempt)
        )`,
        `CREATE UNIQUE INDEX turn_attempts_one_pending ON turn_attempts (session_digest) WHERE outcome = 'pending'`,
        `CREATE UNIQUE INDEX turn_attempts_by_request ON turn_attempts (session_digest, request_id) WHERE request_id IS NOT NULL`,

        // ---- Readings. A run is a reading of one interview (with its
        // generation) or a reading across interviews. Its codebook and focus
        // are those of spec_revision; model_json is the model choice it was
        // sent with, kept here so a later version cannot change it.
        // collection_revision is the version the read interview ran under
        // (NULL for a comparison, or a 5.x interview that recorded none). The
        // job columns are analysis_jobs'.
        `CREATE TABLE analysis_runs (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('reading', 'crossCase')),
          study_id TEXT NOT NULL,
          interview_id TEXT,
          generation INTEGER CHECK (generation >= 1),
          spec_revision INTEGER NOT NULL CHECK (spec_revision >= 1),
          collection_revision INTEGER CHECK (collection_revision >= 1),
          model_json TEXT NOT NULL,
          recovery_epoch TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('pending','claimed','started','complete','failed','recovery-required','cancelled')),
          allocated_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          dispatch_state TEXT NOT NULL CHECK (dispatch_state IN ('unsent','reserved','sent','none')),
          dispatch_attempts INTEGER NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0),
          next_due_at INTEGER,
          claim_nonce TEXT,
          claimed_at INTEGER,
          claim_expires_at INTEGER,
          started_at INTEGER,
          terminal_at INTEGER,
          failure_kind TEXT,
          terminal_receipt_json TEXT,
          CHECK ((kind = 'reading') = (interview_id IS NOT NULL)),
          CHECK ((kind = 'reading') = (generation IS NOT NULL)),
          UNIQUE (interview_id, generation)
        )`,
        `CREATE UNIQUE INDEX analysis_runs_one_active_reading ON analysis_runs (interview_id)
          WHERE kind = 'reading' AND state IN ('pending','claimed','started')`,
        `CREATE INDEX analysis_runs_by_study ON analysis_runs (study_id, kind, allocated_at)`,
        `CREATE INDEX analysis_runs_due ON analysis_runs (next_due_at) WHERE next_due_at IS NOT NULL`,
        `CREATE INDEX analysis_runs_terminal ON analysis_runs (terminal_at) WHERE terminal_at IS NOT NULL`,
        // What a run read, as it stood when the run was sent: for a reading,
        // its interview; for a comparison, each passage with its words and
        // effective code, and one row with no passage for an interview it read
        // that had none.
        `CREATE TABLE run_sources (
          run_id TEXT NOT NULL,
          ord INTEGER NOT NULL CHECK (ord >= 0),
          interview_id TEXT NOT NULL,
          passage_id TEXT,
          text TEXT,
          code_id TEXT,
          code_proposed TEXT,
          PRIMARY KEY (run_id, ord),
          CHECK ((passage_id IS NULL) = (text IS NULL)),
          CHECK (code_id IS NULL OR code_proposed IS NULL),
          CHECK (passage_id IS NOT NULL OR (code_id IS NULL AND code_proposed IS NULL))
        )`,
        `CREATE INDEX run_sources_by_interview ON run_sources (interview_id)`,
        `CREATE TABLE readings (
          id TEXT PRIMARY KEY,
          interview_id TEXT NOT NULL,
          run_id TEXT NOT NULL UNIQUE,
          summary TEXT
        )`,
        `CREATE INDEX readings_by_interview ON readings (interview_id)`,
        `CREATE TABLE cross_case_readings (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          run_id TEXT NOT NULL UNIQUE,
          reading_json TEXT NOT NULL
        )`,
        `CREATE INDEX cross_case_readings_by_study ON cross_case_readings (study_id)`,
        // A model's passage belongs to its reading; a person's passage to the
        // interview alone, always placed, and coded only from the codebook.
        `CREATE TABLE passages (
          id TEXT PRIMARY KEY,
          interview_id TEXT NOT NULL,
          reading_id TEXT,
          added_by TEXT,
          span_turn INTEGER,
          span_start INTEGER,
          span_end INTEGER,
          text TEXT NOT NULL,
          code_id TEXT,
          code_proposed TEXT,
          model_reason TEXT,
          CHECK ((reading_id IS NULL) <> (added_by IS NULL)),
          CHECK ((reading_id IS NULL) = (model_reason IS NULL)),
          CHECK (added_by IS NULL OR (span_turn IS NOT NULL AND code_proposed IS NULL)),
          CHECK ((span_turn IS NULL) = (span_start IS NULL) AND (span_turn IS NULL) = (span_end IS NULL)),
          CHECK (span_turn IS NULL OR (span_turn >= 1 AND span_start >= 0 AND span_end > span_start)),
          CHECK (code_id IS NULL OR code_proposed IS NULL)
        )`,
        `CREATE INDEX passages_by_interview ON passages (interview_id)`,
        `CREATE INDEX passages_by_reading ON passages (reading_id) WHERE reading_id IS NOT NULL`,
        // target_key comes from one function (decisionTargetKey, memoTargetKey);
        // target_json is the structured target every reader decodes.
        `CREATE TABLE researcher_decisions (
          target_key TEXT PRIMARY KEY,
          target_json TEXT NOT NULL,
          change_json TEXT,
          version INTEGER NOT NULL CHECK (version >= 1),
          author_id TEXT NOT NULL,
          at INTEGER NOT NULL
        )`,
        `CREATE TABLE memos (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          target_key TEXT NOT NULL,
          target_json TEXT NOT NULL,
          author_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          edited_at INTEGER,
          text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 4000)
        )`,
        `CREATE INDEX memos_by_target ON memos (study_id, target_key, at)`,
      ]),
      copyStep('copy studies', 'studies', 'studies_next',
        'id, config_json, revision, created_at, updated_at, interview_count, is_locked, sample_fixture',
        'COALESCE(octet_length(config_json), 0)'),
      copyStep('copy interviews', 'interviews', 'interviews_next',
        'id, study_id, record_json, fingerprint, created_at, completed_at, participant_session_id, link_id, sample_fixture, study_revision',
        'COALESCE(octet_length(record_json), 0)'),
      copyStep('copy participant links with a label', 'participant_links', 'participant_links_next',
        'id, study_id, study_revision, created_at, expires_at, revoked_at, label', '0',
        `id, study_id, study_revision, created_at, expires_at, revoked_at, ${LINK_LABEL_SQL}`),
      replaceStep('replace the copied tables', [
        ['studies', 'studies_next'], ['interviews', 'interviews_next'], ['participant_links', 'participant_links_next'],
      ], [
        // Each index goes before its table.
        'DROP INDEX studies_by_created',
        'DROP TABLE studies',
        'ALTER TABLE studies_next RENAME TO studies',
        'CREATE INDEX studies_by_created ON studies (created_at, id)',
        'CREATE INDEX studies_by_project ON studies (project_id, created_at, id)',
        'DROP INDEX interviews_by_study',
        'DROP INDEX interviews_by_created',
        'DROP TABLE interviews',
        'ALTER TABLE interviews_next RENAME TO interviews',
        'CREATE INDEX interviews_by_study ON interviews (study_id, created_at, id)',
        'CREATE INDEX interviews_by_created ON interviews (created_at, id)',
        'CREATE UNIQUE INDEX interviews_by_number ON interviews (study_id, number)',
        'CREATE UNIQUE INDEX interviews_by_session ON interviews (session_digest) WHERE session_digest IS NOT NULL',
        'DROP INDEX participant_links_by_study',
        'DROP INDEX participant_links_by_expiry',
        'DROP TABLE participant_links',
        'ALTER TABLE participant_links_next RENAME TO participant_links',
        'CREATE INDEX participant_links_by_study ON participant_links (study_id, created_at, id)',
        'CREATE INDEX participant_links_by_expiry ON participant_links (expires_at) WHERE expires_at IS NOT NULL',
      ]),
    ],
  },
];

/** Schema version produced once the 6.0 conversion migration completes. */
export const CONVERSION_SCHEMA_VERSION = 6;

/**
 * Migrations applied after the 6.0 conversion (version 6). Kept separate from
 * MIGRATIONS so pre-conversion 5.x installations apply 1..5 while awaiting
 * freeze without creating a ledger gap at version 6.
 */
export const POST_CONVERSION_MIGRATIONS: ReadonlyArray<Migration> = [
  {
    version: 7,
    name: 'imported interviews and prototype stimuli',
    minReaderVersion: 7,
    steps: [
      statementsStep('create schema 7 tables', [
        `CREATE TABLE interviews_next (
          id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          record_json TEXT,
          fingerprint TEXT,
          created_at INTEGER NOT NULL,
          completed_at INTEGER NOT NULL,
          participant_session_id TEXT,
          link_id TEXT,
          sample_fixture INTEGER NOT NULL DEFAULT 0 CHECK (sample_fixture IN (0, 1)),
          study_revision INTEGER,
          number INTEGER CHECK (number >= 1),
          session_digest TEXT,
          ending TEXT CHECK (ending IN ('concluded', 'finished', 'lapsed', 'ended-by-researcher', 'link-revoked')),
          CHECK (NOT (record_json IS NOT NULL AND session_digest IS NOT NULL)),
          CHECK ((record_json IS NULL) = (fingerprint IS NULL)),
          CHECK ((session_digest IS NULL) = (ending IS NULL)),
          CHECK (record_json IS NOT NULL OR (number IS NOT NULL AND participant_session_id IS NULL
            AND link_id IS NULL AND study_revision IS NULL))
        )`,
        `CREATE TABLE imported_interviews (
          interview_id TEXT PRIMARY KEY,
          study_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_sha256 TEXT NOT NULL,
          language TEXT NOT NULL,
          imported_at INTEGER NOT NULL,
          imported_by TEXT NOT NULL,
          conducted_at INTEGER,
          source_label TEXT,
          UNIQUE (study_id, idempotency_key)
        )`,
        `CREATE INDEX imported_interviews_by_study ON imported_interviews (study_id)`,
        `CREATE TABLE imported_turns (
          interview_id TEXT NOT NULL,
          seq INTEGER NOT NULL CHECK (seq >= 1),
          role TEXT NOT NULL CHECK (role IN ('interviewer', 'participant')),
          speaker TEXT,
          text TEXT NOT NULL,
          PRIMARY KEY (interview_id, seq)
        )`,
        `CREATE TABLE study_stimuli (
          study_id TEXT NOT NULL,
          id TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          html TEXT NOT NULL CHECK (octet_length(html) <= 1048576),
          byte_length INTEGER NOT NULL CHECK (byte_length >= 1 AND byte_length <= 1048576),
          created_at INTEGER NOT NULL,
          created_by TEXT NOT NULL,
          PRIMARY KEY (study_id, id)
        )`,
        `CREATE INDEX study_stimuli_by_study ON study_stimuli (study_id, created_at, id)`,
        `CREATE TABLE session_stimulus_events (
          session_digest TEXT NOT NULL,
          for_seq INTEGER NOT NULL CHECK (for_seq >= 1),
          ord INTEGER NOT NULL CHECK (ord >= 0),
          at_ms INTEGER NOT NULL,
          kind TEXT NOT NULL,
          label TEXT NOT NULL,
          detail TEXT,
          PRIMARY KEY (session_digest, for_seq, ord)
        )`,
      ]),
      copyStep(
        'copy interviews for imported origin',
        'interviews',
        'interviews_next',
        'id, study_id, record_json, fingerprint, created_at, completed_at, participant_session_id, link_id, sample_fixture, study_revision, number, session_digest, ending',
        'COALESCE(octet_length(record_json), 0)',
      ),
      replaceStep('replace interviews table', [['interviews', 'interviews_next']], [
        'DROP INDEX interviews_by_study',
        'DROP INDEX interviews_by_created',
        'DROP INDEX interviews_by_number',
        'DROP INDEX interviews_by_session',
        'DROP TABLE interviews',
        'ALTER TABLE interviews_next RENAME TO interviews',
        'CREATE INDEX interviews_by_study ON interviews (study_id, created_at, id)',
        'CREATE INDEX interviews_by_created ON interviews (created_at, id)',
        'CREATE UNIQUE INDEX interviews_by_number ON interviews (study_id, number)',
        'CREATE UNIQUE INDEX interviews_by_session ON interviews (session_digest) WHERE session_digest IS NOT NULL',
      ]),
    ],
  },
  {
    version: 8,
    name: 'imported transcript recording offsets',
    minReaderVersion: 8,
    statements: ['ALTER TABLE imported_turns ADD COLUMN offset_ms INTEGER'],
  },
];

/** Highest schema version this build can read and write. */
export const CURRENT_SCHEMA_VERSION = 8;
/** Oldest stored schema version this build still reads (N−1 compatibility). */
export const MIN_READABLE_SCHEMA_VERSION = 1;

/** Stable checksum of a migration's statements, or of its steps' names and fingerprints (FNV-1a). */
export function migrationChecksum(migration: Migration): string {
  let hash = 0x811c9dc5;
  const text = 'statements' in migration
    ? migration.statements.join('\u0000')
    : `steps\u0000${migration.steps.map((step) => `${step.name}\u0000${step.fingerprint}`).join('\u0000')}`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `fnv1a:${hash.toString(16).padStart(8, '0')}`;
}
