import { reset } from 'cloudflare:test';
import { beforeEach, expect, it } from 'vitest';
import { restoreRefuses } from './conversationFixtures';
import { T0 } from './fixtures';
import { workspaceStub } from './helpers';
import { ROOT, seedInstallation } from './peopleFixtures';

beforeEach(async () => {
  await reset();
  await seedInstallation();
});

it('can restore after clearing a populated sample, or deleting its interview, study and empty project separately', async () => {
  const store = workspaceStub();
  const input = { actor: ROOT, now: T0 };
  expect((await store.seedSampleStudy(input)).status).toBe('seeded');
  expect(await store.clearSampleStudy(input)).toEqual({ status: 'cleared' });
  expect(await restoreRefuses()).toEqual({});

  const seeded = await store.seedSampleStudy(input);
  if (seeded.status !== 'seeded') throw new Error(seeded.status);
  const { studyId, projectId } = seeded;
  const listed = await store.listInterviews({ actor: ROOT, studyId });
  if (listed.status !== 'interviews') throw new Error(listed.status);
  expect(await store.deleteInterview({ ...input, interviewId: listed.interviews[0].id })).toEqual({ status: 'deleted' });
  expect(await restoreRefuses()).toEqual({});
  expect(await store.deleteStudy({ ...input, studyId })).toEqual({ status: 'deleted' });
  expect(await restoreRefuses()).toEqual({});
  expect(await store.deleteProject({ ...input, projectId })).toEqual({ status: 'deleted' });
  expect(await restoreRefuses()).toEqual({});
});
