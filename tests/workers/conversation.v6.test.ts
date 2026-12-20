// The participant's conversation in the object: an answer is stored before the
// one interviewer call, the call is made and recorded by the object, and every
// way a call can go wrong leaves the answer kept and nobody paying twice.
import { studyGround } from '../../src/lib/protocol/ground';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { MAX_ANSWER_CHARS, type Turn } from '../../src/lib/conversation/types';
import { RELEASE } from '../../src/lib/release';
import { MODEL_INPUT_CHARS } from '../../src/lib/prompts/interview';
import { count, randomHex64, sql, T0 } from './fixtures';
import { beginTurn, CLAIM_STALE_MS, SESSION_IDLE_MS } from '../../cloudflare/workspace/conversation';
import { workspaceStub } from './helpers';
import {
  answer,
  answered,
  budget,
  contextOf,
  finished,
  installProvider,
  MINUTE,
  opened,
  protocol,
  saveNext,
  saveStudy,
  sit,
  state,
  turn,
  type Provider,
} from './conversationFixtures';
import { EDITOR, seedInstallation } from './peopleFixtures';

let provider: Provider;

beforeEach(async () => {
  await reset();
  await seedInstallation();
  provider = installProvider();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const texts = (turns: Turn[]) => turns.map((entry) => `${entry.seq} ${entry.role}: ${entry.text}`);

describe('a turn', () => {
  it('records the opening and each answer with the reply the object asked for, one request each', async () => {
    const sitting = await sit(await saveStudy());
    provider.say('To begin, tell me about your work.', { asks: 'opening' });
    provider.say('What did you set aside first?', { asks: 'set-aside', covered: ['opening'] });

    const opening = await turn(sitting, { kind: 'opening' });
    expect(opening).toMatchObject({
      status: 'recorded',
      turns: [{
        seq: 1, role: 'interviewer', text: 'To begin, tell me about your work.', covered: ['opening'], concludes: false,
        execution: { release: RELEASE, model: 'gpt-6.1-sol-2031-01-01', routedProvider: null },
      }],
    });

    const replied = await answer(sitting, 'We are four people doing the work of nine.', 'message-1');
    if (replied.status !== 'recorded') throw new Error(replied.status);
    expect(texts(replied.turns)).toEqual([
      '2 participant: We are four people doing the work of nine.',
      '3 interviewer: What did you set aside first?',
    ]);

    // The second request was built from what the object had stored, the answer included.
    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[1].body.input).toContain('[2] PARTICIPANT: We are four people doing the work of nine.');
    expect(await state(sitting)).toMatchObject({ status: 'open', turns: [{ seq: 1 }, { seq: 2, messageId: 'message-1' }, { seq: 3 }] });
  });

  it('replays a delivered answer and the opening from the record, with no second request', async () => {
    const sitting = await opened(provider, await saveStudy());
    provider.say('What did you set aside first?');
    const first = await answer(sitting, 'The reporting.', 'message-1');
    if (first.status !== 'recorded') throw new Error(first.status);

    expect(await answer(sitting, 'The reporting.', 'message-1')).toEqual({ status: 'replay', turns: first.turns });
    expect(await answer(sitting, 'The reporting, mostly.', 'message-1')).toEqual({ status: 'conflict' });
    expect(await turn(sitting, { kind: 'opening' })).toMatchObject({ status: 'replay', turns: [{ seq: 1, role: 'interviewer' }] });
    expect(provider.requests).toHaveLength(2);
  });

  it('answers pending to anything sent while its call runs, and shows the answer as stored', async () => {
    const sitting = await opened(provider, await saveStudy());
    const held = provider.hold();
    const running = answer(sitting, 'The reporting.', 'message-1', T0 + MINUTE);
    await held.reached;

    expect(await answer(sitting, 'The reporting.', 'message-1', T0 + MINUTE + 5_000)).toEqual({ status: 'pending', since: T0 + MINUTE });
    expect(await answer(sitting, 'And the hiring.', 'message-2', T0 + MINUTE + 5_000)).toEqual({ status: 'pending', since: T0 + MINUTE });
    expect(await state(sitting, T0 + MINUTE + 5_000)).toMatchObject({
      status: 'open', pending: { since: T0 + MINUTE }, turns: [{ seq: 1 }, { seq: 2, text: 'The reporting.' }],
    });

    held.release();
    expect((await running).status).toBe('recorded');
    expect(provider.requests).toHaveLength(2);
    expect(await count('turns', 'message_id = ?', 'message-2')).toBe(0);
  });

  it('reads a claim past the deadline as uncertain, drops its late reply, and asks again only when asked', async () => {
    const sitting = await opened(provider, await saveStudy());
    const held = provider.hold();
    const running = answer(sitting, 'The reporting.', 'message-1', T0 + MINUTE);
    await held.reached;

    // Until the deadline and half a minute more, the call is waited for. An
    // object restarted mid-call leaves the same record: the answer and its claim.
    expect(await state(sitting, T0 + MINUTE + 90_000)).toMatchObject({ status: 'open', pending: { since: T0 + MINUTE } });
    const later = T0 + MINUTE + 91_000;
    const read = await state(sitting, later);
    expect(read).toMatchObject({ status: 'open', uncertain: { forSeq: 2 }, turns: [{ seq: 1 }, { seq: 2, text: 'The reporting.' }] });
    expect(read).not.toHaveProperty('pending');
    expect(await answer(sitting, 'The reporting.', 'message-1', later)).toEqual({ status: 'uncertain', forSeq: 2 });
    expect(provider.requests).toHaveLength(2);

    provider.say('What did you set aside first?');
    const again = await turn(sitting, { kind: 'ask-again', forSeq: 2, requestId: 'request-1' }, later);
    expect(again).toMatchObject({ status: 'recorded', turns: [{ seq: 3, role: 'interviewer', text: 'What did you set aside first?' }] });

    // The first call's reply arrives after its claim was settled: it is not recorded.
    held.release(provider.says('A reply nobody is waiting for.'));
    expect(await running).toMatchObject({ status: 'replay', turns: [{ seq: 2 }, { seq: 3, text: 'What did you set aside first?' }] });
    expect(await sql('SELECT attempt, outcome, request_id FROM turn_attempts WHERE for_seq = 2 ORDER BY attempt')).toEqual([
      { attempt: 1, outcome: 'uncertain', request_id: null },
      { attempt: 2, outcome: 'replied', request_id: 'request-1' },
    ]);

    expect(await turn(sitting, { kind: 'ask-again', forSeq: 2, requestId: 'request-1' }, later)).toEqual({ status: 'replay', turns: (again as { turns: Turn[] }).turns });
    expect(provider.requests).toHaveLength(3);
    expect(await count('turns')).toBe(3);
  });

  it('records nothing of a reply that comes after its claim went stale, though nobody read it as uncertain', async () => {
    const sitting = await opened(provider, await saveStudy());
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const held = provider.hold();
    const running = answer(sitting, 'The reporting.', 'message-1', T0 + MINUTE);
    await held.reached;
    // The object's own clock passes the deadline and half a minute more while the call runs.
    vi.setSystemTime(Date.now() + CLAIM_STALE_MS + 1);
    held.release();

    expect(await running).toEqual({ status: 'uncertain', forSeq: 2 });
    expect(await sql('SELECT seq, role FROM turns ORDER BY seq')).toEqual([{ seq: 1, role: 'interviewer' }, { seq: 2, role: 'participant' }]);
    expect(await sql('SELECT outcome FROM turn_attempts WHERE for_seq = 2')).toEqual([{ outcome: 'uncertain' }]);
  });

  it('keeps the answer when the provider refuses, cannot be read, or may have run', async () => {
    const sitting = await opened(provider, await saveStudy());

    provider.status(400);
    expect(await answer(sitting, 'The reporting.', 'message-1')).toEqual({ status: 'failed', forSeq: 2 });
    expect(await answer(sitting, 'The reporting.', 'message-1')).toEqual({ status: 'failed', forSeq: 2 });

    provider.garbled();
    expect(await turn(sitting, { kind: 'ask-again', forSeq: 2, requestId: 'request-1' })).toEqual({ status: 'failed', forSeq: 2 });

    provider.status(503);
    expect(await turn(sitting, { kind: 'ask-again', forSeq: 2, requestId: 'request-2' })).toEqual({ status: 'uncertain', forSeq: 2 });
    expect(await state(sitting)).toMatchObject({ status: 'open', uncertain: { forSeq: 2 }, turns: [{ seq: 1 }, { seq: 2, text: 'The reporting.' }] });

    // One request per attempt: the opening and three attempts at the answer.
    expect(provider.requests).toHaveLength(4);
    expect(await sql('SELECT outcome FROM turn_attempts WHERE for_seq = 2 ORDER BY attempt')).toEqual([
      { outcome: 'failed' }, { outcome: 'failed' }, { outcome: 'uncertain' },
    ]);

    // The kept answer is not lost to the conversation: the next call sends it with whatever is said next.
    provider.say('Thank you. What about the hiring?');
    expect(await answer(sitting, 'The hiring too.', 'message-2')).toMatchObject({ status: 'recorded', turns: [{ seq: 3 }, { seq: 4 }] });
    expect(provider.requests[4].body.input).toContain('[2] PARTICIPANT: The reporting.');
    expect(await answer(sitting, 'The reporting.', 'message-1')).toMatchObject({ status: 'replay', turns: [{ seq: 2 }, { seq: 4 }] });
  });

  it('refuses an answer past the length bound or the budget before storing anything', async () => {
    const sitting = await sit(await saveStudy());
    // One call's room: the opening takes it.
    const room = budget(1);
    const ask = (request: Parameters<typeof turn>[1]) =>
      workspaceStub().beginTurn({ sessionDigest: sitting.sessionDigest, request, budget: room, now: T0 + MINUTE });
    provider.say('To begin, tell me about your work.');
    expect((await ask({ kind: 'opening' })).status).toBe('recorded');

    expect(await answer(sitting, 'x'.repeat(MAX_ANSWER_CHARS + 1))).toEqual({ status: 'too-long' });
    expect(await ask({ kind: 'answer', messageId: 'message-1', text: 'The reporting.' })).toMatchObject({ status: 'limited' });

    expect(await count('turns')).toBe(1);
    expect(provider.requests).toHaveLength(1);
  });

  it('stores the answer to the last question once the model input is full, and asks nothing more', async () => {
    const sitting = await opened(provider, await saveStudy());
    // A long conversation, written directly: six exchanges of the longest answer.
    for (let seq = 2; seq <= 13; seq += 2) {
      await sql(`INSERT INTO turns (session_digest, seq, at, role, text, message_id) VALUES (?, ?, ?, 'participant', ?, ?)`,
        sitting.sessionDigest, seq, T0, 'y'.repeat(MAX_ANSWER_CHARS), `filler-${seq}`);
      await sql(`INSERT INTO turns (session_digest, seq, at, role, text, reply_json) VALUES (?, ?, ?, 'interviewer', 'Go on.', ?)`,
        sitting.sessionDigest, seq + 1, T0, JSON.stringify({ covered: [], revisit: [], profile: [], concludes: false, execution: { release: RELEASE, model: null, routedProvider: null } }));
    }
    expect(6 * MAX_ANSWER_CHARS).toBeGreaterThanOrEqual(MODEL_INPUT_CHARS);

    expect(await answer(sitting, 'One last thing.', 'message-last')).toEqual({ status: 'input-full' });
    expect(await answer(sitting, 'One last thing.', 'message-last')).toEqual({ status: 'input-full' });
    expect(await answer(sitting, 'And another.', 'message-after')).toEqual({ status: 'input-full' });
    expect(await turn(sitting, { kind: 'ask-again', forSeq: 14, requestId: 'request-1' })).toEqual({ status: 'input-full' });

    expect(await count('turns', 'message_id = ?', 'message-last')).toBe(1);
    expect(await count('turns', 'message_id = ?', 'message-after')).toBe(0);
    expect(provider.requests).toHaveLength(1);
    expect(await workspaceStub().finishSession({ sessionDigest: sitting.sessionDigest, now: T0 + MINUTE })).toEqual({ status: 'finished' });
  });
});

describe('a call the participant does not wait for', () => {
  it('hands waitUntil the promise that makes the call and records its reply, whoever reads it', async () => {
    const sitting = await opened(provider, await saveStudy());
    provider.say('What did you set aside first?');
    const interviewerTurns = (durable: DurableObjectState) =>
      durable.storage.sql.exec(`SELECT COUNT(*) AS n FROM turns WHERE role = 'interviewer'`).one().n;

    const seen = await runInDurableObject(workspaceStub(), async (_instance, durable) => {
      const handed: Promise<unknown>[] = [];
      // The caller starts the turn and goes away: nothing reads the reply.
      void beginTurn(contextOf(durable), {
        sessionDigest: sitting.sessionDigest, request: { kind: 'answer', messageId: 'message-1', text: 'The reporting.' }, budget: budget(), now: T0 + MINUTE,
      }, (promise) => { handed.push(promise); });
      const whileRunning = { handed: handed.length, interviewerTurns: interviewerTurns(durable) };
      await handed[0];
      return { whileRunning, afterwards: interviewerTurns(durable) };
    });

    expect(seen).toEqual({ whileRunning: { handed: 1, interviewerTurns: 1 }, afterwards: 2 });
    expect(await state(sitting)).toMatchObject({ status: 'open', turns: [{ seq: 1 }, { seq: 2 }, { seq: 3, text: 'What did you set aside first?' }] });
    expect(provider.requests).toHaveLength(2);
  });

  it('discards the reply of a call the participant finished during, and settles its claim', async () => {
    const studyId = await saveStudy();
    const sitting = await opened(provider, studyId);
    const held = provider.hold();
    const running = answer(sitting, 'The reporting.', 'message-1');
    await held.reached;

    expect(await workspaceStub().finishSession({ sessionDigest: sitting.sessionDigest, now: T0 + 2 * MINUTE })).toEqual({ status: 'finished' });
    held.release();

    expect(await running).toEqual({ status: 'ended', how: 'finished', kept: true });
    expect(await sql('SELECT seq, role FROM turns ORDER BY seq')).toEqual([{ seq: 1, role: 'interviewer' }, { seq: 2, role: 'participant' }]);
    expect(await count('turn_attempts', `outcome = 'pending'`)).toBe(0);
    expect(await sql('SELECT number, ending FROM interviews WHERE study_id = ?', studyId)).toEqual([{ number: 1, ending: 'finished' }]);
  });

  it('holds a freeze while its call runs, so the reply is recorded before the workspace stops', async () => {
    const sitting = await opened(provider, await saveStudy());
    const held = provider.hold();
    const running = answer(sitting, 'The reporting.', 'message-1', T0 + MINUTE);
    await held.reached;
    const stub = workspaceStub();
    const [{ version }] = await sql<{ version: number }>('SELECT maintenance_version AS version FROM workspace_meta');
    const freeze = () => stub.transitionMaintenance({ expectedState: 'draining', expectedVersion: version + 1, nextState: 'frozen', now: T0 + MINUTE });
    expect(await stub.transitionMaintenance({ expectedState: 'open', expectedVersion: version, nextState: 'draining', now: T0 + MINUTE }))
      .toMatchObject({ status: 'transitioned' });

    expect(await freeze()).toEqual({ status: 'in-flight', claimed: 0, started: 0, interviews: 1 });
    held.release();
    expect((await running).status).toBe('recorded');
    expect(await freeze()).toMatchObject({ status: 'transitioned', state: 'frozen' });
  });

  it('records no reply that arrives after the session\'s time is up, not even a farewell', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const sitting = await answered(provider, studyId);
    const held = provider.hold();
    const running = answer(sitting, 'The hiring too.', 'message-2', T0 + MINUTE);
    await held.reached;
    // The session's latest end comes while the call runs.
    await sql('UPDATE sessions SET ends_by = ? WHERE id_digest = ?', T0 + MINUTE, sitting.sessionDigest);
    held.release(provider.says('Thank you for your time.', { ends: true }));

    expect(await running).toEqual({ status: 'ended', how: 'lapsed', kept: true });
    expect(await sql('SELECT seq, role FROM turns ORDER BY seq')).toEqual([
      { seq: 1, role: 'interviewer' }, { seq: 2, role: 'participant' }, { seq: 3, role: 'interviewer' }, { seq: 4, role: 'participant' },
    ]);
    expect(await sql('SELECT ending, completed_at FROM interviews WHERE study_id = ?', studyId)).toEqual([{ ending: 'lapsed', completed_at: T0 + MINUTE }]);
    expect(await count('turn_attempts', `outcome = 'pending'`)).toBe(0);
  });
});

describe('an ending', () => {
  it('ends the interview on the interviewer\'s farewell: kept, numbered, and its first reading queued', async () => {
    const studyId = await saveStudy();
    const sitting = await opened(provider, studyId);
    // The study is edited while the interview runs: it is read as the study stands when it ends.
    const reader = { provider: 'openai', model: 'gpt-6.1-sol-reader', effort: 'medium' } as const;
    await saveNext(studyId, 1, { models: { ...protocol().models, reading: reader } });
    provider.farewell('Thank you for your time.');

    expect(await answer(sitting, 'Nothing more.', 'message-1')).toMatchObject({
      status: 'recorded', ended: { how: 'concluded' }, turns: [{ seq: 2 }, { seq: 3, text: 'Thank you for your time.', concludes: true }],
    });
    // A page that lost the reply reads the interviewer's last words from the state.
    expect(await state(sitting)).toEqual({
      status: 'ended', how: 'concluded', interviewId: `session-${sitting.sessionDigest}`, closing: 'Thank you for your time.',
      page: { name: protocol().name, ground: studyGround(studyId), language: 'en', voice: 'off', thankYou: 'Thank you.' },
    });
    expect(await answer(sitting, 'One more thing.', 'message-2')).toEqual({ status: 'ended', how: 'concluded', kept: true });
    expect(await sql('SELECT id, number, ending FROM interviews WHERE study_id = ?', studyId))
      .toEqual([{ id: `session-${sitting.sessionDigest}`, number: 1, ending: 'concluded' }]);
    expect(await sql('SELECT kind, interview_id, generation, spec_revision, collection_revision, model_json, state FROM analysis_runs')).toEqual([{
      kind: 'reading', interview_id: `session-${sitting.sessionDigest}`, generation: 1,
      spec_revision: 2, collection_revision: 1, model_json: JSON.stringify(reader), state: 'pending',
    }]);
    // What the reading reads, recorded with it: the interview.
    expect(await sql('SELECT s.ord, s.interview_id, s.passage_id FROM run_sources s JOIN analysis_runs r ON r.id = s.run_id'))
      .toEqual([{ ord: 0, interview_id: `session-${sitting.sessionDigest}`, passage_id: null }]);
    expect(provider.requests).toHaveLength(2);
  });

  it('deletes the turns of a participant who leaves, at once, and keeps no interview', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const sitting = await opened(provider, studyId);
    provider.say('And then?');
    await answer(sitting, 'The reporting.', 'message-1');
    const stub = workspaceStub();

    expect(await stub.leaveSession({ sessionDigest: sitting.sessionDigest, now: T0 + 2 * MINUTE })).toEqual({ status: 'deleted' });

    expect(await count('turns')).toBe(0);
    expect(await count('turn_attempts')).toBe(0);
    expect(await count('interviews')).toBe(0);
    expect(await count('deletion_fences', `kind = 'interview' AND target_id = ?`, `session-${sitting.sessionDigest}`)).toBe(1);
    expect(await stub.leaveSession({ sessionDigest: sitting.sessionDigest, now: T0 + 3 * MINUTE })).toEqual({ status: 'already-ended', how: 'withdrawn', kept: false });
    expect(await stub.finishSession({ sessionDigest: sitting.sessionDigest, now: T0 + 3 * MINUTE })).toEqual({ status: 'already-ended', how: 'withdrawn', kept: false });
    expect(await state(sitting)).toMatchObject({ status: 'ended', how: 'withdrawn', interviewId: null });
  });

  it('keeps no interview of a session that ends before the first answer, even when its version keeps unfinished ones', async () => {
    const studyId = await saveStudy({ unfinished: 'keep' });
    const stub = workspaceStub();
    const early = await opened(provider, studyId);
    const idle = await opened(provider, studyId);
    const [{ last_turn_at: lastTurnAt }] = await sql<{ last_turn_at: number }>('SELECT last_turn_at FROM sessions WHERE id_digest = ?', idle.sessionDigest);
    const lapses = lastTurnAt + SESSION_IDLE_MS;

    expect(await stub.finishSession({ sessionDigest: early.sessionDigest, now: T0 + MINUTE })).toEqual({ status: 'finished' });
    expect(await state(early)).toMatchObject({ status: 'ended', how: 'finished', interviewId: null });
    // A lapse reads the same before the sweep records it as after.
    expect(await state(idle, lapses)).toMatchObject({ status: 'ended', how: 'lapsed', interviewId: null });
    expect(await stub.finishSession({ sessionDigest: idle.sessionDigest, now: lapses }))
      .toEqual({ status: 'already-ended', how: 'lapsed', kept: false });
    expect(await state(idle, lapses)).toMatchObject({ status: 'ended', how: 'lapsed', interviewId: null });

    expect(await sql('SELECT ended_how FROM sessions ORDER BY ended_how')).toEqual([{ ended_how: 'finished' }, { ended_how: 'lapsed' }]);
    expect(await count('interviews')).toBe(0);
    expect(await count('analysis_runs')).toBe(0);
    // No number was spent on them.
    await finished(provider, studyId);
    expect(await sql('SELECT number FROM interviews WHERE study_id = ?', studyId)).toEqual([{ number: 1 }]);
  });
});

describe('a session and its study', () => {
  it('keeps to the version the participant accepted when the study is edited under them', async () => {
    const studyId = await saveStudy({ instructions: [{ title: '', text: 'Ask about the first week.' }], researcherContact: 'lab@example.test' });
    const sitting = await opened(provider, studyId, { language: 'fr' });
    expect(await saveNext(studyId, 1, { name: 'Renamed', instructions: [{ title: '', text: 'Ask about the last week.' }] })).toEqual({ status: 'saved', revision: 2 });

    provider.say('And then?');
    expect((await answer(sitting, 'The reporting.', 'message-1')).status).toBe('recorded');
    expect(provider.requests[1].body.instructions).toContain('Ask about the first week.');
    expect(provider.requests[1].body.instructions).not.toContain('Ask about the last week.');
    expect(await state(sitting)).toMatchObject({
      status: 'open',
      page: { name: protocol().name, language: 'fr', voice: 'off', thankYou: 'Merci.', researcherContact: 'lab@example.test' },
    });
  });

  it('knows nothing of a session it never started', async () => {
    const stub = workspaceStub();
    const unknown = { sessionDigest: randomHex64(), now: T0 };

    expect(await stub.beginTurn({ ...unknown, request: { kind: 'opening' }, budget: budget() })).toEqual({ status: 'not-found' });
    expect(await stub.finishSession(unknown)).toEqual({ status: 'not-found' });
    expect(await stub.leaveSession(unknown)).toEqual({ status: 'not-found' });
    expect(await stub.sessionState(unknown)).toEqual({ status: 'not-found' });
    expect(await stub.admitTranscription({ ...unknown, budget: budget() })).toEqual({ status: 'not-found' });
    expect(provider.requests).toHaveLength(0);
  });

  it('starts once, on the offered version and a language it offers, and not on a link that stopped working', async () => {
    const studyId = await saveStudy();
    const sitting = await sit(studyId);
    const stub = workspaceStub();
    const start = (overrides: Record<string, unknown> = {}) => stub.startSession({
      sessionDigest: randomHex64(), linkId: sitting.linkId, studyId, revision: 1, language: 'fr', budget: budget(), now: T0, ...overrides,
    } as Parameters<typeof stub.startSession>[0]);

    expect(await start({ sessionDigest: sitting.sessionDigest })).toMatchObject({
      status: 'already-started', session: { idDigest: sitting.sessionDigest, language: 'en', revision: 1 },
    });
    expect(await start()).toMatchObject({
      status: 'started',
      session: { studyId, linkId: sitting.linkId, revision: 1, language: 'fr', acceptedAt: T0, lastTurnAt: T0, endsBy: T0 + 7 * 24 * 60 * MINUTE },
    });
    expect(await start({ language: 'ja' })).toEqual({ status: 'invalid' });
    expect(await start({ revision: 2 })).toEqual({ status: 'invalid' });
    expect(await start({ budget: budget(0) })).toMatchObject({ status: 'limited' });
    expect(await start({ linkId: randomHex64() })).toEqual({ status: 'link-inactive' });
    // The link is another study's: the offer was not for this one.
    expect(await start({ studyId: await saveStudy() })).toEqual({ status: 'invalid' });
  });

  it('admits transcription only for an open session whose version takes voice through the installation', async () => {
    const stub = workspaceStub();
    const typed = await sit(await saveStudy());
    const spoken = await sit(await saveStudy({ voice: 'installation' }));

    expect(await stub.admitTranscription({ sessionDigest: typed.sessionDigest, budget: budget(), now: T0 })).toEqual({ status: 'not-offered' });
    expect(await stub.admitTranscription({ sessionDigest: spoken.sessionDigest, budget: budget(), now: T0 })).toEqual({ status: 'admitted', language: 'en' });
    expect(await stub.admitTranscription({ sessionDigest: spoken.sessionDigest, budget: budget(0), now: T0 })).toMatchObject({ status: 'limited' });
    await stub.finishSession({ sessionDigest: spoken.sessionDigest, now: T0 });
    expect(await stub.admitTranscription({ sessionDigest: spoken.sessionDigest, budget: budget(), now: T0 })).toEqual({ status: 'ended' });
  });

  it('admits provider transcription with the interview provider and refuses browser, device and off voice before charging', async () => {
    const stub = workspaceStub();
    const claudeInterview = { provider: 'claude', model: 'claude-sonnet-5' } as const;
    const providerStudy = await saveStudy({ voice: 'provider', models: { ...protocol().models, interview: claudeInterview } });
    const providerSession = await sit(providerStudy, { language: 'fr' });
    const offSession = await sit(await saveStudy({ voice: 'off' }));
    const browserSession = await sit(await saveStudy({ voice: 'browser' }));
    const deviceSession = await sit(await saveStudy({ voice: 'device' }));

    for (const refused of [offSession, browserSession, deviceSession]) {
      // budget(0) would answer `limited` if the refusal charged or checked the budget.
      expect(await stub.admitTranscription({ sessionDigest: refused.sessionDigest, budget: budget(0), now: T0 })).toEqual({ status: 'not-offered' });
    }

    // Rolling-deploy skew guard: a legacy 6.5 Worker without v8: true fails closed as unavailable with zero budget charged.
    const skewCounter = { key: randomHex64(), maximum: 5, windowSeconds: 3600 };
    expect(await stub.admitTranscription({
      sessionDigest: providerSession.sessionDigest,
      budget: { counters: [skewCounter] },
      now: T0,
    })).toEqual({ status: 'unavailable' });
    expect(await sql('SELECT 1 FROM budget_windows WHERE scope_key = ?', skewCounter.key)).toEqual([]);

    expect(await stub.admitTranscription({ sessionDigest: providerSession.sessionDigest, budget: budget(), now: T0, v8: true }))
      .toEqual({ status: 'admitted', language: 'fr', mode: 'provider', interviewProvider: 'claude' });
    expect(await stub.admitTranscription({ sessionDigest: providerSession.sessionDigest, budget: budget(0), now: T0, v8: true }))
      .toMatchObject({ status: 'limited' });
    await stub.finishSession({ sessionDigest: providerSession.sessionDigest, now: T0 });
    expect(await stub.admitTranscription({ sessionDigest: providerSession.sessionDigest, budget: budget(), now: T0, v8: true }))
      .toEqual({ status: 'ended' });
  });

  it('projects non-off interviewerVoice onto SessionPage and omits off or absent modes', async () => {
    const providerPage = await state(await sit(await saveStudy({ interviewerVoice: 'provider' })), T0);
    const devicePage = await state(await sit(await saveStudy({ interviewerVoice: 'device' })), T0);
    const offPage = await state(await sit(await saveStudy({ interviewerVoice: 'off' })), T0);
    const absentPage = await state(await sit(await saveStudy()), T0);

    expect(providerPage.status === 'open' && providerPage.page.interviewerVoice).toBe('provider');
    expect(devicePage.status === 'open' && devicePage.page.interviewerVoice).toBe('device');
    for (const read of [offPage, absentPage]) {
      if (read.status !== 'open') throw new Error(`expected open, got ${read.status}`);
      expect('interviewerVoice' in read.page).toBe(false);
    }
  });
});

describe('admitSpeech', () => {
  it('refuses malformed input as invalid before charging budget', async () => {
    const stub = workspaceStub();
    const studyId = await saveStudy({ interviewerVoice: 'provider' });
    const sitting = await opened(provider, studyId);
    const beforeWindows = await count('budget_windows');

    const malformed = [
      { sessionDigest: 'not-a-digest' },
      { turnSeq: 0 },
      { turnSeq: -1 },
      { turnSeq: 1.5 },
      { turnSeq: Number.NaN },
      { turnSeq: Number.MAX_SAFE_INTEGER + 1 },
      { turnSeq: '1' },
      { budget: { counters: [] } },
      { budget: { counters: [{ key: 'short', maximum: 1, windowSeconds: 60 }] } },
      { now: -1 },
      { now: Number.NaN },
    ];
    for (const over of malformed) {
      const reply = await stub.admitSpeech({
        sessionDigest: sitting.sessionDigest,
        turnSeq: 1,
        budget: budget(),
        now: T0 + MINUTE,
        ...over,
      } as Parameters<typeof stub.admitSpeech>[0]);
      expect(reply, JSON.stringify(over)).toEqual({ status: 'invalid' });
    }
    expect(await count('budget_windows')).toBe(beforeWindows);
  });

  it('admits exact interviewer turn text, language and interviewProvider, and never charges not-found or not-offered', async () => {
    const stub = workspaceStub();
    const studyId = await saveStudy({ interviewerVoice: 'provider' });
    const sitting = await opened(provider, studyId, { language: 'fr' });
    provider.say('What did you set aside first?');
    expect((await answer(sitting, 'We dropped the weekly report.', 'msg-speak-1', T0 + MINUTE)).status).toBe('recorded');

    const otherSitting = await opened(provider, studyId, { language: 'en' });

    // Unknown session, participant turn, and turn seq absent from this session all read as not-found before budget.
    expect(await stub.admitSpeech({ sessionDigest: randomHex64(), turnSeq: 1, budget: budget(0), now: T0 + MINUTE })).toEqual({ status: 'not-found' });
    expect(await stub.admitSpeech({ sessionDigest: sitting.sessionDigest, turnSeq: 2, budget: budget(0), now: T0 + MINUTE })).toEqual({ status: 'not-found' });
    expect(await stub.admitSpeech({ sessionDigest: sitting.sessionDigest, turnSeq: 99, budget: budget(0), now: T0 + MINUTE })).toEqual({ status: 'not-found' });

    // Cross-session probe: seq 3 exists on `sitting` but `otherSitting` has only its opening at seq 1.
    expect(await stub.admitSpeech({ sessionDigest: otherSitting.sessionDigest, turnSeq: 3, budget: budget(0), now: T0 + MINUTE })).toEqual({ status: 'not-found' });

    // Voice modes that are not provider TTS read as not-offered before budget, even with a stored interviewer turn.
    for (const voiceStudy of [await saveStudy(), await saveStudy({ interviewerVoice: 'off' }), await saveStudy({ interviewerVoice: 'device' })]) {
      const silentSitting = await opened(provider, voiceStudy);
      expect(await stub.admitSpeech({ sessionDigest: silentSitting.sessionDigest, turnSeq: 1, budget: budget(0), now: T0 + MINUTE }))
        .toEqual({ status: 'not-offered' });
    }

    expect(await count('budget_windows', 'count > 0')).toBeGreaterThan(0);
    const speakCounter = { key: randomHex64(), maximum: 2, windowSeconds: 3600 };
    const speakBudget = { counters: [speakCounter] };
    const budgetRows = () => sql<{ count: number }>('SELECT count FROM budget_windows WHERE scope_key = ?', speakCounter.key);

    expect(await budgetRows()).toEqual([]);
    expect(await stub.admitSpeech({ sessionDigest: sitting.sessionDigest, turnSeq: 3, budget: speakBudget, now: T0 + 2 * MINUTE })).toEqual({
      status: 'admitted',
      text: 'What did you set aside first?',
      language: 'fr',
      interviewProvider: 'openai',
    });
    expect(await stub.admitSpeech({ sessionDigest: sitting.sessionDigest, turnSeq: 1, budget: speakBudget, now: T0 + 2 * MINUTE })).toEqual({
      status: 'admitted',
      text: 'To begin, tell me about your work.',
      language: 'fr',
      interviewProvider: 'openai',
    });
    expect(await budgetRows()).toEqual([{ count: 2 }]);

    // The third call exhausts the session counter and leaves its count unmutated.
    expect(await stub.admitSpeech({ sessionDigest: sitting.sessionDigest, turnSeq: 3, budget: speakBudget, now: T0 + 2 * MINUTE }))
      .toMatchObject({ status: 'limited', retryAfterSeconds: expect.any(Number) });
    expect(await budgetRows()).toEqual([{ count: 2 }]);

    // Pinned to its consented revision: turning interviewerVoice off in a later revision does not silence this session.
    const pinnedStudy = await saveStudy({ interviewerVoice: 'provider' });
    const pinnedSitting = await opened(provider, pinnedStudy);
    expect(await stub.saveRevisionV8({
      actor: EDITOR,
      studyId: pinnedStudy,
      expectedRevision: 1,
      protocol: protocol({ interviewerVoice: 'off' }),
      idempotencyKey: crypto.randomUUID(),
      now: T0 + MINUTE,
    })).toEqual({ status: 'saved', revision: 2 });
    expect(await stub.admitSpeech({ sessionDigest: pinnedSitting.sessionDigest, turnSeq: 1, budget: budget(), now: T0 + 2 * MINUTE }))
      .toMatchObject({ status: 'admitted', text: 'To begin, tell me about your work.' });

    // Ended and lapsed sessions read as ended, before budget.
    await stub.finishSession({ sessionDigest: otherSitting.sessionDigest, now: T0 + 3 * MINUTE });
    expect(await stub.admitSpeech({ sessionDigest: otherSitting.sessionDigest, turnSeq: 1, budget: budget(0), now: T0 + 3 * MINUTE }))
      .toEqual({ status: 'ended' });

    const lapsedStudy = await saveStudy({ interviewerVoice: 'provider' });
    const lapsedSitting = await opened(provider, lapsedStudy, { now: T0 + 10 * MINUTE });
    const [{ last_turn_at: lastTurnAt }] = await sql<{ last_turn_at: number }>('SELECT last_turn_at FROM sessions WHERE id_digest = ?', lapsedSitting.sessionDigest);
    expect(await stub.admitSpeech({
      sessionDigest: lapsedSitting.sessionDigest,
      turnSeq: 1,
      budget: budget(0),
      now: lastTurnAt + SESSION_IDLE_MS,
    })).toEqual({ status: 'ended' });
  });
});
