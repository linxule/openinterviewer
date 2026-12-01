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
});
