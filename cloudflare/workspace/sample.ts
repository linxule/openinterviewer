// Authenticated sample-workspace seed/clear: fixture-scoped and
// atomic. Seeding writes only the provided synthetic fixtures (never calls a
// model); clearing touches only rows flagged sample_fixture = 1 among the ids
// given, so it can never delete a real study or participant interview.

import type * as Port from '../../src/lib/storage/types';
import { DEFAULT_GEMINI_MODEL, type StoredInterview, type StoredStudy } from '../../src/types';
import { DEMO_INTERVIEWS, DEMO_STUDY_CONFIG } from '../../src/lib/demoData';
import { upgradeProtocol } from '../../src/lib/protocol/upgrade';
import type { ResearcherStep } from './access';
import { bumpMutationSeq, gate, RECEIPT_TTL_MS, type WorkspaceContext } from './context';
import { sha256Hex } from '../../src/lib/digest';
import {
  insertRevision,
  INTERVIEW_ID,
  isFenced,
  isPlainObject,
  isRevision,
  isSafeTime,
  logStorageFailure,
  MAX_ROW_BYTES,
  readStudyRow,
  removeStudy,
  STUDY_ID,
  writeFence,
} from './studies';
import { utf8Bytes } from '../../src/lib/byteSize';

const MAX_FIXTURE_STUDIES = 10;
const MAX_FIXTURE_INTERVIEWS = 50;

function isFixtureStudy(study: unknown): study is StoredStudy {
  return isPlainObject(study)
    && typeof study.id === 'string'
    && STUDY_ID.test(study.id)
    && isPlainObject(study.config)
    && study.config.id === study.id
    && isRevision(study.revision)
    && isSafeTime(study.createdAt)
    && isSafeTime(study.updatedAt)
    && typeof study.interviewCount === 'number'
    && Number.isSafeInteger(study.interviewCount)
    && study.interviewCount >= 0
    && typeof study.isLocked === 'boolean';
}

/** Fixtures are legacy analysis-less records: a synthesis, no analysis state. */
function isFixtureInterview(interview: unknown, studyIds: Set<string>): interview is StoredInterview {
  return isPlainObject(interview)
    && typeof interview.id === 'string'
    && INTERVIEW_ID.test(interview.id)
    && typeof interview.studyId === 'string'
    && studyIds.has(interview.studyId)
    && interview.status === 'completed'
    && isSafeTime(interview.createdAt)
    && isSafeTime(interview.completedAt)
    && !('analysis' in interview)
    && (interview.studyRevision === undefined || isRevision(interview.studyRevision));
}

export async function seedSampleWorkspace(ws: WorkspaceContext, input: Port.SeedSampleInput): Promise<Port.SeedSampleOutcome> {
  try {
    if (
      !isPlainObject(input)
      || !Array.isArray(input.studies)
      || !Array.isArray(input.interviews)
      || input.studies.length === 0
      || input.studies.length > MAX_FIXTURE_STUDIES
      || input.interviews.length > MAX_FIXTURE_INTERVIEWS
      || !isSafeTime(input.now)
      || !input.studies.every(isFixtureStudy)
    ) {
      return { status: 'unavailable' };
    }
    const studyIds = new Set(input.studies.map((study) => study.id));
    const interviewIds = new Set(input.interviews.map((interview) => interview.id));
    if (studyIds.size !== input.studies.length || interviewIds.size !== input.interviews.length) {
      return { status: 'unavailable' };
    }
    if (!input.interviews.every((interview) => isFixtureInterview(interview, studyIds))) return { status: 'unavailable' };

    const studies = input.studies.map((study) => ({ study, configJson: JSON.stringify(study.config) }));
    const interviews: Array<{ interview: StoredInterview; recordJson: string; fingerprint: string }> = [];
    for (const interview of input.interviews) {
      const recordJson = JSON.stringify(interview);
      if (utf8Bytes(recordJson) + 1024 > MAX_ROW_BYTES) return { status: 'unavailable' };
      // Fixtures have no participant submission; the fingerprint column holds
      // the digest of the exact stored record.
      interviews.push({ interview, recordJson, fingerprint: await sha256Hex(recordJson) });
    }
    const now = input.now;

    return ws.storage.transactionSync((): Port.SeedSampleOutcome => {
      const checked = gate(ws, 'researcher-mutation');
      if (!checked.ok) return { status: 'held', reason: checked.reason };
      // Any loaded fixture study (including an older fixture set) means the
      // sample workspace is already present.
      const loaded = ws.sql
        .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE sample_fixture = 1`)
        .one().n;
      if (loaded > 0) return { status: 'already-seeded' };
      for (const { study } of studies) {
        if (readStudyRow(ws, study.id)) return { status: 'already-seeded' };
        if (isFenced(ws, 'study', study.id, now, { ignoreSampleFences: true })) return { status: 'already-seeded' };
      }
      for (const { interview } of interviews) {
        const exists = ws.sql
          .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews WHERE id = ?`, interview.id)
          .one().n;
        if (exists > 0) return { status: 'already-seeded' };
        if (isFenced(ws, 'interview', interview.id, now, { ignoreSampleFences: true })) return { status: 'already-seeded' };
      }

      for (const { study, configJson } of studies) {
        // The seed is the only writer allowed to recreate ids its own clear fenced.
        ws.sql.exec(`DELETE FROM deletion_fences WHERE kind = 'study' AND target_id = ? AND sample_fixture = 1`, study.id);
        ws.sql.exec(
          `INSERT INTO studies (id, config_json, revision, created_at, updated_at, interview_count, is_locked, sample_fixture)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
          study.id,
          configJson,
          study.revision,
          study.createdAt,
          study.updatedAt,
          study.interviewCount,
          study.isLocked ? 1 : 0,
        );
      }
      for (const { interview, recordJson, fingerprint } of interviews) {
        ws.sql.exec(
          `DELETE FROM deletion_fences WHERE kind = 'interview' AND target_id = ? AND sample_fixture = 1`,
          interview.id,
        );
        // No analysis row and no job: a legacy record whose status derives
        // from its synthesis.
        ws.sql.exec(
          `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at,
             participant_session_id, link_id, sample_fixture, study_revision)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, ?)`,
          interview.id,
          interview.studyId,
          recordJson,
          fingerprint,
          interview.createdAt,
          interview.completedAt,
          interview.studyRevision ?? null,
        );
      }
      bumpMutationSeq(ws.sql, now);
      return { status: 'seeded', studiesSeeded: studies.length, interviewsSeeded: interviews.length };
    });
  } catch (error) {
    logStorageFailure('seedSampleWorkspace', error);
    return { status: 'unavailable' };
  }
}

export async function clearSampleWorkspace(
  ws: WorkspaceContext,
  input: Port.ClearSampleInput & { now: number },
): Promise<Port.ClearSampleOutcome> {
  try {
    if (
      !isPlainObject(input)
      || !Array.isArray(input.studyIds)
      || !Array.isArray(input.interviewIds)
      || input.studyIds.length > MAX_FIXTURE_STUDIES
      || input.interviewIds.length > MAX_FIXTURE_INTERVIEWS
      || !input.studyIds.every((id) => typeof id === 'string' && STUDY_ID.test(id))
      || !input.interviewIds.every((id) => typeof id === 'string' && INTERVIEW_ID.test(id))
      || !isSafeTime(input.now)
    ) {
      return { status: 'unavailable' };
    }
    const now = input.now;
    const requestedInterviews = new Set(input.interviewIds);

    return ws.storage.transactionSync((): Port.ClearSampleOutcome => {
      const checked = gate(ws, 'researcher-mutation');
      if (!checked.ok) return { status: 'held', reason: checked.reason };

      const fixtureStudies = [...new Set(input.studyIds)].filter((id) => {
        const row = readStudyRow(ws, id);
        return row !== null && row.sample_fixture === 1;
      });
      const fixtureInterviews = [...requestedInterviews].filter((id) => {
        const rows = ws.sql
          .exec<{ sample_fixture: number }>(`SELECT sample_fixture FROM interviews WHERE id = ?`, id)
          .toArray();
        return rows.length === 1 && rows[0].sample_fixture === 1;
      });
      const deletable = new Set(fixtureInterviews);

      // A fixture study that holds anything other than the requested fixture
      // interviews (a participant's real interview) is refused whole.
      for (const studyId of fixtureStudies) {
        const members = ws.sql
          .exec<{ id: string }>(`SELECT id FROM interviews WHERE study_id = ?`, studyId)
          .toArray();
        if (members.some((member) => !deletable.has(member.id))) return { status: 'has-participant-data' };
      }

      const touchedStudies = new Set<string>();
      for (const interviewId of fixtureInterviews) {
        const owner = ws.sql
          .exec<{ study_id: string }>(`SELECT study_id FROM interviews WHERE id = ?`, interviewId)
          .one().study_id;
        touchedStudies.add(owner);
        // Remove frozen provider inputs as well as the interview; late queue
        // delivery/settlement sees parent absence or the deletion fence.
        ws.sql.exec(`DELETE FROM analysis_jobs WHERE interview_id = ?`, interviewId);
        ws.sql.exec(`DELETE FROM budget_members WHERE member = ?`, interviewId);
        ws.sql.exec(`UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL
          WHERE operation_family = 'analysis-retry' AND target_id = ?`, interviewId);
        ws.sql.exec(`DELETE FROM analysis WHERE interview_id = ?`, interviewId);
        ws.sql.exec(`DELETE FROM interviews WHERE id = ?`, interviewId);
        writeFence(ws, 'interview', interviewId, now, true);
      }
      for (const studyId of fixtureStudies) {
        touchedStudies.delete(studyId);
        ws.sql.exec(`DELETE FROM study_projects WHERE study_id = ?`, studyId);
        ws.sql.exec(`DELETE FROM studies WHERE id = ?`, studyId);
        ws.sql.exec(`DELETE FROM aggregates WHERE study_id = ?`, studyId);
        ws.sql.exec(`DELETE FROM participant_links WHERE study_id = ?`, studyId);
        ws.sql.exec(`DELETE FROM consents WHERE study_id = ?`, studyId);
        ws.sql.exec(`DELETE FROM exploration_answers WHERE study_id = ?`, studyId);
        ws.sql.exec(`UPDATE idempotency_receipts SET disposition = 'deleted', result_json = NULL
          WHERE operation_family IN ('exploration', 'study-create') AND target_id = ?`, studyId);
        ws.sql.exec(`UPDATE idempotency_receipts SET expires_at = ? WHERE operation_family = 'exploration' AND target_id = ?`, now + RECEIPT_TTL_MS, studyId);
        writeFence(ws, 'study', studyId, now, true);
      }
      // A surviving study that lost fixture interviews keeps a derived count.
      for (const studyId of touchedStudies) {
        ws.sql.exec(
          `UPDATE studies SET interview_count = (SELECT COUNT(*) FROM interviews WHERE study_id = ?) WHERE id = ?`,
          studyId,
          studyId,
        );
      }
      if (fixtureStudies.length > 0 || fixtureInterviews.length > 0) bumpMutationSeq(ws.sql, now);
      return { status: 'cleared', studiesDeleted: fixtureStudies.length, interviewsDeleted: fixtureInterviews.length };
    });
  } catch (error) {
    logStorageFailure('clearSampleWorkspace', error);
    return { status: 'unavailable' };
  }
}

// ---------- 6.0 sample study (Installation page, by actor) ----------

export const SAMPLE_PROJECT_ID = 'sample-project-demo';
export const SAMPLE_PROJECT_NAME = 'Sample project';

export const readSampleStatus: ResearcherStep<'readSampleStatus'> = (ws) => {
  const row = ws.sql
    .exec<{ study_id: string; project_id: string | null; study_name: string | null }>(
      `SELECT s.id AS study_id, s.project_id, json_extract(r.protocol_json, '$.name') AS study_name
         FROM studies s LEFT JOIN study_revisions r ON r.study_id = s.id AND r.revision = s.revision
        WHERE s.sample_fixture = 1 AND s.project_id IS NOT NULL
        ORDER BY s.created_at DESC, s.id LIMIT 1`,
    )
    .toArray()[0];
  if (!row || !row.project_id) return { status: 'sample', loaded: false };
  return {
    status: 'sample',
    loaded: true,
    projectId: row.project_id,
    studyId: row.study_id,
    studyName: row.study_name ?? DEMO_STUDY_CONFIG.name,
  };
};

export const seedSampleStudy: ResearcherStep<'seedSampleStudy'> = async (ws, grant, input) => {
  if (!grant.person) return { status: 'forbidden' };
  if (!isSafeTime(input.now)) return { status: 'invalid' };
  const { now } = input;
  const studyId = DEMO_STUDY_CONFIG.id;

  const existingSample = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE sample_fixture = 1`).one().n;
  if (existingSample > 0 || readStudyRow(ws, studyId) || isFenced(ws, 'study', studyId, now, { ignoreSampleFences: true })) {
    return { status: 'already-seeded' };
  }

  const orderedInterviews = structuredClone(DEMO_INTERVIEWS).sort(
    (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
  );
  const encodedInterviews: Array<{ interview: StoredInterview; recordJson: string; fingerprint: string; number: number }> = [];
  for (const [index, interview] of orderedInterviews.entries()) {
    const exists = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews WHERE id = ?`, interview.id).one().n;
    if (exists > 0 || isFenced(ws, 'interview', interview.id, now, { ignoreSampleFences: true })) {
      return { status: 'already-seeded' };
    }
    const seededRecord: StoredInterview = { ...interview, studyRevision: 1 };
    const recordJson = JSON.stringify(seededRecord);
    encodedInterviews.push({
      interview: seededRecord,
      recordJson,
      fingerprint: await sha256Hex(recordJson),
      number: index + 1,
    });
  }

  const protocol = upgradeProtocol(DEMO_STUDY_CONFIG, {
    defaultModel: { provider: 'gemini', model: DEFAULT_GEMINI_MODEL },
    transport: 'cloudflare-gateway',
    readingLanguage: 'en',
  });

  ws.sql.exec(
    `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET updated_at = MAX(projects.updated_at, excluded.updated_at)`,
    SAMPLE_PROJECT_ID,
    SAMPLE_PROJECT_NAME,
    now,
    now,
  );
  const currentOwner = ws.sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'owner'`, SAMPLE_PROJECT_ID)
    .one().n;
  if (currentOwner === 0) {
    ws.sql.exec(
      `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')
       ON CONFLICT (project_id, person_id) DO UPDATE SET role = 'owner'`,
      SAMPLE_PROJECT_ID,
      grant.person.id,
    );
  } else {
    ws.sql.exec(
      `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'write')
       ON CONFLICT (project_id, person_id) DO NOTHING`,
      SAMPLE_PROJECT_ID,
      grant.person.id,
    );
  }

  ws.sql.exec(`DELETE FROM deletion_fences WHERE kind = 'study' AND target_id = ? AND sample_fixture = 1`, studyId);
  ws.sql.exec(
    `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
     VALUES (?, 1, ?, ?, 1, ?, 'paused', ?)`,
    studyId,
    now,
    now,
    SAMPLE_PROJECT_ID,
    encodedInterviews.length + 1,
  );
  insertRevision(ws, {
    studyId,
    revision: 1,
    createdAt: now,
    createdBy: 'upgrade',
    protocol,
  });

  for (const { interview, recordJson, fingerprint, number } of encodedInterviews) {
    ws.sql.exec(`DELETE FROM deletion_fences WHERE kind = 'interview' AND target_id = ? AND sample_fixture = 1`, interview.id);
    ws.sql.exec(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at,
         participant_session_id, link_id, sample_fixture, study_revision, number)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 1, 1, ?)`,
      interview.id,
      studyId,
      recordJson,
      fingerprint,
      interview.createdAt,
      interview.completedAt,
      number,
    );
  }

  bumpMutationSeq(ws.sql, now);
  return { status: 'seeded', projectId: SAMPLE_PROJECT_ID, studyId };
};

export const clearSampleStudy: ResearcherStep<'clearSampleStudy'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return { status: 'invalid' };
  const { now } = input;

  const sampleStudies = ws.sql
    .exec<{ id: string; project_id: string | null }>(`SELECT id, project_id FROM studies WHERE sample_fixture = 1`)
    .toArray();

  for (const { id: studyId } of sampleStudies) {
    const realInterviews = ws.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews WHERE study_id = ? AND sample_fixture = 0`, studyId)
      .one().n;
    const sessions = ws.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM sessions WHERE study_id = ?`, studyId)
      .one().n;
    if (realInterviews > 0 || sessions > 0) return { status: 'has-participant-data' };
  }

  for (const { id: studyId } of sampleStudies) {
    removeStudy(ws, studyId, now, true);
  }

  const sampleProjectExists = ws.sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM projects WHERE id = ?`, SAMPLE_PROJECT_ID)
    .one().n;
  if (sampleProjectExists > 0) {
    const remaining = ws.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE project_id = ?`, SAMPLE_PROJECT_ID)
      .one().n;
    if (remaining === 0) {
      ws.sql.exec(`DELETE FROM project_members WHERE project_id = ?`, SAMPLE_PROJECT_ID);
      ws.sql.exec(`DELETE FROM projects WHERE id = ?`, SAMPLE_PROJECT_ID);
      bumpMutationSeq(ws.sql, now);
    }
  }

  return { status: 'cleared' };
};
