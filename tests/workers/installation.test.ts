import { beforeEach, describe, expect, it } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import { SAMPLE_PROJECT_ID } from '../../cloudflare/workspace/sample';
import { DEMO_INTERVIEWS, DEMO_STUDY_CONFIG } from '../../src/lib/demoData';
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
      studyId: DEMO_STUDY_CONFIG.id,
    });
    expect(await dangling()).toEqual({});

    expect(await client.seedSampleStudy({ actor: ROOT, now: T0 + 1 })).toEqual({ status: 'already-seeded' });
    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({
      status: 'sample',
      loaded: true,
      projectId: SAMPLE_PROJECT_ID,
      studyId: DEMO_STUDY_CONFIG.id,
      studyName: DEMO_STUDY_CONFIG.name,
    });

    // The sample study is visible in the sample project's 6.0 study list and has numbered interviews.
    const studies = await client.listStudies({ actor: ROOT, projectId: SAMPLE_PROJECT_ID, now: T0 + 2 });
    expect(studies).toMatchObject({
      status: 'studies',
      studies: [{ id: DEMO_STUDY_CONFIG.id, name: DEMO_STUDY_CONFIG.name, interviews: DEMO_INTERVIEWS.length }],
    });

    // Clearing removes the sample study and its empty sample project cleanly, allowing re-seeding.
    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 10 })).toEqual({ status: 'cleared' });
    expect(await dangling()).toEqual({});
    expect(await client.readSampleStatus({ actor: ROOT })).toEqual({ status: 'sample', loaded: false });

    expect(await client.seedSampleStudy({ actor: ROOT, now: T0 + 20 })).toEqual({
      status: 'seeded',
      projectId: SAMPLE_PROJECT_ID,
      studyId: DEMO_STUDY_CONFIG.id,
    });
    expect(await dangling()).toEqual({});
  });

  it('refuses to clear the sample study once real participant data exists', async () => {
    await client.seedSampleStudy({ actor: ROOT, now: T0 });
    await sql(
      `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, sample_fixture, number)
       VALUES ('interview-real-participant', ?, '{}', 'fp-real', ?, ?, 0, 99)`,
      DEMO_STUDY_CONFIG.id,
      T0 + 5,
      T0 + 5,
    );
    await sql(`UPDATE studies SET next_interview_number = 100 WHERE id = ?`, DEMO_STUDY_CONFIG.id);

    expect(await client.clearSampleStudy({ actor: ROOT, now: T0 + 10 })).toEqual({
      status: 'has-participant-data',
    });
    expect(await client.readSampleStatus({ actor: ROOT })).toMatchObject({ status: 'sample', loaded: true });
    expect(await dangling()).toEqual({});
  });

  it('never deletes a user project when a moved sample study is cleared, and grants membership when re-seeding into an existing sample project', async () => {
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
        studyId: DEMO_STUDY_CONFIG.id,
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
    const sampleRead = await client.readStudy({ actor: ROOT, studyId: DEMO_STUDY_CONFIG.id });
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
    expect(await client.seedSampleStudy({ actor: OWNER, now: T0 + 14 })).toEqual({
      status: 'seeded',
      projectId: SAMPLE_PROJECT_ID,
      studyId: DEMO_STUDY_CONFIG.id,
    });

    const openedBySecondOwner = await client.readStudy({ actor: OWNER, studyId: DEMO_STUDY_CONFIG.id });
    expect(openedBySecondOwner.status).toBe('found');
    expect(await dangling()).toEqual({});
  });
});
