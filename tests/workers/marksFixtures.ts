// Synthetic rows for the passage, decision, memo and transcript tests, on the
// people fixtures' installation: a study with a codebook in the project where
// EDITOR edits, OWNER owns and READER reads, a second study in the project
// only OUTSIDER of them is not shut out of, and kept interviews of both releases.
import { reset, runInDurableObject } from 'cloudflare:test';
import { METHOD_ACTIONS, authorize, type AccessTarget, type Action, type Grant, type Granted } from '../../cloudflare/workspace/access';
import type { WorkspaceContext } from '../../cloudflare/workspace/context';
import { setDecision } from '../../cloudflare/workspace/passages';
import type { Turn } from '../../src/lib/conversation/types';
import type { Actor } from '../../src/lib/people/types';
import type { Code } from '../../src/lib/protocol/types';
import type { CrossCaseReading } from '../../src/lib/reading/types';
import type { SetDecisionInput } from '../../src/lib/storage/methods';
import type { InterviewMessage, StoredInterview } from '../../src/types';
import { makeProtocol } from '../fixtures/protocol';
import { T0, sql } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { EDITOR, NIGHT, OTHER, OUTSIDER, idOf, seedInstallation } from './peopleFixtures';

export const STUDY = 'study-1';
export const CODE: Code = { id: 'code-letting-go', label: 'Letting go', addedBy: idOf(EDITOR) };
/** In the other project, which OUTSIDER owns. */
export const OTHER_STUDY = 'study-other';
export const OTHER_CODE: Code = { id: 'code-staying-late', label: 'Staying late', addedBy: idOf(OUTSIDER) };
const EXECUTION = { release: '6.0.0+synthetic', model: 'synthetic-model', routedProvider: null };

/** The people fixtures' installation, with one study and its codebook in each of its two projects. */
export async function seedWorkspace(): Promise<void> {
  await reset();
  await workspaceStub().readiness();
  await seedInstallation();
  await seedStudy(STUDY, NIGHT, [CODE]);
  await seedStudy(OTHER_STUDY, OTHER, [OTHER_CODE]);
}

async function seedStudy(studyId: string, projectId: string, codebook: Code[]): Promise<void> {
  await sql('INSERT INTO studies (id, revision, created_at, updated_at, project_id) VALUES (?, 1, ?, ?, ?)', studyId, T0, T0, projectId);
  await sql(
    'INSERT INTO study_revisions (study_id, revision, created_at, created_by, protocol_json) VALUES (?, 1, ?, ?, ?)',
    studyId, T0, codebook[0].addedBy,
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
  await seedRecord(id, JSON.stringify(record), number);
  return record;
}

/** A kept 5.x interview's row holding exactly this text as its record. */
export async function seedRecord(id: string, recordJson: string, number: number): Promise<void> {
  await sql(
    `INSERT INTO interviews (id, study_id, record_json, fingerprint, created_at, completed_at, number) VALUES (?, ?, ?, 'f', ?, ?, ?)`,
    id, STUDY, recordJson, T0, T0, number,
  );
}

/** A stored comparison with one pattern. */
export async function seedComparison(id: string, studyId: string, patternId: string): Promise<CrossCaseReading> {
  const reading: CrossCaseReading = {
    id, studyId, runId: `run-of-${id}`,
    patterns: [{ id: patternId, heading: 'Quiet dropping', centralIdea: 'Work is set aside without telling anyone.', supporting: [], challenging: [] }],
    divergences: [], limitations: [],
  };
  await sql('INSERT INTO cross_case_readings (id, study_id, run_id, reading_json) VALUES (?, ?, ?, ?)', id, studyId, reading.runId, JSON.stringify(reading));
  return reading;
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

/**
 * A step the object does not call yet, run as it will be: in one transaction,
 * after the real `authorize` for its action on the target the input names.
 */
export function afterAuthorize<I extends { actor: Actor }, R>(
  action: Action,
  target: AccessTarget,
  step: (ws: WorkspaceContext, grant: Granted, input: I) => R,
  input: I,
): Promise<R | Exclude<Grant, Granted>> {
  return inObject((ws) => ws.storage.transaction(async () => {
    const grant = authorize(ws, input.actor, action, target);
    return grant.status === 'granted' ? step(ws, grant, input) : grant;
  }));
}

export function decide(input: SetDecisionInput) {
  const target: AccessTarget = input.target.kind === 'passage'
    ? { kind: 'passage', passageId: input.target.passageId }
    : { kind: 'cross-case', crossCaseId: input.target.crossCaseId };
  return afterAuthorize(METHOD_ACTIONS.setDecision, target, setDecision, input);
}
