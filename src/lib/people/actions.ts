import { PROJECT_ROLES, type ProjectRole } from './types';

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

export function hasProjectRole(role: ProjectRole | null | undefined, required: ProjectRole): boolean {
  return role != null && PROJECT_ROLES.indexOf(role) >= PROJECT_ROLES.indexOf(required);
}
