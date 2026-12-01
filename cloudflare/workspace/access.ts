// Who may do what: the one authorization table, as data, and the one function
// every researcher method calls first, in the same synchronous step as its own
// reads and writes, so a removal is in force from the next request. The Worker
// never decides access.

import { PROJECT_ROLES, type Actor, type Person, type ProjectRole } from '../../src/lib/people/types';
import type { Ambiguous, MethodName, MethodTypes } from '../../src/lib/storage/methods';
import type { WorkspaceContext } from './context';
import { personOf, type PersonRow } from './names';

/** What a method does, in the terms of the authorization table. */
export const ACTIONS = [
  'see',               // the project, its studies, versions, links, interviews, readings, memos
  'download',          // export
  'collect',           // create a study, save a version, pause or open, end interviews in progress, links
  'delete-interview',
  'analyze',           // paid analysis: a reading, re-analysis, a comparison
  'annotate',          // passages, codes, corrections, memos
  'edit-own-memo',     // write, and only the memo's author: the memo module checks authorship
  'delete-study',
  'move-study',        // owner here, and write in the destination
  'manage-project',    // rename, members, transfer, delete when empty
  'leave',
  'assign-owner',      // installation owner, when a project's owner has gone
  'create-project',    // installation owner
  'installation',      // installation owners, the sample study, the Installation page
  'self',              // any signed-in person, about themselves
] as const;
export type Action = (typeof ACTIONS)[number];

/** The least project role an action needs; the installation-wide actions need an installation owner instead. */
export const REQUIRED_ROLE: { readonly [A in Action]: ProjectRole | 'installation-owner' | 'signed-in' } = {
  see: 'read',
  download: 'read',
  collect: 'write',
  'delete-interview': 'write',
  analyze: 'write',
  annotate: 'write',
  'edit-own-memo': 'write',
  'delete-study': 'owner',
  'move-study': 'owner',
  'manage-project': 'owner',
  leave: 'read',
  'assign-owner': 'installation-owner',
  'create-project': 'installation-owner',
  installation: 'installation-owner',
  self: 'signed-in',
};

/** The researcher methods and the action each one is. */
export const METHOD_ACTIONS = {
  whoAmI: 'self',
  setName: 'self',
  addMember: 'manage-project',
  setRole: 'manage-project',
  removeMember: 'manage-project',
  transferOwnership: 'manage-project',
  leaveProject: 'leave',
  assignOwner: 'assign-owner',
  setInstallationOwner: 'installation',
  listInstallationOwners: 'installation',
  readSampleStatus: 'installation',
  seedSampleStudy: 'installation',
  clearSampleStudy: 'installation',
  listProjects: 'self',
  createProject: 'create-project',
  renameProject: 'manage-project',
  deleteProject: 'manage-project',
  moveStudy: 'move-study',
  listMembers: 'see',
  listStudies: 'see',
  readStudy: 'see',
  readRevision: 'see',
  listRevisions: 'see',
  saveRevision: 'collect',
  deleteStudy: 'delete-study',
  setCollecting: 'collect',
  countInProgress: 'see',
  endInProgress: 'collect',
  createLink: 'collect',
  listLinks: 'see',
  revokeLink: 'collect',
  listInterviews: 'see',
  readInterview: 'see',
  searchInterviews: 'see',
  deleteInterview: 'delete-interview',
  listReadings: 'see',
  listCrossCaseReadings: 'see',
  requestReading: 'analyze',
  requestCrossCase: 'analyze',
  addCode: 'annotate',
  addPassage: 'annotate',
  setDecision: 'annotate',
  listMemos: 'see',
  addMemo: 'annotate',
  editMemo: 'edit-own-memo',
  deleteMemo: 'edit-own-memo',
  readExportStudy: 'download',
  readExportInterviews: 'download',
} as const satisfies { readonly [M in MethodName]?: Action };
export type ResearcherMethod = keyof typeof METHOD_ACTIONS;

/** The operator CLI acts on the installation only, and is nobody in a project. */
const OPERATOR_ACTIONS: readonly Action[] = ['installation'];

/** Moving a study also needs this role in the project it goes to. */
const MOVE_DESTINATION_ROLE: ProjectRole = 'write';

/** What the action is about; authorization finds the project through it. */
export type AccessTarget =
  | { kind: 'installation' }
  | { kind: 'project'; projectId: string }
  | { kind: 'study'; studyId: string }
  | { kind: 'interview'; interviewId: string }
  | { kind: 'link'; linkId: string }
  | { kind: 'memo'; memoId: string }
  | { kind: 'passage'; passageId: string }
  | { kind: 'cross-case'; crossCaseId: string }
  /** Moving a study needs the owner role where it is and write where it goes. */
  | { kind: 'move'; studyId: string; projectId: string };

export type Grant =
  /**
   * `person` is null for the operator, and for a signed-in email the
   * installation does not know asking about itself (the action `self`).
   * `role` is null for an installation-wide action.
   */
  | { status: 'granted'; person: Person | null; role: ProjectRole | null }
  | { status: 'forbidden' }
  /** No membership, or nothing there: the project's existence is not revealed. */
  | { status: 'not-found' };

export function personByEmail(ws: WorkspaceContext, email: string): Person | null {
  const row = ws.sql.exec<PersonRow>(`SELECT id, email, name, installation_owner FROM people WHERE email = ?`, email).toArray()[0];
  return row ? personOf(row) : null;
}

export function roleIn(ws: WorkspaceContext, projectId: string, personId: string): ProjectRole | null {
  return ws.sql
    .exec<{ role: ProjectRole }>(`SELECT role FROM project_members WHERE project_id = ? AND person_id = ?`, projectId, personId)
    .toArray()[0]?.role ?? null;
}

/** The project the target is in, or null when the target is not there or is in none. */
function projectOf(ws: WorkspaceContext, target: AccessTarget): string | null {
  const find = (query: string, id: string): string | null =>
    ws.sql.exec<{ project_id: string | null }>(query, id).toArray()[0]?.project_id ?? null;
  switch (target.kind) {
    case 'installation':
      return null;
    case 'project':
      return find(`SELECT id AS project_id FROM projects WHERE id = ?`, target.projectId);
    case 'study':
    case 'move':
      return find(`SELECT project_id FROM studies WHERE id = ?`, target.studyId);
    case 'interview':
      return find(`SELECT s.project_id FROM interviews i JOIN studies s ON s.id = i.study_id WHERE i.id = ?`, target.interviewId);
    case 'link':
      return find(`SELECT s.project_id FROM participant_links l JOIN studies s ON s.id = l.study_id WHERE l.id = ?`, target.linkId);
    case 'memo':
      return find(`SELECT s.project_id FROM memos m JOIN studies s ON s.id = m.study_id WHERE m.id = ?`, target.memoId);
    case 'passage':
      return find(
        `SELECT s.project_id FROM passages p JOIN interviews i ON i.id = p.interview_id
           JOIN studies s ON s.id = i.study_id WHERE p.id = ?`,
        target.passageId,
      );
    case 'cross-case':
      return find(`SELECT s.project_id FROM cross_case_readings c JOIN studies s ON s.id = c.study_id WHERE c.id = ?`, target.crossCaseId);
  }
}

/** Whether the person's role in the project is at least `required`: forbidden if less, not found if they have none. */
function holds(ws: WorkspaceContext, person: Person, projectId: string | null, required: ProjectRole): Grant {
  const role = projectId === null ? null : roleIn(ws, projectId, person.id);
  if (role === null) return { status: 'not-found' };
  // Each role includes the ones before it.
  if (PROJECT_ROLES.indexOf(role) < PROJECT_ROLES.indexOf(required)) return { status: 'forbidden' };
  return { status: 'granted', person, role };
}

/**
 * Resolves the actor to a person and the target to a project, and grants the
 * action when the person's role there is at least REQUIRED_ROLE[action]. A
 * person outside the project, and anyone asking about something that is not
 * there, gets the same `not-found`. Runs inside the transaction of the method
 * it guards, so a removal is in force from the next request.
 */
export function authorize(ws: WorkspaceContext, actor: Actor, action: Action, target: AccessTarget): Grant {
  if (actor.kind === 'operator') {
    return OPERATOR_ACTIONS.includes(action) ? { status: 'granted', person: null, role: null } : { status: 'forbidden' };
  }
  const required = REQUIRED_ROLE[action];
  const person = personByEmail(ws, actor.email);
  if (required === 'signed-in') return { status: 'granted', person, role: null };
  if (!person) return { status: 'not-found' };
  if (required === 'installation-owner') {
    if (!person.installationOwner) return { status: 'forbidden' };
    if (target.kind !== 'installation' && projectOf(ws, target) === null) return { status: 'not-found' };
    return { status: 'granted', person, role: null };
  }
  const here = holds(ws, person, projectOf(ws, target), required);
  if (here.status !== 'granted' || target.kind !== 'move') return here;
  const there = holds(ws, person, target.projectId, MOVE_DESTINATION_ROLE);
  return there.status === 'granted' ? here : there;
}

export type Granted = Extract<Grant, { status: 'granted' }>;

/** The person a grant in a project, or to an installation owner, was given to. Never the operator, who is nobody. */
export function grantee(grant: Granted): Person {
  if (!grant.person) throw new Error('This grant names no person');
  return grant.person;
}

/** A method's reply as the object gives it: `ambiguous` is the client's word for a lost reply. */
export type ObjectReply<M extends MethodName> = Exclude<MethodTypes[M]['reply'], Ambiguous>;

/** What a researcher method's owning module writes: it runs inside the transaction that granted it. */
export type ResearcherStep<M extends ResearcherMethod, I = MethodTypes[M]['input'], R = ObjectReply<M>> = (
  ws: WorkspaceContext,
  grant: Granted,
  input: I,
) => R | Promise<R>;

/** A participant, consumer or operator method: no actor, so no grant; the module keeps its own transactions. */
export type OpenStep<M extends Exclude<MethodName, ResearcherMethod>, I = MethodTypes[M]['input']> = (
  ws: WorkspaceContext,
  input: I,
) => Promise<ObjectReply<M>>;

/** The body of a method whose owning slice has not landed. */
export const notBuilt = async (): Promise<{ status: 'unavailable' }> => ({ status: 'unavailable' });
