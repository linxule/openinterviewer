// Authenticated sample-workspace seed/clear: fixture-scoped and
// atomic. Seeding writes only the provided synthetic fixtures (never calls a
// model); clearing touches only rows flagged sample_fixture = 1 among the ids
// given, so it can never delete a real study or participant interview.

import type * as Port from '../../src/lib/storage/types';
import type { StoredInterview, StoredStudy } from '../../src/types';
import { buildSampleStudyFixture, SAMPLE_STUDY_NAME } from '../../src/lib/demoData';
import { targetKey } from '../../src/lib/reading/types';
import type { ResearcherStep } from './access';
import { bumpMutationSeq, gate, readMeta, RECEIPT_TTL_MS, type WorkspaceContext } from './context';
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

export const SAMPLE_PROJECT_ID = '01960000-0000-4000-8000-000000000001';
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
    studyName: row.study_name ?? SAMPLE_STUDY_NAME,
  };
};

export const seedSampleStudy: ResearcherStep<'seedSampleStudy'> = async (ws, grant, input) => {
  if (!grant.person) return { status: 'forbidden' };
  if (!isSafeTime(input.now)) return { status: 'invalid' };
  const { now } = input;
  const activatedEpoch = readMeta(ws.sql)?.activatedEpoch;
  if (!activatedEpoch) return { status: 'unavailable' };

  const fixture = buildSampleStudyFixture(grant.person.id, now);
  const { studyId } = fixture;

  const existingSample = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE sample_fixture = 1`).one().n;
  const existingStudy = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM studies WHERE id = ?`, studyId).one().n;
  const existingLink = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM participant_links WHERE id = ?`, fixture.link.id).one().n;
  if (
    existingSample > 0
    || existingStudy > 0
    || existingLink > 0
    || isFenced(ws, 'study', studyId, now, { ignoreSampleFences: true })
  ) {
    return { status: 'already-seeded' };
  }

  for (const interview of fixture.interviews) {
    const existsInterview = ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM interviews WHERE id = ?`, interview.id).one().n;
    const existsSession = ws.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM sessions WHERE id_digest = ?`, interview.session.idDigest)
      .one().n;
    if (
      existsInterview > 0
      || existsSession > 0
      || isFenced(ws, 'interview', interview.id, now, { ignoreSampleFences: true })
    ) {
      return { status: 'already-seeded' };
    }
  }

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
    `INSERT INTO studies (id, config_json, revision, created_at, updated_at, interview_count, is_locked, sample_fixture, project_id, collecting, next_interview_number)
     VALUES (?, NULL, 1, ?, ?, 0, 0, 1, ?, 'paused', ?)`,
    studyId,
    fixture.createdAt,
    fixture.updatedAt,
    SAMPLE_PROJECT_ID,
    fixture.interviews.length + 1,
  );
  insertRevision(ws, {
    studyId,
    revision: 1,
    createdAt: fixture.createdAt,
    createdBy: { by: grant.person.id },
    protocol: fixture.protocol,
  });

  ws.sql.exec(
    `INSERT INTO participant_links (id, study_id, study_revision, created_at, expires_at, revoked_at, label)
     VALUES (?, ?, NULL, ?, NULL, NULL, ?)`,
    fixture.link.id,
    studyId,
    fixture.link.createdAt,
    fixture.link.label,
  );

  const readingModelJson = JSON.stringify(fixture.protocol.models.reading);
  for (const interview of fixture.interviews) {
    ws.sql.exec(`DELETE FROM deletion_fences WHERE kind = 'interview' AND target_id = ? AND sample_fixture = 1`, interview.id);
    ws.sql.exec(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      interview.session.idDigest,
      studyId,
      interview.session.linkId,
      interview.session.revision,
      interview.session.language,
      interview.session.acceptedAt,
      interview.session.lastTurnAt,
      interview.session.endsBy,
      interview.session.ended.at,
      interview.session.ended.how,
    );

    for (const turn of interview.turns) {
      if (turn.role === 'participant') {
        ws.sql.exec(
          `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
           VALUES (?, ?, ?, 'participant', ?, ?, NULL)`,
          interview.session.idDigest,
          turn.seq,
          turn.at,
          turn.text,
          turn.messageId,
        );
      } else {
        ws.sql.exec(
          `INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json)
           VALUES (?, ?, ?, 'interviewer', ?, NULL, ?)`,
          interview.session.idDigest,
          turn.seq,
          turn.at,
          turn.text,
          JSON.stringify({
            covered: turn.covered,
            revisit: turn.revisit,
            profile: turn.profile,
            concludes: turn.concludes,
            execution: turn.execution,
          }),
        );
      }
    }

    ws.sql.exec(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at,
         participant_session_id, link_id, sample_fixture, study_revision, number, session_digest, ending)
       VALUES (?, ?, NULL, NULL, ?, ?, NULL, NULL, 1, NULL, ?, ?, ?)`,
      interview.id,
      studyId,
      interview.session.acceptedAt,
      interview.session.ended.at,
      interview.number,
      interview.session.idDigest,
      interview.session.ended.how,
    );

    const readingReceiptJson = JSON.stringify({
      claimNonce: interview.readingRun.claimNonce,
      state: 'complete',
      at: interview.readingRun.completedAt,
      execution: interview.readingRun.execution,
    });
    ws.sql.exec(
      `INSERT INTO analysis_runs (
         id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
         recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at,
         claim_nonce, claimed_at, claim_expires_at, started_at, terminal_at, failure_kind, terminal_receipt_json
       ) VALUES (?, 'reading', ?, ?, 1, 1, 1, ?, ?, 'complete', ?, ?, 'none', 1, NULL, ?, ?, ?, ?, ?, NULL, ?)`,
      interview.readingRun.id,
      studyId,
      interview.id,
      readingModelJson,
      activatedEpoch,
      interview.readingRun.allocatedAt,
      interview.readingRun.completedAt,
      interview.readingRun.claimNonce,
      interview.readingRun.allocatedAt,
      interview.readingRun.completedAt + 60_000,
      interview.readingRun.allocatedAt,
      interview.readingRun.completedAt,
      readingReceiptJson,
    );
    ws.sql.exec(
      `INSERT INTO run_sources (run_id, ord, interview_id, passage_id, text, code_id, code_proposed)
       VALUES (?, 0, ?, NULL, NULL, NULL, NULL)`,
      interview.readingRun.id,
      interview.id,
    );
    ws.sql.exec(
      `INSERT INTO readings (id, interview_id, run_id, summary) VALUES (?, ?, ?, ?)`,
      interview.reading.id,
      interview.id,
      interview.readingRun.id,
      interview.reading.summary,
    );

    for (const passage of interview.reading.passages) {
      const codeId = passage.code && 'codeId' in passage.code ? passage.code.codeId : null;
      const codeProposed = passage.code && 'proposed' in passage.code ? passage.code.proposed : null;
      ws.sql.exec(
        `INSERT INTO passages (
           id, interview_id, reading_id, added_by, span_turn, span_start, span_end,
           text, code_id, code_proposed, model_reason
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        passage.id,
        interview.id,
        interview.reading.id,
        passage.span?.turn ?? null,
        passage.span?.start ?? null,
        passage.span?.end ?? null,
        passage.text,
        codeId,
        codeProposed,
        passage.modelReason,
      );
    }

    for (const passage of interview.humanPassages) {
      ws.sql.exec(
        `INSERT INTO passages (
           id, interview_id, reading_id, added_by, span_turn, span_start, span_end,
           text, code_id, code_proposed, model_reason
         ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        passage.id,
        interview.id,
        passage.by,
        passage.span.turn,
        passage.span.start,
        passage.span.end,
        passage.text,
        passage.code?.codeId ?? null,
      );
    }
  }

  const crossCaseModelJson = JSON.stringify({
    ...fixture.protocol.models.crossCase,
    sourceInterviews: fixture.interviews.length,
    deletedInterviews: 0,
  });
  const crossCaseReceiptJson = JSON.stringify({
    claimNonce: fixture.crossCase.claimNonce,
    state: 'complete',
    at: fixture.crossCase.completedAt,
    execution: fixture.crossCase.execution,
  });
  ws.sql.exec(
    `INSERT INTO analysis_runs (
       id, kind, study_id, interview_id, generation, spec_revision, collection_revision, model_json,
       recovery_epoch, state, allocated_at, updated_at, dispatch_state, dispatch_attempts, next_due_at,
       claim_nonce, claimed_at, claim_expires_at, started_at, terminal_at, failure_kind, terminal_receipt_json
     ) VALUES (?, 'crossCase', ?, NULL, NULL, 1, NULL, ?, ?, 'complete', ?, ?, 'none', 1, NULL, ?, ?, ?, ?, ?, NULL, ?)`,
    fixture.crossCase.runId,
    studyId,
    crossCaseModelJson,
    activatedEpoch,
    fixture.crossCase.allocatedAt,
    fixture.crossCase.completedAt,
    fixture.crossCase.claimNonce,
    fixture.crossCase.allocatedAt,
    fixture.crossCase.completedAt + 60_000,
    fixture.crossCase.allocatedAt,
    fixture.crossCase.completedAt,
    crossCaseReceiptJson,
  );

  let ord = 0;
  for (const entry of fixture.crossCase.sources) {
    if (entry.passages.length === 0) {
      ws.sql.exec(`INSERT INTO run_sources (run_id, ord, interview_id) VALUES (?, ?, ?)`, fixture.crossCase.runId, ord, entry.interviewId);
      ord += 1;
      continue;
    }
    for (const passage of entry.passages) {
      const codeId = passage.code && 'codeId' in passage.code ? passage.code.codeId : null;
      const codeProposed = passage.code && 'proposed' in passage.code ? passage.code.proposed : null;
      ws.sql.exec(
        `INSERT INTO run_sources (run_id, ord, interview_id, passage_id, text, code_id, code_proposed)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        fixture.crossCase.runId,
        ord,
        entry.interviewId,
        passage.id,
        passage.text,
        codeId,
        codeProposed,
      );
      ord += 1;
    }
  }

  ws.sql.exec(
    `INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES (?, ?, ?, ?)`,
    fixture.crossCase.reading.id,
    studyId,
    fixture.crossCase.runId,
    JSON.stringify(fixture.crossCase.reading),
  );

  for (const decision of fixture.decisions) {
    ws.sql.exec(
      `INSERT INTO researcher_decisions (target_key, target_json, change_json, version, author_id, at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      targetKey(decision.target),
      JSON.stringify(decision.target),
      decision.change === null ? null : JSON.stringify(decision.change),
      decision.version,
      decision.by,
      decision.at,
    );
  }

  for (const memo of fixture.memos) {
    ws.sql.exec(
      `INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, edited_at, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      memo.id,
      memo.studyId,
      targetKey(memo.target),
      JSON.stringify(memo.target),
      memo.by,
      memo.at,
      memo.editedAt,
      memo.text,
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
    const realSessions = ws.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM sessions s
          WHERE s.study_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM interviews i
               WHERE i.session_digest = s.id_digest AND i.study_id = s.study_id AND i.sample_fixture = 1
            )`,
        studyId,
      )
      .one().n;
    if (realInterviews > 0 || realSessions > 0) return { status: 'has-participant-data' };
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
