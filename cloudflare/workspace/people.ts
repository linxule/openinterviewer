// People, membership and installation owners. A person is the email address
// the sign-in layer vouches for. A row is made when someone is first named
// (invited, named as a successor or as an installation owner) and is never
// deleted, so what they wrote keeps their name. Every researcher step runs
// inside the transaction that authorized it (access.ts); a throw rolls the
// whole step back.

import { MAX_PERSON_NAME_CHARS, type Person, type ProjectRole } from '../../src/lib/people/types';
import { bumpMutationSeq, gate, type WorkspaceContext } from './context';
import { grantee, personByEmail, roleIn, type ObjectReply, type OpenStep, type ResearcherStep } from './access';
import { personOf, type PersonRow } from './names';

/** The `people` table's bound on an address. */
const MAX_EMAIL_CHARS = 320;

/** One `@` with something before it and a dotted domain after it; no space, control or invisible character anywhere. */
const ADDRESS = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

/**
 * An address as it is stored and compared: trimmed and lowercased. Null when
 * it is not one, so nobody is ever stored under an address no sign-in can
 * assert.
 */
function emailOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL_CHARS && ADDRESS.test(email) ? email : null;
}

/** A name as it is stored: trimmed, 1 to MAX_PERSON_NAME_CHARS, with no control character or unpaired surrogate. */
function nameOf(value: unknown): string | null {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cs}]/u.test(value)) return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= MAX_PERSON_NAME_CHARS ? name : null;
}

/** The role an invitation or a role change may give: any but the owner's, which only a hand-over gives. */
function isMemberRole(role: unknown): role is Exclude<ProjectRole, 'owner'> {
  return role === 'read' || role === 'write';
}

/** The person at this address, stored now if nobody was. */
function personAt(ws: WorkspaceContext, email: string, now: number): Person {
  ws.sql.exec(`INSERT INTO people (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING`, crypto.randomUUID(), email, now);
  return personOf(ws.sql.exec<PersonRow>(`SELECT id, email, name, installation_owner FROM people WHERE email = ?`, email).one());
}

function installationOwnerAt(ws: WorkspaceContext, email: string, now: number): Person {
  const person = personAt(ws, email, now);
  ws.sql.exec(`UPDATE people SET installation_owner = 1 WHERE id = ?`, person.id);
  return { ...person, installationOwner: true };
}

function installationOwners(ws: WorkspaceContext): number {
  return ws.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM people WHERE installation_owner = 1`).one().n;
}

/** This person becomes the project's one owner, and whoever owned it can edit. The owner index allows no other order. */
function setOwner(ws: WorkspaceContext, projectId: string, personId: string): void {
  ws.sql.exec(`UPDATE project_members SET role = 'write' WHERE project_id = ? AND role = 'owner' AND person_id <> ?`, projectId, personId);
  ws.sql.exec(
    `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')
       ON CONFLICT (project_id, person_id) DO UPDATE SET role = 'owner'`,
    projectId, personId,
  );
}

/** Why a member's row cannot be changed or removed by the owner: there is none, or it is the owner's own. */
function unchangeable(ws: WorkspaceContext, projectId: string, personId: string): { status: 'not-member' | 'is-owner' } | null {
  const role = roleIn(ws, projectId, personId);
  if (role === null) return { status: 'not-member' };
  return role === 'owner' ? { status: 'is-owner' } : null;
}

export const whoAmI: ResearcherStep<'whoAmI'> = (ws, { person }) => {
  if (!person) return { status: 'unknown' };
  const memberships = ws.sql
    .exec<{ project_id: string; role: ProjectRole }>(`SELECT project_id, role FROM project_members WHERE person_id = ? ORDER BY project_id`, person.id)
    .toArray()
    .map(row => ({ projectId: row.project_id, personId: person.id, role: row.role }));
  return { status: 'person', person, memberships };
};

export const setName: ResearcherStep<'setName'> = (ws, { person }, input) => {
  if (!person) return { status: 'not-found' };
  const name = nameOf(input.name);
  if (name === null) return { status: 'invalid' };
  ws.sql.exec(`UPDATE people SET name = ? WHERE id = ?`, name, person.id);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'saved' };
};

export const addMember: ResearcherStep<'addMember'> = (ws, _grant, input) => {
  const email = emailOf(input.email);
  if (email === null || !isMemberRole(input.role)) return { status: 'invalid' };
  const person = personAt(ws, email, input.now);
  const added = ws.sql.exec(
    `INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, ?) ON CONFLICT (project_id, person_id) DO NOTHING`,
    input.projectId, person.id, input.role,
  ).rowsWritten;
  if (added === 0) return { status: 'already-member' };
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'added', person };
};

export const setRole: ResearcherStep<'setRole'> = (ws, _grant, { projectId, personId, role }) => {
  if (!isMemberRole(role)) return { status: 'invalid' };
  const refused = unchangeable(ws, projectId, personId);
  if (refused) return refused;
  ws.sql.exec(`UPDATE project_members SET role = ? WHERE project_id = ? AND person_id = ?`, role, projectId, personId);
  bumpMutationSeq(ws.sql, Date.now());
  return { status: 'saved' };
};

export const removeMember: ResearcherStep<'removeMember'> = (ws, _grant, { projectId, personId }) => {
  const refused = unchangeable(ws, projectId, personId);
  if (refused) return refused;
  ws.sql.exec(`DELETE FROM project_members WHERE project_id = ? AND person_id = ?`, projectId, personId);
  bumpMutationSeq(ws.sql, Date.now());
  return { status: 'removed' };
};

export const transferOwnership: ResearcherStep<'transferOwnership'> = (ws, _grant, { projectId, personId }) => {
  if (roleIn(ws, projectId, personId) === null) return { status: 'not-member' };
  setOwner(ws, projectId, personId);
  bumpMutationSeq(ws.sql, Date.now());
  return { status: 'transferred' };
};

export const leaveProject: ResearcherStep<'leaveProject'> = (ws, grant, { projectId }) => {
  if (grant.role === 'owner') return { status: 'is-owner' };
  ws.sql.exec(`DELETE FROM project_members WHERE project_id = ? AND person_id = ?`, projectId, grantee(grant).id);
  bumpMutationSeq(ws.sql, Date.now());
  return { status: 'left' };
};

/** The successor need not be a member, and the installation owner who names them does not become one. */
export const assignOwner: ResearcherStep<'assignOwner'> = (ws, _grant, input) => {
  const email = emailOf(input.email);
  if (email === null) return { status: 'invalid' };
  const person = personAt(ws, email, input.now);
  setOwner(ws, input.projectId, person.id);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'assigned', person };
};

export const setInstallationOwner: ResearcherStep<'setInstallationOwner'> = (ws, _grant, input) => {
  const email = emailOf(input.email);
  if (email === null || typeof input.value !== 'boolean') return { status: 'invalid' };
  if (input.value) {
    installationOwnerAt(ws, email, input.now);
  } else {
    if (!personByEmail(ws, email)?.installationOwner) return { status: 'saved' };
    if (installationOwners(ws) === 1) return { status: 'last-owner' };
    ws.sql.exec(`UPDATE people SET installation_owner = 0 WHERE email = ?`, email);
  }
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'saved' };
};

export const listInstallationOwners: ResearcherStep<'listInstallationOwners'> = (ws) => ({
  status: 'owners',
  owners: ws.sql
    .exec<PersonRow>(`SELECT id, email, name, installation_owner FROM people WHERE installation_owner = 1 ORDER BY email`)
    .toArray()
    .map(personOf),
});

export const listMembers: ResearcherStep<'listMembers'> = (ws, _grant, { projectId }) => ({
  status: 'members',
  members: ws.sql
    .exec<PersonRow & { role: ProjectRole }>(
      `SELECT p.id, p.email, p.name, p.installation_owner, m.role
         FROM project_members m JOIN people p ON p.id = m.person_id
        WHERE m.project_id = ? ORDER BY m.role = 'owner' DESC, p.email`,
      projectId,
    )
    .toArray()
    .map(row => ({ person: personOf(row), role: row.role })),
});

/**
 * Operator only, and only while no installation owner exists. The person also
 * becomes the owner of every project that has none, which is every project of
 * an installation upgraded from 5.x. It runs in any maintenance state, because
 * the upgrade names its first owner while the workspace is frozen; like every
 * other write, it never runs under another workspace or another recovery epoch.
 */
export const bootstrapOwner: OpenStep<'bootstrapOwner'> = async (ws, input) => {
  const email = emailOf(input.email);
  if (email === null) return { status: 'invalid' };
  return ws.storage.transactionSync((): ObjectReply<'bootstrapOwner'> => {
    const checked = gate(ws, 'first-owner');
    if (!checked.ok) return { status: 'held', reason: checked.reason };
    if (installationOwners(ws) > 0) return { status: 'already-bootstrapped' };
    const person = installationOwnerAt(ws, email, input.now);
    ws.sql.exec(
      `INSERT INTO project_members (project_id, person_id, role)
       SELECT p.id, ?, 'owner' FROM projects p
        WHERE NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.role = 'owner')
           ON CONFLICT (project_id, person_id) DO UPDATE SET role = 'owner'`,
      person.id,
    );
    bumpMutationSeq(ws.sql, input.now);
    return { status: 'created', person };
  });
};
