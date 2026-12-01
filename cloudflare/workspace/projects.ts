// Projects, by actor. Each step runs inside the transaction that authorized it (access.ts).

import { MAX_PROJECTS } from '../../src/lib/projects/types';
import { normalizeProjectName } from '../../src/lib/projects/validation';
import { bumpMutationSeq } from './context';
import { grantee, type ResearcherStep } from './access';
import { personOf, type PersonRow } from './names';
import type { ProjectRole } from '../../src/lib/people/types';
import type { ProjectView } from '../../src/lib/storage/methods';

type ViewRow = { project_id: string; project_name: string; created_at: number; updated_at: number; role: ProjectRole | null }
  & (PersonRow | { id: null });

/** A project with its owner and one person's role in it; the first binding is that person's id. */
const VIEW = `
  SELECT p.id AS project_id, p.name AS project_name, p.created_at, p.updated_at, mine.role,
         o.id, o.email, o.name, o.installation_owner
    FROM projects p
    LEFT JOIN project_members mine ON mine.project_id = p.id AND mine.person_id = ?
    LEFT JOIN project_members owned ON owned.project_id = p.id AND owned.role = 'owner'
    LEFT JOIN people o ON o.id = owned.person_id`;

function view(row: ViewRow): ProjectView {
  return {
    id: row.project_id,
    name: row.project_name,
    owner: row.id === null ? null : personOf(row),
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** A person's own projects; an installation owner also sees the name and owner of every other one. */
export const listProjects: ResearcherStep<'listProjects'> = (ws, { person }) => ({
  status: 'projects',
  projects: person === null ? [] : ws.sql
    .exec<ViewRow>(`${VIEW} WHERE mine.role IS NOT NULL OR ? ORDER BY p.created_at DESC, p.id`, person.id, person.installationOwner ? 1 : 0)
    .toArray()
    .map(view),
});

export const createProject: ResearcherStep<'createProject'> = (ws, grant, input) => {
  const name = normalizeProjectName(input.name);
  if (name === null) return { status: 'invalid' };
  if (ws.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM projects').one().n >= MAX_PROJECTS) {
    return { status: 'unavailable' };
  }
  const owner = grantee(grant), id = crypto.randomUUID();
  ws.sql.exec('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', id, name, input.now, input.now);
  ws.sql.exec(`INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, 'owner')`, id, owner.id);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'created', project: { id, name, owner, role: 'owner', createdAt: input.now, updatedAt: input.now } };
};

export const renameProject: ResearcherStep<'renameProject'> = (ws, grant, input) => {
  const name = normalizeProjectName(input.name);
  if (name === null) return { status: 'invalid' };
  ws.sql.exec('UPDATE projects SET name = ?, updated_at = MAX(updated_at, ?) WHERE id = ?', name, input.now, input.projectId);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'renamed', project: view(ws.sql.exec<ViewRow>(`${VIEW} WHERE p.id = ?`, grantee(grant).id, input.projectId).one()) };
};

/** Only an empty project: its studies are deleted or moved first. The people stay. */
export const deleteProject: ResearcherStep<'deleteProject'> = (ws, _grant, input) => {
  const studies = ws.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM studies WHERE project_id = ?', input.projectId).one().n;
  if (studies > 0) return { status: 'not-empty', studies };
  ws.sql.exec('DELETE FROM project_members WHERE project_id = ?', input.projectId);
  ws.sql.exec('DELETE FROM projects WHERE id = ?', input.projectId);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'deleted' };
};

/** Which project a study is in is not part of the study: its version and times stay as they were. */
export const moveStudy: ResearcherStep<'moveStudy'> = (ws, _grant, input) => {
  ws.sql.exec('UPDATE studies SET project_id = ? WHERE id = ?', input.projectId, input.studyId);
  bumpMutationSeq(ws.sql, input.now);
  return { status: 'moved' };
};
