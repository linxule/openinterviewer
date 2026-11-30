// People, membership and 6.0 projects through the object's own methods, on
// real SQLite: the first owner, invitations, removal, handing over, the
// successor an installation owner names, and what someone outside a project
// is told.
import { beforeEach, describe, expect, it } from 'vitest';
import { reset } from 'cloudflare:test';
import type { Actor } from '../../src/lib/people/types';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import { testEnv, workspaceStub } from './helpers';
import { count, mutationSeq, setMaintenance, sql, T0 } from './fixtures';
import {
  EDITOR, NIGHT, NOBODY, NOWHERE, OPERATOR, OTHER, OUTSIDER, OWNER, READER, ROOT, STUDY,
  idOf, membersOf, asPerson, seedInstallation, seedResearch,
} from './peopleFixtures';

const stub = workspaceStub;
/** The Worker's storage client over the same object. */
const client = createDurableWorkspaceMethods({
  namespace: testEnv.WORKSPACE_STORE, workspaceId: testEnv.WORKSPACE_ID, jurisdiction: '', rateLimitSalt: String(testEnv.RATE_LIMIT_SALT),
});
const person = (email: string): Actor => ({ kind: 'person', email });
const NOT_FOUND = { status: 'not-found' };
const FORBIDDEN = { status: 'forbidden' };

beforeEach(async () => {
  await reset();
});

describe('the first owner', () => {
  it('bootstrapOwner works once, on a frozen workspace, and gives that person every project that has no owner', async () => {
    await sql(`INSERT INTO people (id, email, created_at) VALUES ('person-kept', 'kept@example.test', 1)`);
    await sql(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'A', 1, 1), (?, 'B', 2, 2)`, NIGHT, OTHER);
    await sql(`INSERT INTO project_members (project_id, person_id, role) VALUES (?, 'person-kept', 'owner')`, OTHER);
    await setMaintenance('frozen');
    const before = await mutationSeq();

    const reply = await stub().bootstrapOwner({ email: '  Admin@Uni.Test ', now: T0 });
    expect(reply).toEqual({ status: 'created', person: { id: expect.any(String), email: 'admin@uni.test', name: null, installationOwner: true } });
    expect(await membersOf(NIGHT)).toEqual({ 'admin@uni.test': 'owner' });
    expect(await membersOf(OTHER)).toEqual({ 'kept@example.test': 'owner' });
    expect(await mutationSeq()).toBe(before + 1);

    expect(await stub().bootstrapOwner({ email: 'second@uni.test', now: T0 })).toEqual({ status: 'already-bootstrapped' });
    expect(await stub().bootstrapOwner({ email: 'admin@uni.test', now: T0 })).toEqual({ status: 'already-bootstrapped' });
    expect(await count('people')).toBe(2);
    expect(await mutationSeq()).toBe(before + 1);
  });

  it('an address that is not an email bootstraps nobody', async () => {
    expect(await stub().bootstrapOwner({ email: 'not an email', now: T0 })).toEqual({ status: 'invalid' });
    expect(await count('people')).toBe(0);
  });

  it('bootstrapOwner works in every maintenance state, and never under another recovery epoch', async () => {
    for (const state of ['open', 'draining', 'frozen', 'recovery'] as const) {
      await reset();
      await setMaintenance(state);
      expect({ state, reply: (await stub().bootstrapOwner({ email: 'admin@uni.test', now: T0 })).status }).toEqual({ state, reply: 'created' });
    }
    await reset();
    await setMaintenance('frozen');
    await sql(`UPDATE workspace_meta SET activated_epoch = ?`, `ep_${'0'.repeat(31)}f`);
    expect(await stub().bootstrapOwner({ email: 'admin@uni.test', now: T0 })).toEqual({ status: 'held', reason: 'recovery-epoch-mismatch' });
    expect(await count('people')).toBe(0);
  });

  it('an installation owner creates a project and owns it; nobody else creates one', async () => {
    await seedInstallation();
    const reply = await stub().createProject({ actor: ROOT, name: '  Ward rounds  ', now: T0 + 5 });
    expect(reply).toEqual({
      status: 'created',
      project: { id: expect.any(String), name: 'Ward rounds', owner: asPerson(ROOT, true), role: 'owner', createdAt: T0 + 5, updatedAt: T0 + 5 },
    });
    const { id } = (reply as Extract<typeof reply, { status: 'created' }>).project;
    expect(await membersOf(id)).toEqual({ [ROOT.email]: 'owner' });

    expect(await stub().createProject({ actor: OWNER, name: 'Mine', now: T0 })).toEqual(FORBIDDEN);
    expect(await stub().createProject({ actor: NOBODY, name: 'Mine', now: T0 })).toEqual(NOT_FOUND);
    expect(await stub().createProject({ actor: ROOT, name: '   ', now: T0 })).toEqual({ status: 'invalid' });
    expect(await count('projects')).toBe(3);
  });
});

describe('who is asking', () => {
  beforeEach(seedInstallation);

  it('an email the installation does not know is unknown, sees no project, and nothing is stored for it', async () => {
    expect(await stub().whoAmI({ actor: NOBODY })).toEqual({ status: 'unknown' });
    expect(await client.whoAmI({ actor: NOBODY })).toEqual({ status: 'unknown' });
    expect(await stub().listProjects({ actor: NOBODY })).toEqual({ status: 'projects', projects: [] });
    expect(await stub().setName({ actor: NOBODY, name: 'Nobody', now: T0 })).toEqual(NOT_FOUND);
    expect(await count('people')).toBe(5);
  });

  it('a person sees themselves with their memberships and sets their own name', async () => {
    expect(await stub().whoAmI({ actor: EDITOR })).toEqual({
      status: 'person',
      person: asPerson(EDITOR),
      memberships: [
        { projectId: NIGHT, personId: idOf(EDITOR), role: 'write' },
        { projectId: OTHER, personId: idOf(EDITOR), role: 'write' },
      ],
    });
    expect(await stub().setName({ actor: EDITOR, name: '  Edie Ncube ', now: T0 })).toEqual({ status: 'saved' });
    expect(await stub().setName({ actor: EDITOR, name: '   ', now: T0 })).toEqual({ status: 'invalid' });
    expect(await stub().setName({ actor: EDITOR, name: 'x'.repeat(201), now: T0 })).toEqual({ status: 'invalid' });
    const reply = await stub().whoAmI({ actor: EDITOR });
    expect(reply.status === 'person' && reply.person.name).toBe('Edie Ncube');
  });
});

describe('what is taken as an address or a name', () => {
  beforeEach(seedInstallation);

  const NOT_ADDRESSES = [
    'dana', 'dana@uni', '@uni.test', 'dana@.test', 'dana@uni.', 'dana@@uni.test', 'dana@uni@x.test', 'da na@uni.test',
    'dana\u0000@uni.test', '\u0000dana@uni.test', 'dana@uni\u0007.test', 'dana\u200b@uni.test', 'dana@uni.test\u009f', `${'d'.repeat(320)}@uni.test`,
  ];

  it('an address nobody could sign in with is invalid wherever one is named, and no person is stored for it', async () => {
    for (const email of NOT_ADDRESSES) {
      const replies = [
        await stub().addMember({ actor: OWNER, projectId: NIGHT, email, role: 'read', now: T0 }),
        await stub().assignOwner({ actor: ROOT, projectId: NIGHT, email, now: T0 }),
        await stub().setInstallationOwner({ actor: ROOT, email, value: true, now: T0 }),
        await stub().setInstallationOwner({ actor: ROOT, email, value: false, now: T0 }),
      ];
      expect({ email, replies }).toEqual({ email, replies: replies.map(() => ({ status: 'invalid' })) });
    }
    expect(await count('people')).toBe(5);
    expect(await membersOf(NIGHT)).toEqual({ [OWNER.email]: 'owner', [EDITOR.email]: 'write', [READER.email]: 'read' });

    await sql(`UPDATE people SET installation_owner = 0`);
    for (const email of NOT_ADDRESSES) {
      expect({ email, reply: await stub().bootstrapOwner({ email, now: T0 }) }).toEqual({ email, reply: { status: 'invalid' } });
    }
    expect(await count('people', 'installation_owner = 1')).toBe(0);
  });

  it('a name with a control character is invalid; a name in any script is kept as written', async () => {
    for (const name of ['\u0000Edie', 'Edie\u0000', 'Ed\nie', '\tEdie', 'Edie\u0085', 'Ed\ud800ie']) {
      expect({ name, reply: await stub().setName({ actor: EDITOR, name, now: T0 }) }).toEqual({ name, reply: { status: 'invalid' } });
    }
    const name = 'Zoë O’Néill-निशा 👩‍🔬';
    expect(await stub().setName({ actor: EDITOR, name, now: T0 })).toEqual({ status: 'saved' });
    expect(await sql(`SELECT name FROM people WHERE id = ?`, idOf(EDITOR))).toEqual([{ name }]);
  });
});

describe('members of a project', () => {
  beforeEach(seedInstallation);

  it('the owner invites by email: a new person has no name yet, and inviting them again changes nothing', async () => {
    const reply = await stub().addMember({ actor: OWNER, projectId: NIGHT, email: ' Dana@Uni.Test ', role: 'read', now: T0 });
    expect(reply).toEqual({ status: 'added', person: { id: expect.any(String), email: 'dana@uni.test', name: null, installationOwner: false } });
    expect(await stub().addMember({ actor: OWNER, projectId: NIGHT, email: 'dana@uni.test', role: 'write', now: T0 })).toEqual({ status: 'already-member' });
    const dana = await stub().whoAmI({ actor: person('dana@uni.test') });
    expect(dana.status === 'person' && dana.memberships.map(({ projectId, role }) => ({ projectId, role }))).toEqual([{ projectId: NIGHT, role: 'read' }]);

    expect(await stub().addMember({ actor: OWNER, projectId: NIGHT, email: OUTSIDER.email, role: 'write', now: T0 }))
      .toEqual({ status: 'added', person: asPerson(OUTSIDER) });
    expect(await stub().addMember({ actor: OWNER, projectId: NIGHT, email: 'dana', role: 'read', now: T0 })).toEqual({ status: 'invalid' });
    expect(await stub().addMember({ actor: OWNER, projectId: NIGHT, email: 'eve@uni.test', role: 'owner' as never, now: T0 })).toEqual({ status: 'invalid' });
    expect(await count('people')).toBe(6);
  });

  it('lists the members with their roles to anyone in the project, the owner first', async () => {
    expect(await stub().listMembers({ actor: READER, projectId: NIGHT })).toEqual({
      status: 'members',
      members: [
        { person: asPerson(OWNER), role: 'owner' },
        { person: asPerson(EDITOR), role: 'write' },
        { person: asPerson(READER), role: 'read' },
      ],
    });
  });

  it('a removed member is refused on their next request, and stays a person', async () => {
    expect((await stub().listMembers({ actor: READER, projectId: NIGHT })).status).toBe('members');
    expect(await stub().removeMember({ actor: OWNER, projectId: NIGHT, personId: idOf(READER) })).toEqual({ status: 'removed' });
    expect(await stub().listMembers({ actor: READER, projectId: NIGHT })).toEqual(NOT_FOUND);
    expect(await stub().leaveProject({ actor: READER, projectId: NIGHT })).toEqual(NOT_FOUND);
    expect(await stub().whoAmI({ actor: READER })).toEqual({
      status: 'person', person: asPerson(READER), memberships: [{ projectId: OTHER, personId: idOf(READER), role: 'read' }],
    });
    expect(await stub().removeMember({ actor: OWNER, projectId: NIGHT, personId: idOf(READER) })).toEqual({ status: 'not-member' });
  });

  it('a changed role is in force on the next request of the person it changed', async () => {
    await seedResearch();
    // OWNER edits in OTHER, which is what moving a study there takes.
    expect(await stub().setRole({ actor: OUTSIDER, projectId: OTHER, personId: idOf(OWNER), role: 'read' })).toEqual({ status: 'saved' });
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: OTHER, now: T0 })).toEqual(FORBIDDEN);
    expect(await sql(`SELECT project_id FROM studies WHERE id = ?`, STUDY)).toEqual([{ project_id: NIGHT }]);
    expect(await stub().setRole({ actor: OUTSIDER, projectId: OTHER, personId: idOf(OWNER), role: 'write' })).toEqual({ status: 'saved' });
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: OTHER, now: T0 })).toEqual({ status: 'moved' });

    expect(await stub().setRole({ actor: OWNER, projectId: NIGHT, personId: idOf(OUTSIDER), role: 'write' })).toEqual({ status: 'not-member' });
    expect(await stub().setRole({ actor: OWNER, projectId: NIGHT, personId: idOf(EDITOR), role: 'owner' as never })).toEqual({ status: 'invalid' });
  });

  it('the owner cannot leave, be removed or be given a lesser role; anyone else leaves', async () => {
    expect(await stub().leaveProject({ actor: OWNER, projectId: NIGHT })).toEqual({ status: 'is-owner' });
    expect(await stub().removeMember({ actor: OWNER, projectId: NIGHT, personId: idOf(OWNER) })).toEqual({ status: 'is-owner' });
    expect(await stub().setRole({ actor: OWNER, projectId: NIGHT, personId: idOf(OWNER), role: 'write' })).toEqual({ status: 'is-owner' });
    expect(await stub().leaveProject({ actor: EDITOR, projectId: NIGHT })).toEqual({ status: 'left' });
    expect(await membersOf(NIGHT)).toEqual({ [OWNER.email]: 'owner', [READER.email]: 'read' });
    expect(await stub().listMembers({ actor: EDITOR, projectId: NIGHT })).toEqual(NOT_FOUND);
  });

  it('handing over makes the member the owner and the old owner an editor, or changes nothing at all', async () => {
    expect(await stub().transferOwnership({ actor: OWNER, projectId: NIGHT, personId: idOf(OUTSIDER) })).toEqual({ status: 'not-member' });

    await sql(`CREATE TRIGGER cut_promotion BEFORE UPDATE ON project_members WHEN NEW.role = 'owner'
      BEGIN SELECT RAISE(ABORT, 'synthetic cut'); END`);
    // Through the Worker's client, which sees a step cut short as a lost reply.
    expect(await client.transferOwnership({ actor: OWNER, projectId: NIGHT, personId: idOf(READER) })).toEqual({ status: 'ambiguous' });
    await sql(`DROP TRIGGER cut_promotion`);
    expect(await membersOf(NIGHT)).toEqual({ [OWNER.email]: 'owner', [EDITOR.email]: 'write', [READER.email]: 'read' });

    expect(await client.transferOwnership({ actor: OWNER, projectId: NIGHT, personId: idOf(READER) })).toEqual({ status: 'transferred' });
    expect(await membersOf(NIGHT)).toEqual({ [OWNER.email]: 'write', [EDITOR.email]: 'write', [READER.email]: 'owner' });
    expect(await stub().renameProject({ actor: OWNER, projectId: NIGHT, name: 'Still mine', now: T0 })).toEqual(FORBIDDEN);
    expect((await stub().renameProject({ actor: READER, projectId: NIGHT, name: 'Night shifts, 2031', now: T0 })).status).toBe('renamed');
    expect(await stub().leaveProject({ actor: OWNER, projectId: NIGHT })).toEqual({ status: 'left' });
  });

  it('an installation owner replaces a sole owner who has gone with an email that was never a member, and reads nothing on the way', async () => {
    await seedResearch();
    expect(await stub().listMembers({ actor: ROOT, projectId: NIGHT })).toEqual(NOT_FOUND);
    expect(await stub().assignOwner({ actor: OWNER, projectId: NIGHT, email: 'heir@uni.test', now: T0 })).toEqual(FORBIDDEN);
    expect(await stub().assignOwner({ actor: ROOT, projectId: NOWHERE, email: 'heir@uni.test', now: T0 })).toEqual(NOT_FOUND);

    expect(await stub().assignOwner({ actor: ROOT, projectId: NIGHT, email: 'Heir@Uni.Test', now: T0 })).toEqual({
      status: 'assigned', person: { id: expect.any(String), email: 'heir@uni.test', name: null, installationOwner: false },
    });
    expect(await membersOf(NIGHT)).toEqual({ 'heir@uni.test': 'owner', [OWNER.email]: 'write', [EDITOR.email]: 'write', [READER.email]: 'read' });

    expect(await stub().listMembers({ actor: ROOT, projectId: NIGHT })).toEqual(NOT_FOUND);
    expect(await stub().moveStudy({ actor: ROOT, studyId: STUDY, projectId: OTHER, now: T0 })).toEqual(NOT_FOUND);
    expect(await stub().whoAmI({ actor: ROOT })).toEqual({ status: 'person', person: asPerson(ROOT, true), memberships: [] });
    expect((await stub().listMembers({ actor: person('heir@uni.test'), projectId: NIGHT })).status).toBe('members');
  });

  it('naming a member as the successor keeps one membership for them', async () => {
    expect((await stub().assignOwner({ actor: ROOT, projectId: NIGHT, email: READER.email, now: T0 })).status).toBe('assigned');
    expect(await membersOf(NIGHT)).toEqual({ [OWNER.email]: 'write', [EDITOR.email]: 'write', [READER.email]: 'owner' });
  });
});

describe('installation owners', () => {
  beforeEach(seedInstallation);

  it('are added and removed by one of them or by the operator, and the last one stays', async () => {
    expect(await stub().setInstallationOwner({ actor: EDITOR, email: EDITOR.email, value: true, now: T0 })).toEqual(FORBIDDEN);
    expect(await stub().setInstallationOwner({ actor: ROOT, email: ROOT.email, value: false, now: T0 })).toEqual({ status: 'last-owner' });

    expect(await stub().setInstallationOwner({ actor: ROOT, email: 'Second@Uni.Test', value: true, now: T0 })).toEqual({ status: 'saved' });
    const second = person('second@uni.test');
    expect((await stub().createProject({ actor: second, name: 'Theirs', now: T0 })).status).toBe('created');

    expect(await stub().setInstallationOwner({ actor: second, email: ROOT.email, value: false, now: T0 })).toEqual({ status: 'saved' });
    expect(await stub().createProject({ actor: ROOT, name: 'No longer', now: T0 })).toEqual(FORBIDDEN);
    expect(await stub().setInstallationOwner({ actor: second, email: 'second@uni.test', value: false, now: T0 })).toEqual({ status: 'last-owner' });
    expect(await stub().setInstallationOwner({ actor: second, email: 'never@uni.test', value: false, now: T0 })).toEqual({ status: 'saved' });
    expect(await count('people', `email = 'never@uni.test'`)).toBe(0);

    expect(await stub().setInstallationOwner({ actor: OPERATOR, email: ROOT.email, value: true, now: T0 })).toEqual({ status: 'saved' });
    expect(await count('people', 'installation_owner = 1')).toBe(2);
  });

  it('only true makes one and only false unmakes one: anything else changes nobody', async () => {
    for (const value of ['false', 'true', 1, 0, null, undefined]) {
      expect({ value, reply: await stub().setInstallationOwner({ actor: ROOT, email: EDITOR.email, value: value as never, now: T0 }) })
        .toEqual({ value, reply: { status: 'invalid' } });
    }
    expect(await sql(`SELECT email FROM people WHERE installation_owner = 1`)).toEqual([{ email: ROOT.email }]);
  });
});

describe('projects', () => {
  beforeEach(async () => {
    await seedInstallation();
    await seedResearch();
  });

  const night = (role: string | null) => ({ id: NIGHT, name: 'Night shifts', owner: asPerson(OWNER), role, createdAt: T0, updatedAt: T0 });
  const other = (role: string | null) => ({ id: OTHER, name: 'Other work', owner: asPerson(OUTSIDER), role, createdAt: T0 + 1, updatedAt: T0 + 1 });

  it('a person lists their own projects; an installation owner also sees the name and owner of the rest', async () => {
    expect(await stub().listProjects({ actor: READER })).toEqual({ status: 'projects', projects: [other('read'), night('read')] });
    expect(await stub().listProjects({ actor: OUTSIDER })).toEqual({ status: 'projects', projects: [other('owner')] });
    expect(await stub().listProjects({ actor: ROOT })).toEqual({ status: 'projects', projects: [other(null), night(null)] });
  });

  it('the owner renames the project', async () => {
    expect(await stub().renameProject({ actor: OWNER, projectId: NIGHT, name: ' Night shifts, 2031 ', now: T0 + 9 })).toEqual({
      status: 'renamed', project: { ...night('owner'), name: 'Night shifts, 2031', updatedAt: T0 + 9 },
    });
    expect(await stub().renameProject({ actor: OWNER, projectId: NIGHT, name: '', now: T0 + 9 })).toEqual({ status: 'invalid' });
  });

  it('moving a study takes the owner here and an editor there, and changes nothing else about the study', async () => {
    const before = await sql(`SELECT * FROM studies WHERE id = ?`, STUDY);
    expect(await stub().moveStudy({ actor: EDITOR, studyId: STUDY, projectId: OTHER, now: T0 + 9 })).toEqual(FORBIDDEN);

    // The owner here, who is nobody there, then only a reader there.
    const elsewhere = '33333333-3333-4333-8333-333333333333';
    await sql(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Elsewhere', 1, 1)`, elsewhere);
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: elsewhere, now: T0 + 9 })).toEqual(NOT_FOUND);
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: NOWHERE, now: T0 + 9 })).toEqual(NOT_FOUND);
    await sql(`INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'read')`, elsewhere, idOf(OWNER));
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: elsewhere, now: T0 + 9 })).toEqual(FORBIDDEN);
    expect(await sql(`SELECT * FROM studies WHERE id = ?`, STUDY)).toEqual(before);

    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: OTHER, now: T0 + 9 })).toEqual({ status: 'moved' });
    expect(await sql(`SELECT * FROM studies WHERE id = ?`, STUDY)).toEqual([{ ...before[0], project_id: OTHER }]);
    // An editor in the study's new project is not its owner.
    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: NIGHT, now: T0 + 9 })).toEqual(FORBIDDEN);
  });

  it('a project with studies cannot be deleted; an empty one goes with its memberships, and the people stay', async () => {
    expect(await stub().deleteProject({ actor: EDITOR, projectId: NIGHT, now: T0 })).toEqual(FORBIDDEN);
    expect(await stub().deleteProject({ actor: OWNER, projectId: NIGHT, now: T0 })).toEqual({ status: 'not-empty', studies: 1 });
    expect(await count('projects')).toBe(2);

    expect(await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: OTHER, now: T0 })).toEqual({ status: 'moved' });
    expect(await stub().deleteProject({ actor: OWNER, projectId: NIGHT, now: T0 })).toEqual({ status: 'deleted' });
    expect(await count('projects', 'id = ?', NIGHT)).toBe(0);
    expect(await count('project_members', 'project_id = ?', NIGHT)).toBe(0);
    expect(await count('people')).toBe(5);
    expect(await stub().deleteProject({ actor: OWNER, projectId: NIGHT, now: T0 })).toEqual(NOT_FOUND);
    expect(await membersOf(OTHER)).toEqual({ [OUTSIDER.email]: 'owner', [OWNER.email]: 'write', [EDITOR.email]: 'write', [READER.email]: 'read' });
  });

  it('someone outside a project is told what they would be told of a project that does not exist', async () => {
    for (const projectId of [NIGHT, NOWHERE]) {
      const replies = [
        await stub().listMembers({ actor: OUTSIDER, projectId }),
        await stub().addMember({ actor: OUTSIDER, projectId, email: 'dana@uni.test', role: 'read', now: T0 }),
        await stub().setRole({ actor: OUTSIDER, projectId, personId: idOf(READER), role: 'write' }),
        await stub().removeMember({ actor: OUTSIDER, projectId, personId: idOf(READER) }),
        await stub().transferOwnership({ actor: OUTSIDER, projectId, personId: idOf(OUTSIDER) }),
        await stub().leaveProject({ actor: OUTSIDER, projectId }),
        await stub().renameProject({ actor: OUTSIDER, projectId, name: 'Taken', now: T0 }),
        await stub().deleteProject({ actor: OUTSIDER, projectId, now: T0 }),
        await stub().listStudies({ actor: OUTSIDER, projectId, now: T0 }),
      ];
      expect({ projectId, replies }).toEqual({ projectId, replies: replies.map(() => NOT_FOUND) });
    }
    expect(await stub().moveStudy({ actor: OUTSIDER, studyId: STUDY, projectId: OTHER, now: T0 })).toEqual(NOT_FOUND);
    expect(await stub().moveStudy({ actor: OUTSIDER, studyId: 'no-study', projectId: OTHER, now: T0 })).toEqual(NOT_FOUND);
    expect(await count('people')).toBe(5);
  });

  it('every change moves the backup watermark once, and a read or a refusal does not', async () => {
    let seq = await mutationSeq();
    const moved = async (by: number) => {
      const next = await mutationSeq();
      expect(next - seq).toBe(by);
      seq = next;
    };
    await stub().whoAmI({ actor: OWNER });
    await stub().listMembers({ actor: OWNER, projectId: NIGHT });
    await stub().listProjects({ actor: OWNER });
    await stub().renameProject({ actor: READER, projectId: NIGHT, name: 'Refused', now: T0 });
    await stub().leaveProject({ actor: OWNER, projectId: NIGHT });
    await moved(0);
    await stub().setName({ actor: OWNER, name: 'Olu', now: T0 }); await moved(1);
    await stub().addMember({ actor: OWNER, projectId: NIGHT, email: 'dana@uni.test', role: 'read', now: T0 }); await moved(1);
    await stub().addMember({ actor: OWNER, projectId: NIGHT, email: 'dana@uni.test', role: 'read', now: T0 }); await moved(0);
    await stub().setRole({ actor: OWNER, projectId: NIGHT, personId: idOf(READER), role: 'write' }); await moved(1);
    await stub().removeMember({ actor: OWNER, projectId: NIGHT, personId: idOf(READER) }); await moved(1);
    await stub().transferOwnership({ actor: OWNER, projectId: NIGHT, personId: idOf(EDITOR) }); await moved(1);
    await stub().leaveProject({ actor: OWNER, projectId: NIGHT }); await moved(1);
    await stub().assignOwner({ actor: ROOT, projectId: NIGHT, email: OWNER.email, now: T0 }); await moved(1);
    await stub().setInstallationOwner({ actor: ROOT, email: OWNER.email, value: true, now: T0 }); await moved(1);
    await stub().createProject({ actor: ROOT, name: 'New', now: T0 }); await moved(1);
    await stub().renameProject({ actor: OWNER, projectId: NIGHT, name: 'Renamed', now: T0 }); await moved(1);
    await stub().moveStudy({ actor: OWNER, studyId: STUDY, projectId: OTHER, now: T0 }); await moved(1);
    await stub().deleteProject({ actor: OWNER, projectId: NIGHT, now: T0 }); await moved(1);
  });
});
