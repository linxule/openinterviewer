// Synthetic rows for the passage, decision, memo and transcript tests: two
// people, a study with a codebook, and kept interviews of both releases.
// Authorization is not exercised here: each step receives the grant
// `authorize` gives a person who can edit.
import { reset, runInDurableObject } from 'cloudflare:test';
import type { Granted } from '../../cloudflare/workspace/access';
import type { WorkspaceContext } from '../../cloudflare/workspace/context';
import type { Turn } from '../../src/lib/conversation/types';
import type { Actor, Person } from '../../src/lib/people/types';
import type { Code } from '../../src/lib/protocol/types';
import type { InterviewMessage, StoredInterview } from '../../src/types';
import { makeProtocol } from '../fixtures/protocol';
import { T0, sql } from './fixtures';
import { testEnv, workspaceStub } from './helpers';

type PersonActor = Extract<Actor, { kind: 'person' }>;

export const ADA: PersonActor = { kind: 'person', email: 'ada@example.test' };
export const BEN: PersonActor = { kind: 'person', email: 'ben@example.test' };

export function personFor(actor: PersonActor): Person {
  const local = actor.email.split('@')[0];
  return { id: `person-${local}`, email: actor.email, name: local[0].toUpperCase() + local.slice(1), installationOwner: false };
}

export const STUDY = 'study-1';
export const CODE: Code = { id: 'code-letting-go', label: 'Letting go', addedBy: personFor(ADA).id };
export const EXECUTION = { release: '6.0.0+synthetic', model: 'synthetic-model', routedProvider: null };

/** An empty workspace with Ada and Ben as people and one study whose codebook holds `CODE`. */
export async function seedWorkspace(): Promise<void> {
  await reset();
  await workspaceStub().readiness();
  for (const actor of [ADA, BEN]) {
    const person = personFor(actor);
    await sql('INSERT INTO people (id, email, name, installation_owner, created_at) VALUES (?, ?, ?, 0, ?)', person.id, person.email, person.name, T0);
  }
  await seedStudy(STUDY, [CODE]);
}

export async function seedStudy(studyId: string, codebook: Code[]): Promise<void> {
  await sql('INSERT INTO studies (id, revision, created_at, updated_at) VALUES (?, 1, ?, ?)', studyId, T0, T0);
  await sql(
    'INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, 1, ?, ?, ?)',
    studyId, T0, personFor(ADA).id,
    JSON.stringify(makeProtocol({ reading: { focus: 'Read for how they decide.', codebook, language: 'en' } })),
  );
}

/** One line of a synthetic 6.0 conversation: `i` is the interviewer, `p` the participant. */
export type Said = { i: string } | { p: string };

/** A kept 6.0 interview: its row, its ended session and its turns, numbered from 1 in the order given. */
export async function seedInterview(id: string, said: Said[], options: { studyId?: string; number?: number } = {}): Promise<Turn[]> {
  const digest = `digest-of-${id}`;
  const studyId = options.studyId ?? STUDY;
  await sql(
    `INSERT INTO sessions (id_digest, study_id, link_id, revision, language, accepted_at, last_turn_at, ends_by, ended_at, ended_how)
     VALUES (?, ?, 'link-1', 1, 'en', ?, ?, ?, ?, 'finished')`,
    digest, studyId, T0, T0, T0, T0,
  );
  await sql(
    `INSERT INTO interviews (id, study_id, created_at, completed_at, number, session_digest, ending) VALUES (?, ?, ?, ?, ?, ?, 'finished')`,
    id, studyId, T0, T0, options.number ?? 1, digest,
  );
  const turns = said.map((line, index): Turn => 'p' in line
    ? { seq: index + 1, at: T0 + index, role: 'participant', text: line.p, messageId: `message-${index + 1}` }
    : { seq: index + 1, at: T0 + index, role: 'interviewer', text: line.i, covered: ['opening'], revisit: [], profile: [], concludes: false, execution: EXECUTION });
  for (const turn of turns) {
    const { seq, at, role, text, ...rest } = turn;
    await sql(
      'INSERT INTO turns (session_digest, seq, at, role, text, message_id, reply_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      digest, seq, at, role, text, 'messageId' in rest ? rest.messageId : null, 'messageId' in rest ? null : JSON.stringify(rest),
    );
  }
  return turns;
}

/** A kept 5.x interview: the record it was saved with, and no analysis row. */
export async function seedV5Interview(id: string, transcript: Array<Pick<InterviewMessage, 'role' | 'content'>>, number = 1): Promise<StoredInterview> {
  const record: StoredInterview = {
    id,
    studyId: STUDY,
    studyName: 'Keeping up with work',
    participantProfile: { id, fields: [], rawContext: '', timestamp: T0 },
    transcript: transcript.map((message, index) => ({ id: `m${index + 1}`, timestamp: T0 + index, ...message })),
    synthesis: null,
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    createdAt: T0,
    completedAt: T0,
    status: 'completed',
  };
  await sql(
    `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number) VALUES (?, ?, ?, 'f', ?, ?, ?)`,
    id, STUDY, JSON.stringify(record), T0, T0, number,
  );
  return record;
}

/** Something inside the object, with the context every domain function receives. */
export function inObject<R>(read: (ws: WorkspaceContext) => R | Promise<R>): Promise<R> {
  return runInDurableObject(workspaceStub(), (_instance, state) => read({
    sql: state.storage.sql,
    storage: state.storage,
    env: testEnv,
    objectName: testEnv.WORKSPACE_ID,
  }));
}

/** One researcher step as the object runs it: in one transaction, for the person its actor is, who can edit. */
export function act<I extends { actor: Actor }, R>(
  step: (ws: WorkspaceContext, grant: Granted, input: I) => R | Promise<R>,
  input: I & { actor: PersonActor },
): Promise<R> {
  return inObject((ws) => ws.storage.transaction(async () => step(ws, { status: 'granted', person: personFor(input.actor), role: 'write' }, input)));
}
