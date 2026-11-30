// A synthetic installation for the people and authorization tests: a project
// with an owner, an editor and a reader; a second project whose owner is in
// neither role of the first; an installation owner who is a member of
// nothing; and an email nobody stored. Every name and address is invented.
import type { Actor } from '../../src/lib/people/types';
import { sql, T0 } from './fixtures';

type PersonActor = Extract<Actor, { kind: 'person' }>;
const someone = (local: string): PersonActor => ({ kind: 'person', email: `${local}@example.test` });

export const ROOT = someone('root');
export const OWNER = someone('owner');
export const EDITOR = someone('editor');
export const READER = someone('reader');
export const OUTSIDER = someone('outsider');
export const NOBODY = someone('nobody');
export const OPERATOR: Actor = { kind: 'operator' };

export const NIGHT = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const NOWHERE = '99999999-9999-4999-8999-999999999999';
export const STUDY = 'study-night';

export const idOf = (who: PersonActor): string => `person-${who.email.split('@')[0]}`;
export const asPerson = (who: PersonActor, installationOwner = false) => ({
  id: idOf(who), email: who.email, name: who.email.split('@')[0], installationOwner,
});

/** In NIGHT: OWNER owns, EDITOR edits, READER reads. In OTHER: OUTSIDER owns, OWNER and EDITOR edit, READER reads. */
export async function seedInstallation(): Promise<void> {
  for (const who of [ROOT, OWNER, EDITOR, READER, OUTSIDER]) {
    await sql(
      `INSERT INTO people (id, email, name, installation_owner, created_at) VALUES (?, ?, ?, ?, ?)`,
      idOf(who), who.email, who.email.split('@')[0], who === ROOT ? 1 : 0, T0,
    );
  }
  await sql(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, 'Night shifts', ?, ?), (?, 'Other work', ?, ?)`, NIGHT, T0, T0, OTHER, T0 + 1, T0 + 1);
  const members: Array<[string, PersonActor, string]> = [
    [NIGHT, OWNER, 'owner'], [NIGHT, EDITOR, 'write'], [NIGHT, READER, 'read'],
    [OTHER, OUTSIDER, 'owner'], [OTHER, OWNER, 'write'], [OTHER, EDITOR, 'write'], [OTHER, READER, 'read'],
  ];
  for (const [projectId, who, role] of members) {
    await sql(`INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, ?)`, projectId, idOf(who), role);
  }
}

/** One of everything a researcher method can name, all in NIGHT's one study. */
export async function seedResearch(): Promise<void> {
  await sql(`INSERT INTO studies (id, revision, created_at, updated_at, project_id) VALUES (?, 1, ?, ?, ?)`, STUDY, T0, T0, NIGHT);
  await sql(
    `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number) VALUES ('interview-1', ?, '{}', 'f', ?, ?, 1)`,
    STUDY, T0, T0,
  );
  await sql(`INSERT INTO participant_links (id, study_id, study_revision, created_at, label) VALUES ('link-1', ?, 1, ?, 'Spring')`, STUDY, T0);
  await sql(
    `INSERT INTO memos (id, study_id, target_key, target_json, author_id, at, text) VALUES ('memo-1', ?, 'study', '{"kind":"study"}', ?, ?, 'A synthetic memo.')`,
    STUDY, idOf(EDITOR), T0,
  );
  await sql(
    `INSERT INTO passages (id, interview_id, added_by, span_turn, span_start, span_end, text) VALUES ('passage-1', 'interview-1', ?, 1, 0, 5, 'words')`,
    idOf(EDITOR),
  );
  await sql(`INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES ('cross-1', ?, 'run-1', '{}')`, STUDY);
}

export async function membersOf(projectId: string): Promise<Record<string, string>> {
  const rows = await sql<{ email: string; role: string }>(
    `SELECT p.email, m.role FROM project_members m JOIN people p ON p.id = m.person_id WHERE m.project_id = ?`, projectId,
  );
  return Object.fromEntries(rows.map(row => [row.email, row.role]));
}
