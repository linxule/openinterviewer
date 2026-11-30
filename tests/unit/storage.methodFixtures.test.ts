// @vitest-environment node
// The route-test fixtures for 6.0 methods: a scripted object answers a method
// with the method's own input and reply types, and records attributed to an
// actor name the person that actor resolves to.
import { describe, expect, it } from 'vitest';
import { createDurableWorkspaceMethods } from '@/lib/storage/durableObject';
import {
  ADA,
  BEN,
  CLOUDFLARE_ENV,
  WORKSPACE_ID,
  memoBy,
  personFor,
  personPassageBy,
  revisionBy,
  scriptMethod,
  scriptedWorkspace,
} from '../fixtures/workerRuntime';

function methodsOver(workspace: ReturnType<typeof scriptedWorkspace>) {
  return createDurableWorkspaceMethods({
    namespace: workspace.namespace as never,
    workspaceId: WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: CLOUDFLARE_ENV.RATE_LIMIT_SALT,
  });
}

describe('6.0 method fixtures', () => {
  it('a scripted method sees the caller\'s actor, and a record by another actor names that person', async () => {
    const workspace = scriptedWorkspace();
    const theirs = revisionBy(BEN, { studyId: 's-1', revision: 3 });
    scriptMethod(workspace, 'saveRevision', (input) =>
      input.expectedRevision === 3 ? { status: 'saved', revision: 4 } : { status: 'stale', current: theirs, people: [personFor(BEN)] });

    const reply = await methodsOver(workspace).saveRevision({
      actor: ADA, studyId: 's-1', expectedRevision: 2, protocol: theirs.protocol, idempotencyKey: 'k', now: 1,
    });

    expect(reply).toEqual({ status: 'stale', current: theirs, people: [personFor(BEN)] });
    expect(theirs.createdBy).toEqual({ by: personFor(BEN).id });
    expect(workspace.inputs('saveRevision').map((input) => input.actor)).toEqual([ADA]);
  });

  it('records by two people are told apart, and one person is the same person every time', () => {
    expect(personFor(ADA)).toEqual(personFor({ ...ADA }));
    expect(personFor(ADA).id).not.toBe(personFor(BEN).id);
    expect(memoBy(ADA, { text: 'Read again' }).by).toBe(personFor(ADA).id);
    expect(personPassageBy(BEN).by).toBe(personFor(BEN).id);
  });

  it('a 6.0 method left unscripted is lost: a write is ambiguous, a read unavailable', async () => {
    const methods = methodsOver(scriptedWorkspace());
    expect(await methods.addMemo({ actor: ADA, studyId: 's', target: { kind: 'study' }, text: 'x', now: 1 }))
      .toEqual({ status: 'ambiguous' });
    expect(await methods.listMemos({ actor: ADA, studyId: 's', target: { kind: 'study' } })).toEqual({ status: 'unavailable' });
  });
});
