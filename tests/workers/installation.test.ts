import { beforeEach, describe, expect, it } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import type { BackupPageOutcome } from '../../cloudflare/workspace/rpcTypes';
import { SAMPLE_PROJECT_ID } from '../../cloudflare/workspace/sample';
import {
  BACKUP_FAMILY_NAMES,
  BackupWriter,
  encodeBackupRecord,
  importManifestOf,
  validateBackupLines,
  type BackupChunkRecord,
} from '../../src/lib/backup/format';
import { SAMPLE_INTERVIEW_COUNT, SAMPLE_STUDY_NAME } from '../../src/lib/demoData';
import { SAMPLE_STUDY_ID } from '../../src/lib/sampleFixtures';
import { isProjectId } from '../../src/lib/projects/validation';
import { validateProtocol } from '../../src/lib/protocol/validate';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import { testEnv, workspaceStub } from './helpers';
import { sql, T0 } from './fixtures';
import { EDITOR, NOBODY, OPERATOR, OWNER, READER, ROOT, asPerson, seedInstallation } from './peopleFixtures';

const client = createDurableWorkspaceMethods({
  namespace: testEnv.WORKSPACE_STORE,
  workspaceId: testEnv.WORKSPACE_ID,
  jurisdiction: '',
  rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
});

async function dangling() {
  return runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql));
}

beforeEach(async () => {
  await reset();
  await seedInstallation();
});

describe('6.0 installation owners and sample study', () => {
  it('lists installation owners in email order and refuses non-installation owners', async () => {
    expect(await client.listInstallationOwners({ actor: OWNER })).toEqual({ status: 'forbidden' });
    expect(await client.listInstallationOwners({ actor: EDITOR })).toEqual({ status: 'forbidden' });
    expect(await client.listInstallationOwners({ actor: READER })).toEqual({ status: 'forbidden' });
    expect(await client.listInstallationOwners({ actor: NOBODY })).toEqual({ status: 'not-found' });

    expect(await client.listInstallationOwners({ actor: ROOT })).toEqual({
      status: 'owners',
      owners: [asPerson(ROOT, true)],
    });

    await client.setInstallationOwner({ actor: ROOT, email: OWNER.email, value: true, now: T0 + 1 });
    expect(await client.listInstallationOwners({ actor: ROOT })).toEqual({
      status: 'owners',
      owners: [asPerson(OWNER, true), asPerson(ROOT, true)],
    });
  });

  it('seeds a 6.0 sample study into its own project, clears it cleanly, and leaves zero dangling references', async () => {
    for (const nonOwner of [OWNER, EDITOR, READER]) {
      expect(await client.readSampleStatus({ actor: nonOwner })).toEqual({ status: 'forbidden' });
      expect(await client.seedSampleStudy({ actor: nonOwner, now: T0 })).toEqual({ status: 'forbidden' });
      expect(await client.clearSampleStudy({ actor: nonOwner, now: T0 })).toEqual({ status: 'forbidden' });
    }
    expect(await client.seedSampleStudy({ actor: OPERATOR, now: T0 })).toEqual({ status: 'forbidden' });

    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({ status: 'sample', loaded: false });

    const seeded = await client.seedSampleStudy({ actor: ROOT, now: T0 });
    expect(seeded).toEqual({
      status: 'seeded',
      projectId: SAMPLE_PROJECT_ID,
      studyId: SAMPLE_STUDY_ID,
    });
    expect(await dangling()).toEqual({});

    expect(await client.seedSampleStudy({ actor: ROOT, now: T0 + 1 })).toEqual({ status: 'already-seeded' });
    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({
      status: 'sample',
      loaded: true,
      projectId: SAMPLE_PROJECT_ID,
      studyId: SAMPLE_STUDY_ID,
      studyName: SAMPLE_STUDY_NAME,
    });

    // The sample study showcases the full 6.0 workbench: protocol blocks, 6.0 turns,
    // human + model passages, proposed codes, decisions, cross-case deviant case, and memos.
    const studies = await client.listStudies({ actor: ROOT, projectId: SAMPLE_PROJECT_ID, now: T0 + 2 });
    expect(studies).toMatchObject({
      status: 'studies',
      studies: [{ id: SAMPLE_STUDY_ID, name: SAMPLE_STUDY_NAME, interviews: SAMPLE_INTERVIEW_COUNT }],
    });

    const studyRead = await client.readStudy({ actor: ROOT, studyId: SAMPLE_STUDY_ID });
    expect(studyRead.status).toBe('found');
    if (studyRead.status === 'found') {
      const validated = validateProtocol(studyRead.current.protocol);
      expect(validated.ok).toBe(true);
      expect(studyRead.current.protocol.consent.blocks.length).toBeGreaterThanOrEqual(3);
      expect(studyRead.current.protocol.instructions.length).toBeGreaterThanOrEqual(2);
      expect(studyRead.current.protocol.reading.codebook.length).toBeGreaterThanOrEqual(4);
      expect(studyRead.current.protocol.guide.some((item) => item.kind === 'closing')).toBe(true);
    }

    const listedInterviews = await client.listInterviews({ actor: ROOT, studyId: SAMPLE_STUDY_ID });
    expect(listedInterviews.status).toBe('interviews');
    if (listedInterviews.status === 'interviews') {
      expect(listedInterviews.interviews).toHaveLength(SAMPLE_INTERVIEW_COUNT);
      expect(listedInterviews.interviews.map((entry) => entry.number)).toEqual([1, 2, 3, 4]);
      expect(listedInterviews.interviews.some((entry) => entry.ended?.how === 'finished')).toBe(true);

      let humanPassages = 0;
      let modelCodebookPassages = 0;
      let modelProposedPassages = 0;
      let passageDecisions = 0;
      for (const summary of listedInterviews.interviews) {
        const interviewRead = await client.readInterview({
          actor: ROOT,
          studyId: SAMPLE_STUDY_ID,
          number: summary.number,
        });
        expect(interviewRead.status).toBe('found');
        if (interviewRead.status === 'found') {
          expect(interviewRead.transcript.kind).toBe('turns');
          if (interviewRead.transcript.kind === 'turns') {
            expect(interviewRead.transcript.turns.length).toBeGreaterThanOrEqual(8);
            const interviewerTurns = interviewRead.transcript.turns.filter((turn) => turn.role === 'interviewer');
            expect(interviewerTurns.length).toBeGreaterThanOrEqual(4);
            expect(interviewerTurns.every((turn) => turn.execution.release.length > 0)).toBe(true);
          }
        }

        const readingsReply = await client.listReadings({ actor: ROOT, interviewId: summary.id });
        expect(readingsReply.status).toBe('readings');
        if (readingsReply.status === 'readings') {
          expect(readingsReply.readings).toHaveLength(1);
          expect(readingsReply.readings[0].state).toBe('complete');
          for (const passage of readingsReply.passages) {
            if (passage.source === 'person') humanPassages += 1;
            else if (passage.code && 'codeId' in passage.code) modelCodebookPassages += 1;
            else if (passage.code && 'proposed' in passage.code) modelProposedPassages += 1;
          }
          passageDecisions += readingsReply.decisions.length;
        }
      }
      expect(humanPassages).toBeGreaterThanOrEqual(4);
      expect(modelCodebookPassages).toBeGreaterThanOrEqual(6);
      expect(modelProposedPassages).toBeGreaterThanOrEqual(2);
      expect(passageDecisions).toBeGreaterThanOrEqual(2);
    }

    const crossCaseReply = await client.listCrossCaseReadings({ actor: ROOT, studyId: SAMPLE_STUDY_ID });
    expect(crossCaseReply.status).toBe('cross-case-readings');
    if (crossCaseReply.status === 'cross-case-readings') {
      expect(crossCaseReply.readings).toHaveLength(1);
      const comparison = crossCaseReply.readings[0];
      expect(comparison.sources).toHaveLength(SAMPLE_INTERVIEW_COUNT);
      expect(comparison.reading.patterns.some((pattern) => pattern.challenging.length > 0)).toBe(true);
      expect(comparison.reading.divergences.length).toBeGreaterThanOrEqual(1);
      expect(crossCaseReply.decisions.some((decision) => decision.target.kind === 'pattern')).toBe(true);
    }

    const studyMemos = await client.listMemos({
      actor: ROOT,
      studyId: SAMPLE_STUDY_ID,
      target: { kind: 'study' },
    });
    expect(studyMemos.status).toBe('memos');
    if (studyMemos.status === 'memos') {
      expect(studyMemos.memos.length).toBeGreaterThanOrEqual(1);
    }

    const exportStudy = await client.readExportStudy({ actor: ROOT, studyId: SAMPLE_STUDY_ID });
    expect(exportStudy.status).toBe('found');
    if (exportStudy.status === 'found') {
      expect(exportStudy.interviewCount).toBe(SAMPLE_INTERVIEW_COUNT);
      expect(exportStudy.crossCase).toHaveLength(1);
      const exportPage = await client.readExportInterviews({
        actor: ROOT,
        studyId: SAMPLE_STUDY_ID,
        cursor: null,
        maximum: 10,
        expectedSnapshot: exportStudy.snapshot,
      });
      expect(exportPage.status).toBe('page');
      if (exportPage.status === 'page') {
        expect(exportPage.items).toHaveLength(SAMPLE_INTERVIEW_COUNT);
      }
    }

    // Clearing removes the sample study and its empty sample project cleanly, allowing re-seeding.
    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 10 })).toEqual({ status: 'cleared' });
    expect(await dangling()).toEqual({});
    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({ status: 'sample', loaded: false });

    expect(await client.seedSampleStudy({ actor: ROOT, now: T0 + 20 })).toEqual({
      status: 'seeded',
      projectId: SAMPLE_PROJECT_ID,
      studyId: SAMPLE_STUDY_ID,
    });
    expect(await dangling()).toEqual({});
  });

  it('refuses to clear the sample study once real participant data exists', async () => {
    await client.seedSampleStudy({ actor: ROOT, now: T0 });
    await sql(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, sample_fixture, number)
       VALUES ('interview-real-participant', ?, '{}', 'fp-real', ?, ?, 0, 99)`,
      SAMPLE_STUDY_ID,
      T0 + 5,
      T0 + 5,
    );
    await sql(`UPDATE studies SET next_interview_number = 100 WHERE id = ?`, SAMPLE_STUDY_ID);

    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 10 })).toEqual({
      status: 'has-participant-data',
    });
    expect(await client.readSampleStatus({ actor: ROOT })).toMatchObject({ status: 'sample', loaded: true });
    expect(await dangling()).toEqual({});
  });

  it('refuses to clear the sample study when a real participant session is open', async () => {
    await client.seedSampleStudy({ actor: ROOT, now: T0 });
    await client.setCollecting({ actor: ROOT, studyId: SAMPLE_STUDY_ID, collecting: 'open', now: T0 + 1 });
    const createdLink = await client.createLink({
      actor: ROOT,
      studyId: SAMPLE_STUDY_ID,
      label: 'Live recruitment link',
      expiresAt: null,
      now: T0 + 2,
    });
    expect(createdLink.status).toBe('created');
    if (createdLink.status !== 'created') return;

    await sql(
      `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by)
       VALUES (?, ?, ?, 1, 'en', ?, ?, ?)`,
      'f'.repeat(64),
      SAMPLE_STUDY_ID,
      createdLink.link.id,
      T0 + 3,
      T0 + 3,
      T0 + 86_400_000,
    );

    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 10 })).toEqual({
      status: 'has-participant-data',
    });
    expect(await dangling()).toEqual({});
  });

  it('never deletes a user project when a moved sample study is cleared, or exposes real studies when another installation owner re-seeds', async () => {
    // 1. Move the sample study into an empty real user project, then clear the sample study.
    await client.seedSampleStudy({ actor: ROOT, now: T0 });
    const createdProject = await client.createProject({
      actor: ROOT,
      name: 'Real fieldwork project',
      now: T0 + 1,
    });
    expect(createdProject.status).toBe('created');
    if (createdProject.status !== 'created') return;
    const realProjectId = createdProject.project.id;

    await client.addMember({
      actor: ROOT,
      projectId: realProjectId,
      email: EDITOR.email,
      role: 'write',
      now: T0 + 2,
    });
    expect(
      await client.moveStudy({
        actor: ROOT,
        studyId: SAMPLE_STUDY_ID,
        projectId: realProjectId,
        now: T0 + 3,
      }),
    ).toEqual({ status: 'moved' });

    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 4 })).toEqual({ status: 'cleared' });
    expect(await dangling()).toEqual({});

    // The real user project and its members survive intact; empty SAMPLE_PROJECT_ID is cleaned up.
    const listedProjects = await client.listProjects({ actor: ROOT });
    expect(listedProjects.status).toBe('projects');
    if (listedProjects.status === 'projects') {
      expect(listedProjects.projects.some((p) => p.id === realProjectId)).toBe(true);
      expect(listedProjects.projects.some((p) => p.id === SAMPLE_PROJECT_ID)).toBe(false);
    }
    const realMembers = await client.listMembers({ actor: ROOT, projectId: realProjectId });
    expect(realMembers.status).toBe('members');
    if (realMembers.status === 'members') {
      expect(realMembers.members).toHaveLength(2);
    }

    // 2. Keep SAMPLE_PROJECT_ID owned by ROOT (by placing a real study in it and clearing the sample study),
    // then have a second installation owner (OWNER) re-seed the sample study and open it.
    await client.seedSampleStudy({ actor: ROOT, now: T0 + 10 });
    const sampleRead = await client.readStudy({ actor: ROOT, studyId: SAMPLE_STUDY_ID });
    expect(sampleRead.status).toBe('found');
    if (sampleRead.status !== 'found') return;

    await client.saveRevision({
      actor: ROOT,
      studyId: 'real-study-in-sample-project',
      expectedRevision: 0,
      projectId: SAMPLE_PROJECT_ID,
      protocol: { ...sampleRead.current.protocol, name: 'Kept study' },
      idempotencyKey: 'keep-sample-project-alive',
      now: T0 + 11,
    });
    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 12 })).toEqual({ status: 'cleared' });

    await client.setInstallationOwner({ actor: ROOT, email: OWNER.email, value: true, now: T0 + 13 });
    const seeded = await client.seedSampleStudy({ actor: OWNER, now: T0 + 14 });
    expect(seeded).toMatchObject({ status: 'seeded', studyId: SAMPLE_STUDY_ID });
    if (seeded.status !== 'seeded') throw new Error(seeded.status);
    expect(await client.readStudy({ actor: OWNER, studyId: SAMPLE_STUDY_ID })).toMatchObject({ status: 'found' });
    expect(await client.readStudy({ actor: OWNER, studyId: 'real-study-in-sample-project' })).toEqual({ status: 'not-found' });
    expect(seeded.projectId).not.toBe(SAMPLE_PROJECT_ID);
    expect(await client.clearSampleStudy({ actor: OWNER, now: T0 + 15 })).toEqual({ status: 'cleared' });
    expect(await sql('SELECT id FROM projects WHERE id = ?', seeded.projectId)).toEqual([]);
    expect(await dangling()).toEqual({});
  });

  it('exports a seeded sample study via exportBackupPage and restores it cleanly via importBackupChunk into a fresh WorkspaceStore', async () => {
    expect(isProjectId(SAMPLE_PROJECT_ID)).toBe(true);
    expect(await client.seedSampleStudy({ actor: ROOT, now: T0 })).toMatchObject({ status: 'seeded' });
    const comparisonQuery = { actor: ROOT, studyId: SAMPLE_STUDY_ID };
    const sourceComparison = await client.listCrossCaseReadings(comparisonQuery);
    expect(sourceComparison.status).toBe('cross-case-readings');
    expect(await dangling()).toEqual({});

    // Simulate a frozen source installation at an earlier recovery epoch before exporting backup pages.
    const sourceEpoch = `ep_${'0'.repeat(31)}e`;
    await sql(
      `UPDATE workspace_meta
          SET activated_epoch = ?,
              maintenance_state = 'frozen',
              maintenance_version = 4`,
      sourceEpoch,
    );

    const sourceStub = workspaceStub();
    let writer: BackupWriter | null = null;
    let watermark: { maintenanceVersion: number; mutationSeq: number } | null = null;
    const chunks: BackupChunkRecord[] = [];
    for (const family of BACKUP_FAMILY_NAMES) {
      let cursor: string | null = null;
      do {
        const page = (await sourceStub.exportBackupPage({
          watermark,
          family,
          cursor,
          pageSize: 100,
        })) as BackupPageOutcome;
        expect(page.status).toBe('ok');
        if (page.status !== 'ok') return;
        const pageWatermark = page.watermark;
        watermark = pageWatermark;
        writer ??= new BackupWriter({
          schemaVersion: page.schemaVersion,
          sourceWorkspaceId: page.workspaceId,
          exportedAt: T0 + 50,
          watermark: pageWatermark,
        });
        if (page.rows.length > 0) {
          chunks.push(await writer.chunk(family, page.rows, pageWatermark));
        }
        cursor = page.nextCursor;
      } while (cursor !== null);
    }
    const { manifest: manifestRecord, trailer } = await writer!.finish();
    expect(manifestRecord.manifest).toMatchObject({ formatVersion: 6, schemaVersion: 6 });
    const lines = [...chunks, manifestRecord, trailer].map(encodeBackupRecord);
    const validatedBackup = await validateBackupLines(lines);
    expect(validatedBackup.status).toBe('valid');

    // Reset to a brand-new empty WorkspaceStore, enter recovery, and import every chunk + finalize.
    await reset();
    const targetStub = workspaceStub();
    const initialMeta = (await sql(`SELECT maintenance_version FROM workspace_meta`))[0] as {
      maintenance_version: number;
    };
    expect(
      await targetStub.transitionMaintenance({
        expectedState: 'open',
        expectedVersion: initialMeta.maintenance_version,
        nextState: 'recovery',
        now: T0 + 100,
      }),
    ).toMatchObject({ status: 'transitioned', state: 'recovery' });

    const importManifest = importManifestOf(manifestRecord.manifest);
    for (const chunk of chunks) {
      expect(
        await targetStub.importBackupChunk({
          manifest: importManifest,
          chunk: {
            family: chunk.family,
            index: chunk.index,
            sha256: chunk.sha256,
            rows: chunk.rows,
          },
          now: T0 + 101,
        }),
      ).toEqual({ status: 'accepted', family: chunk.family, index: chunk.index, duplicate: false });
    }
    const finalized = await targetStub.importBackupChunk({
      manifest: importManifest,
      chunk: null,
      finalize: true,
      now: T0 + 102,
    });
    expect(finalized).toMatchObject({
      status: 'finalized',
      counts: {
        interviews: SAMPLE_INTERVIEW_COUNT,
        sessions: SAMPLE_INTERVIEW_COUNT,
        readings: SAMPLE_INTERVIEW_COUNT,
        cross_case_readings: 1,
      },
    });
    expect(await dangling()).toEqual({});

    // Activate the current deployment recovery epoch, reopen the restored store, and read the sample study.
    expect(
      await targetStub.activateRecoveryEpoch({
        expectedActivatedEpoch: sourceEpoch,
        now: T0 + 103,
      }),
    ).toMatchObject({ status: 'activated' });
    const restoredMeta = (await sql(`SELECT maintenance_version FROM workspace_meta`))[0] as {
      maintenance_version: number;
    };
    expect(
      await targetStub.transitionMaintenance({
        expectedState: 'recovery',
        expectedVersion: restoredMeta.maintenance_version,
        nextState: 'open',
        now: T0 + 104,
      }),
    ).toMatchObject({ status: 'transitioned', state: 'open' });

    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({
      status: 'sample',
      loaded: true,
      projectId: SAMPLE_PROJECT_ID,
      studyId: SAMPLE_STUDY_ID,
      studyName: SAMPLE_STUDY_NAME,
    });
    expect(await client.listCrossCaseReadings(comparisonQuery)).toEqual(sourceComparison);
    expect(await dangling()).toEqual({});
  });
});
