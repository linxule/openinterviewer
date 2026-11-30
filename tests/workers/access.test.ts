// The one authorization table, row by row, against real rows in the
// object's SQLite: what an owner, an editor, a reader, someone outside the
// project and an installation owner who is not a member may each do.
import { beforeEach, describe, expect, it } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { ACTIONS, authorize, type AccessTarget, type Action, type Grant } from '../../cloudflare/workspace/access';
import type { Actor } from '../../src/lib/people/types';
import { testEnv, workspaceStub } from './helpers';
import { sql } from './fixtures';
import {
  EDITOR, NIGHT, NOBODY, NOWHERE, OPERATOR, OTHER, OUTSIDER, OWNER, READER, ROOT, STUDY,
  idOf, asPerson, seedInstallation, seedResearch,
} from './peopleFixtures';

beforeEach(async () => {
  await reset();
  await seedInstallation();
  await seedResearch();
});

function ask(actor: Actor, action: Action, target: AccessTarget): Promise<Grant> {
  return runInDurableObject(workspaceStub(), (_instance, state) => authorize(
    { sql: state.storage.sql, storage: state.storage, env: testEnv, objectName: testEnv.WORKSPACE_ID },
    actor, action, target,
  ));
}

const G = 'granted', F = 'forbidden', N = 'not-found';
const installation: AccessTarget = { kind: 'installation' };
const project: AccessTarget = { kind: 'project', projectId: NIGHT };
const study: AccessTarget = { kind: 'study', studyId: STUDY };
const interview: AccessTarget = { kind: 'interview', interviewId: 'interview-1' };
const link: AccessTarget = { kind: 'link', linkId: 'link-1' };
const memo: AccessTarget = { kind: 'memo', memoId: 'memo-1' };
const passage: AccessTarget = { kind: 'passage', passageId: 'passage-1' };
const crossCase: AccessTarget = { kind: 'cross-case', crossCaseId: 'cross-1' };
const move: AccessTarget = { kind: 'move', studyId: STUDY, projectId: OTHER };

/** Each row: what the owner, an editor, a reader, someone outside the project and a non-member installation owner get. */
const ROWS: Array<[row: string, action: Action, target: AccessTarget, expected: [string, string, string, string, string]]> = [
  ['see the project and what is in it', 'see', project, [G, G, G, N, N]],
  ['download files', 'download', study, [G, G, G, N, N]],
  ['create a study, save a version, pause, end interviews, make or revoke a link', 'collect', link, [G, G, F, N, N]],
  ['delete an interview', 'delete-interview', interview, [G, G, F, N, N]],
  ['run paid analysis', 'analyze', interview, [G, G, F, N, N]],
  ['add passages, codes, corrections and memos', 'annotate', passage, [G, G, F, N, N]],
  ['edit or delete a memo', 'edit-own-memo', memo, [G, G, F, N, N]],
  ['delete a study', 'delete-study', study, [G, F, F, N, N]],
  ['move a study to a project where they can edit', 'move-study', move, [G, F, F, N, N]],
  ['rename the project, manage members, hand over, delete it', 'manage-project', project, [G, F, F, N, N]],
  ['leave the project', 'leave', project, [G, G, G, N, N]],
  ['assign a new owner to a project', 'assign-owner', project, [F, F, F, F, G]],
  ['create a project', 'create-project', installation, [F, F, F, F, G]],
  ['manage installation owners and the Installation page', 'installation', installation, [F, F, F, F, G]],
  ['ask about themselves', 'self', installation, [G, G, G, G, G]],
];

describe('the authorization table', () => {
  it.each(ROWS)('who may %s', async (_row, action, target, expected) => {
    const replies = [];
    for (const actor of [OWNER, EDITOR, READER, OUTSIDER, ROOT]) replies.push((await ask(actor, action, target)).status);
    expect(replies).toEqual(expected);
  });

  it('has a row here for every action', () => {
    expect(new Set(ROWS.map(([, action]) => action))).toEqual(new Set(ACTIONS));
  });

  it('a grant carries the person and their role in the project', async () => {
    expect(await ask(EDITOR, 'see', study)).toEqual({ status: 'granted', person: asPerson(EDITOR), role: 'write' });
    expect(await ask(ROOT, 'create-project', installation)).toEqual({ status: 'granted', person: asPerson(ROOT, true), role: null });
  });

  it('finds the project through whatever the method names, and nothing through an id that is not there', async () => {
    for (const target of [project, study, interview, link, memo, passage, crossCase]) {
      expect({ target, reply: (await ask(READER, 'see', target)).status }).toEqual({ target, reply: G });
      expect({ target, reply: (await ask(OUTSIDER, 'see', target)).status }).toEqual({ target, reply: N });
    }
    const missing: AccessTarget[] = [
      { kind: 'project', projectId: NOWHERE }, { kind: 'study', studyId: 'no-study' }, { kind: 'interview', interviewId: 'no-interview' },
      { kind: 'link', linkId: 'no-link' }, { kind: 'memo', memoId: 'no-memo' }, { kind: 'passage', passageId: 'no-passage' },
      { kind: 'cross-case', crossCaseId: 'no-reading' }, { kind: 'move', studyId: 'no-study', projectId: OTHER },
    ];
    for (const target of missing) {
      expect({ target, reply: (await ask(OWNER, 'see', target)).status }).toEqual({ target, reply: N });
    }
    expect((await ask(ROOT, 'assign-owner', { kind: 'project', projectId: NOWHERE })).status).toBe(N);
  });

  it('a study in no project is not found by anyone', async () => {
    await sql(`UPDATE studies SET project_id = NULL WHERE id = ?`, STUDY);
    expect((await ask(OWNER, 'see', study)).status).toBe(N);
  });

  it('moving a study needs an editor where it goes: a reader there is refused, and a stranger there learns nothing', async () => {
    const elsewhere = '33333333-3333-4333-8333-333333333333';
    await sql(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Elsewhere', 1, 1)`, elsewhere);
    const to = (projectId: string): AccessTarget => ({ kind: 'move', studyId: STUDY, projectId });
    expect((await ask(OWNER, 'move-study', to(elsewhere))).status).toBe(N);
    expect((await ask(OWNER, 'move-study', to(NOWHERE))).status).toBe(N);
    await sql(`INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'read')`, elsewhere, idOf(OWNER));
    expect((await ask(OWNER, 'move-study', to(elsewhere))).status).toBe(F);
    await sql(`UPDATE project_members SET role = 'write' WHERE project_id = ?`, elsewhere);
    expect(await ask(OWNER, 'move-study', to(elsewhere))).toEqual({ status: G, person: asPerson(OWNER), role: 'owner' });
  });

  it('an email the installation does not know may ask only about itself, as nobody', async () => {
    for (const action of ACTIONS) {
      const target = action === 'self' || action === 'installation' || action === 'create-project' ? installation : project;
      expect({ action, reply: await ask(NOBODY, action, target) }).toEqual({
        action,
        reply: action === 'self' ? { status: G, person: null, role: null } : { status: N },
      });
    }
  });

  it('the operator acts on the installation and on nothing in a project', async () => {
    for (const action of ACTIONS) {
      expect({ action, reply: await ask(OPERATOR, action, action === 'installation' ? installation : project) }).toEqual({
        action,
        reply: action === 'installation' ? { status: G, person: null, role: null } : { status: F },
      });
    }
  });
});
