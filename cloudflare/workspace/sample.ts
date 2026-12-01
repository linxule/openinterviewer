import { buildSampleStudyFixture, SAMPLE_STUDY_NAME } from '../../src/lib/demoData';
import { targetKey } from '../../src/lib/reading/types';
import type { ResearcherStep } from './access';
import { removeEmptyProject, removeStudy } from './cascade';
import { bumpMutationSeq, readMeta } from './context';
import {
  insertRevision,
  isFenced,
  isSafeTime,
} from './studies';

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

  const needsOwnProject = ws.sql.exec<{ needed: number }>(
    `SELECT EXISTS (SELECT 1 FROM studies WHERE project_id = ? AND sample_fixture = 0)
        AND NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = ? AND person_id = ? AND role IN ('owner', 'write')) AS needed`,
    SAMPLE_PROJECT_ID, SAMPLE_PROJECT_ID, grant.person.id,
  ).one().needed;
  const projectId = needsOwnProject ? crypto.randomUUID() : SAMPLE_PROJECT_ID;
  if (needsOwnProject) {
    // The seed receipt identifies the project we created even after a move, rename or backup restore.
    ws.sql.exec(`INSERT INTO idempotency_receipts
      (operation_family, key_digest, fingerprint, target_id, disposition, result_json, created_at, expires_at)
      VALUES ('sample-seed', ?, ?, ?, 'seeded', json_object('projectId', ?), ?, ?)`,
      studyId, studyId, studyId, projectId, now, Number.MAX_SAFE_INTEGER);
  }
  ws.sql.exec(
    `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET updated_at = MAX(projects.updated_at, excluded.updated_at)`,
    projectId,
    SAMPLE_PROJECT_NAME,
    now,
    now,
  );
  const currentOwner = ws.sql
    .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM project_members WHERE project_id = ? AND role = 'owner'`, projectId)
    .one().n;
  if (currentOwner === 0) {
    ws.sql.exec(
      `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')
       ON CONFLICT (project_id, person_id) DO UPDATE SET role = 'owner'`,
      projectId,
      grant.person.id,
    );
  } else {
    ws.sql.exec(
      `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'write')
       ON CONFLICT (project_id, person_id) DO UPDATE SET role = 'write' WHERE project_members.role = 'read'`,
      projectId,
      grant.person.id,
    );
  }

  ws.sql.exec(`DELETE FROM deletion_fences WHERE kind = 'study' AND target_id = ? AND sample_fixture = 1`, studyId);
  ws.sql.exec(
    `INSERT INTO studies (id, revision, created_at, updated_at, sample_fixture, project_id, collecting, next_interview_number)
     VALUES (?, 1, ?, ?, 1, ?, 'paused', ?)`,
    studyId,
    fixture.createdAt,
    fixture.updatedAt,
    projectId,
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
      `INSERT INTO interviews (id, study_id, created_at, completed_at, sample_fixture, number, session_digest, ending)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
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
  return { status: 'seeded', projectId, studyId };
};

export const clearSampleStudy: ResearcherStep<'clearSampleStudy'> = (ws, _grant, input) => {
  if (!isSafeTime(input.now)) return { status: 'invalid' };
  const { now } = input;

  const sampleStudies = ws.sql
    .exec<{ id: string }>(`SELECT id FROM studies WHERE sample_fixture = 1`)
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

  for (const { id } of sampleStudies) removeStudy(ws, id, now, true);

  removeEmptyProject(ws, SAMPLE_PROJECT_ID, now);
  return { status: 'cleared' };
};
