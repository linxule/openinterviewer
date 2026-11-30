// Who may do what: the one authorization table, as data, and the one function
// every researcher method calls first, in the same synchronous step as its own
// reads and writes, so a removal is in force from the next request. The Worker
// never decides access.

import type { Actor, Person, ProjectRole } from '../../src/lib/people/types';
import type { Ambiguous, MethodName, MethodTypes } from '../../src/lib/storage/methods';
import type { WorkspaceContext } from './context';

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
  /** `person` is null only for the operator; `role` is null for an installation-wide action. */
  | { status: 'granted'; person: Person | null; role: ProjectRole | null }
  | { status: 'forbidden' }
  /** No membership, or nothing there: the project's existence is not revealed. */
  | { status: 'not-found' }
  | { status: 'unavailable' };

/**
 * Resolves the actor to a person and the target to a project, and grants the
 * action when the person's role there is at least REQUIRED_ROLE[action].
 * Runs inside the caller's transactionSync. Until people and membership are
 * built, nothing is granted.
 */
export function authorize(_ws: WorkspaceContext, _actor: Actor, _action: Action, _target: AccessTarget): Grant {
  return { status: 'unavailable' };
}

export type Granted = Extract<Grant, { status: 'granted' }>;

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
