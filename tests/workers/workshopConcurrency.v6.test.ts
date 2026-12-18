// Workshop concurrency against the real WorkspaceStore Durable Object in
// workerd: 100 concurrent participants behind one shared NAT address entering
// one link through createDurableWorkspaceMethods (real 64-hex HMAC budget
// salting), plus upstream HTTP 429 burst durability and idempotent ask-again
// recovery.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reset, runInDurableObject } from 'cloudflare:test';
import { danglingReferences } from '../../cloudflare/workspace/operator';
import { hmacSha256Hex } from '../../src/lib/digest';
import { getParticipantRateLimitCounters, type ParticipantOperation } from '../../src/lib/rateLimit';
import { createDurableWorkspaceMethods } from '../../src/lib/storage/durableObject';
import type { Budget, WorkspaceMethods } from '../../src/lib/storage/methods';
import { clearInvocation, installInvocation } from '../fixtures/workerRuntime';
import { installProvider, MINUTE, protocol, type Provider } from './conversationFixtures';
import { count, sha256Hex, sql, T0 } from './fixtures';
import { testEnv, workspaceStub } from './helpers';
import { EDITOR, NIGHT, seedInstallation } from './peopleFixtures';

const SHARED_WORKSHOP_IP = '203.0.113.9';
const SALT = String(testEnv.RATE_LIMIT_SALT);

let provider: Provider;

function workshopMethods(): WorkspaceMethods {
  return createDurableWorkspaceMethods({
    namespace: testEnv.WORKSPACE_STORE,
    workspaceId: testEnv.WORKSPACE_ID,
    jurisdiction: '',
    rateLimitSalt: SALT,
  });
}

function participantBudget(
  studyId: string,
  operation: ParticipantOperation,
  sessionId: string,
  linkId: string,
): Budget {
  const counters = getParticipantRateLimitCounters(studyId, operation, { sessionId, linkId });
  if (!counters) throw new Error(`missing participant counters for ${operation}`);
  return { counters };
}

async function createWorkshopLink(methods: WorkspaceMethods) {
  const studyId = crypto.randomUUID();
  const saved = await methods.saveRevision({
    actor: EDITOR,
    studyId,
    projectId: NIGHT,
    expectedRevision: 0,
    protocol: protocol(),
    idempotencyKey: crypto.randomUUID(),
    now: T0,
  });
  expect(saved).toEqual({ status: 'saved', revision: 1 });

  const created = await methods.createLink({
    actor: EDITOR,
    studyId,
    label: 'Shared Wi-Fi workshop',
    expiresAt: null,
    now: T0,
  });
  if (created.status !== 'created') throw new Error(created.status);

  const entered = await methods.enterLink({ code: created.code, now: T0, presentedSessions: [] });
  if (entered.status !== 'offered') throw new Error(entered.status);

  return { studyId, linkId: created.link.id, revision: entered.revision };
}

async function checkDanglingReferences(): Promise<Record<string, number>> {
  return runInDurableObject(workspaceStub(), (_instance, state) => danglingReferences(state.storage.sql));
}

beforeEach(async () => {
  await reset();
  await seedInstallation();
  installInvocation(testEnv, { kind: 'address', address: SHARED_WORKSHOP_IP });
  provider = installProvider();
});

afterEach(() => {
  clearInvocation();
  vi.restoreAllMocks();
});

describe('shared-IP workshop concurrency', () => {
  it('admits 100 concurrent participants behind one shared IP on one link with zero lost turns and sequential interview numbers 1..100', async () => {
    const methods = workshopMethods();
    const { studyId, linkId, revision } = await createWorkshopLink(methods);

    const participants = await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const handle = `workshop-participant-${String(index).padStart(3, '0')}`;
        return {
          index,
          handle,
          sessionDigest: await sha256Hex(handle),
          answers: [
            `Participant ${index} turn 1: joining from the workshop room.`,
            `Participant ${index} turn 2: describing how our team adapts.`,
            `Participant ${index} turn 3: final reflection on the session.`,
          ] as const,
        };
      }),
    );

    const started = await Promise.all(
      participants.map((p) =>
        methods.startSession({
          sessionDigest: p.sessionDigest,
          linkId,
          studyId,
          revision,
          language: 'en',
          budget: participantBudget(studyId, 'save', p.handle, linkId),
          now: T0,
        }),
      ),
    );
    expect(started.filter((reply) => reply.status === 'limited')).toEqual([]);
    expect(started.every((reply) => reply.status === 'started')).toBe(true);

    for (let i = 0; i < participants.length; i += 1) {
      provider.say('Welcome. Tell me about your work today.', { asks: 'opening' });
    }
    const openings = await Promise.all(
      participants.map((p) =>
        methods.beginTurn({
          sessionDigest: p.sessionDigest,
          request: { kind: 'opening' },
          budget: participantBudget(studyId, 'greeting', p.handle, linkId),
          now: T0 + 10_000,
        }),
      ),
    );
    expect(openings.filter((reply) => reply.status === 'limited')).toEqual([]);
    expect(openings.every((reply) => reply.status === 'recorded')).toBe(true);

    for (const round of [0, 1] as const) {
      for (let i = 0; i < participants.length; i += 1) {
        provider.say(`Follow-up after answer ${round + 1}.`);
      }
      const replies = await Promise.all(
        participants.map((p) =>
          methods.beginTurn({
            sessionDigest: p.sessionDigest,
            request: {
              kind: 'answer',
              messageId: `msg-${p.index}-r${round + 1}`,
              text: p.answers[round],
            },
            budget: participantBudget(studyId, 'interview', p.handle, linkId),
            now: T0 + (round + 1) * MINUTE,
          }),
        ),
      );
      expect(replies.filter((reply) => reply.status === 'limited')).toEqual([]);
      expect(replies.every((reply) => reply.status === 'recorded')).toBe(true);
    }

    // Round 3: 50 conclude on the interviewer's farewell; 50 stay open and finish explicitly.
    for (let i = 0; i < 50; i += 1) provider.farewell('Thank you for sharing your perspective.');
    for (let i = 0; i < 50; i += 1) provider.say('Anything else before you finish?');

    const thirdReplies = await Promise.all(
      participants.map(async (p) => ({
        participant: p,
        reply: await methods.beginTurn({
          sessionDigest: p.sessionDigest,
          request: {
            kind: 'answer',
            messageId: `msg-${p.index}-r3`,
            text: p.answers[2],
          },
          budget: participantBudget(studyId, 'interview', p.handle, linkId),
          now: T0 + 3 * MINUTE,
        }),
      })),
    );
    expect(thirdReplies.filter(({ reply }) => reply.status === 'limited')).toEqual([]);
    expect(thirdReplies.every(({ reply }) => reply.status === 'recorded')).toBe(true);

    const concludedInTurn = thirdReplies.filter(
      ({ reply }) => reply.status === 'recorded' && reply.ended?.how === 'concluded',
    );
    const stillOpen = thirdReplies.filter(
      ({ reply }) => reply.status === 'recorded' && !reply.ended,
    );
    expect(concludedInTurn).toHaveLength(50);
    expect(stillOpen).toHaveLength(50);

    const finishedReplies = await Promise.all(
      stillOpen.map(({ participant }) =>
        methods.finishSession({ sessionDigest: participant.sessionDigest, now: T0 + 4 * MINUTE }),
      ),
    );
    expect(finishedReplies.every((reply) => reply.status === 'finished')).toBe(true);

    const listed = await methods.listInterviews({ actor: EDITOR, studyId });
    if (listed.status !== 'interviews') throw new Error(listed.status);
    expect(listed.interviews).toHaveLength(100);
    expect(listed.interviews.map((item) => item.number)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    );
    expect(listed.interviews.filter((item) => item.ended?.how === 'concluded')).toHaveLength(50);
    expect(listed.interviews.filter((item) => item.ended?.how === 'finished')).toHaveLength(50);

    // Every participant's 3 answers and 4 interviewer turns (700 turns total) are preserved verbatim.
    expect(await count('turns')).toBe(700);
    expect(await count('turn_attempts', `outcome = 'pending'`)).toBe(0);
    expect(await count('analysis_runs')).toBe(100);
    expect(await count('run_sources')).toBe(100);

    const byDigest = new Map(participants.map((p) => [p.sessionDigest, p]));
    const transcripts = await Promise.all(
      listed.interviews.map((item) => methods.readInterview({ actor: EDITOR, studyId, number: item.number })),
    );
    for (const read of transcripts) {
      if (read.status !== 'found') throw new Error(read.status);
      if (read.transcript.kind !== 'turns') throw new Error(read.transcript.kind);
      const digest = read.interview.ended?.sessionDigest;
      expect(digest).toBeDefined();
      const expected = byDigest.get(digest!);
      expect(expected).toBeDefined();
      expect(read.transcript.turns).toHaveLength(7);
      const participantTexts = read.transcript.turns
        .filter((turn) => turn.role === 'participant')
        .map((turn) => turn.text);
      expect(participantTexts).toEqual([...expected!.answers]);
    }

    // Verify real 64-hex HMAC salting and exact shared-client counts in budget_windows.
    const clientScopeKey = async (operation: ParticipantOperation) => {
      const raw = getParticipantRateLimitCounters(studyId, operation, { sessionId: 'probe', linkId })!
        .find((counter) => counter.key.includes(':client:'))!.key;
      return hmacSha256Hex(SALT, raw);
    };
    const [saveClient, greetingClient, interviewClient] = await Promise.all([
      clientScopeKey('save'),
      clientScopeKey('greeting'),
      clientScopeKey('interview'),
    ]);
    const clientRows = await sql<{ scope_key: string; count: number }>(
      `SELECT scope_key, count FROM budget_windows WHERE scope_key IN (?, ?, ?)`,
      saveClient,
      greetingClient,
      interviewClient,
    );
    const countsByKey = new Map(clientRows.map((row) => [row.scope_key, row.count]));
    expect(countsByKey.get(saveClient)).toBe(100);
    expect(countsByKey.get(greetingClient)).toBe(100);
    expect(countsByKey.get(interviewClient)).toBe(300);

    const allBudgetKeys = JSON.stringify(await sql<{ scope_key: string }>(`SELECT scope_key FROM budget_windows`));
    expect(allBudgetKeys).not.toContain('rate-limit:');
    expect(allBudgetKeys).not.toContain(SHARED_WORKSHOP_IP);
    expect(await count('budget_windows')).toBe(308);

    expect(await checkDanglingReferences()).toEqual({});
  });

  it('durably stores participant answers before an upstream HTTP 429 burst and recovers idempotently via ask-again', async () => {
    const methods = workshopMethods();
    const { studyId, linkId, revision } = await createWorkshopLink(methods);

    const participants = await Promise.all(
      Array.from({ length: 20 }, async (_, index) => {
        const handle = `burst-participant-${String(index).padStart(2, '0')}`;
        return {
          index,
          handle,
          sessionDigest: await sha256Hex(handle),
          messageId: `burst-answer-${index}`,
          requestId: `burst-recover-${index}`,
          answerText: `Participant ${index} answer before upstream 429 throttle.`,
        };
      }),
    );

    await Promise.all(
      participants.map((p) =>
        methods.startSession({
          sessionDigest: p.sessionDigest,
          linkId,
          studyId,
          revision,
          language: 'en',
          budget: participantBudget(studyId, 'save', p.handle, linkId),
          now: T0,
        }),
      ),
    );

    for (let i = 0; i < participants.length; i += 1) {
      provider.say('To begin, describe your role.', { asks: 'opening' });
    }
    const openings = await Promise.all(
      participants.map((p) =>
        methods.beginTurn({
          sessionDigest: p.sessionDigest,
          request: { kind: 'opening' },
          budget: participantBudget(studyId, 'greeting', p.handle, linkId),
          now: T0 + 5_000,
        }),
      ),
    );
    expect(openings.every((reply) => reply.status === 'recorded')).toBe(true);

    // Upstream provider hits an HTTP 429 burst across 12 of the 20 concurrent calls.
    for (let i = 0; i < 12; i += 1) provider.status(429);
    for (let i = 0; i < 8; i += 1) provider.say('What happened next?');

    const burstReplies = await Promise.all(
      participants.map(async (p) => ({
        participant: p,
        reply: await methods.beginTurn({
          sessionDigest: p.sessionDigest,
          request: { kind: 'answer', messageId: p.messageId, text: p.answerText },
          budget: participantBudget(studyId, 'interview', p.handle, linkId),
          now: T0 + MINUTE,
        }),
      })),
    );

    expect(burstReplies.filter(({ reply }) => reply.status === 'limited')).toEqual([]);
    const throttled = burstReplies.filter(({ reply }) => reply.status === 'failed');
    const succeeded = burstReplies.filter(({ reply }) => reply.status === 'recorded');
    expect(throttled).toHaveLength(12);
    expect(succeeded).toHaveLength(8);
    for (const { reply } of throttled) {
      expect(reply).toEqual({ status: 'failed', forSeq: 2 });
    }

    // Every throttled participant's answer was durably saved before the upstream 429.
    const statesAfter429 = await Promise.all(
      throttled.map(({ participant }) =>
        methods.sessionState({ sessionDigest: participant.sessionDigest, now: T0 + MINUTE }),
      ),
    );
    for (let i = 0; i < throttled.length; i += 1) {
      const state = statesAfter429[i];
      const { participant } = throttled[i];
      if (state.status !== 'open') throw new Error(state.status);
      expect(state.turns).toMatchObject([
        { seq: 1, role: 'interviewer' },
        { seq: 2, role: 'participant', messageId: participant.messageId, text: participant.answerText },
      ]);
    }

    // Re-delivering the same answer before ask-again reports failed without duplicating the turn or calling upstream.
    const requestsAfterBurst = provider.requests.length;
    const redelivered = await Promise.all(
      throttled.map(({ participant }) =>
        methods.beginTurn({
          sessionDigest: participant.sessionDigest,
          request: { kind: 'answer', messageId: participant.messageId, text: participant.answerText },
          budget: participantBudget(studyId, 'interview', participant.handle, linkId),
          now: T0 + MINUTE + 5_000,
        }),
      ),
    );
    expect(redelivered).toEqual(throttled.map(() => ({ status: 'failed', forSeq: 2 })));
    expect(provider.requests).toHaveLength(requestsAfterBurst);

    // Concurrent ask-again recovery succeeds once upstream recovers, sending each stored answer in the prompt.
    for (let i = 0; i < throttled.length; i += 1) {
      provider.say('Thank you. What happened after that?');
    }
    const recovered = await Promise.all(
      throttled.map(({ participant }) =>
        methods.beginTurn({
          sessionDigest: participant.sessionDigest,
          request: { kind: 'ask-again', forSeq: 2, requestId: participant.requestId },
          budget: participantBudget(studyId, 'interview', participant.handle, linkId),
          now: T0 + 2 * MINUTE,
        }),
      ),
    );
    for (const reply of recovered) {
      expect(reply).toMatchObject({
        status: 'recorded',
        turns: [{ seq: 3, role: 'interviewer', text: 'Thank you. What happened after that?' }],
      });
    }

    const recoveryPrompts = provider.requests.slice(requestsAfterBurst).map((req) => req.body.input ?? '');
    expect(recoveryPrompts).toHaveLength(throttled.length);
    for (const { participant } of throttled) {
      expect(recoveryPrompts.some((input) => input.includes(`[2] PARTICIPANT: ${participant.answerText}`))).toBe(true);
    }

    // Replaying the same ask-again requestId is idempotent and makes zero extra upstream calls.
    const requestsAfterRecovery = provider.requests.length;
    const replayed = await Promise.all(
      throttled.map(({ participant }) =>
        methods.beginTurn({
          sessionDigest: participant.sessionDigest,
          request: { kind: 'ask-again', forSeq: 2, requestId: participant.requestId },
          budget: participantBudget(studyId, 'interview', participant.handle, linkId),
          now: T0 + 2 * MINUTE + 5_000,
        }),
      ),
    );
    for (const reply of replayed) {
      expect(reply).toMatchObject({
        status: 'replay',
        turns: [{ seq: 3, role: 'interviewer', text: 'Thank you. What happened after that?' }],
      });
    }
    expect(provider.requests).toHaveLength(requestsAfterRecovery);

    const finished = await Promise.all(
      participants.map((p) => methods.finishSession({ sessionDigest: p.sessionDigest, now: T0 + 3 * MINUTE })),
    );
    expect(finished.every((reply) => reply.status === 'finished')).toBe(true);

    const listed = await methods.listInterviews({ actor: EDITOR, studyId });
    if (listed.status !== 'interviews') throw new Error(listed.status);
    expect(listed.interviews.map((item) => item.number)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    expect(await count('turns')).toBe(60);

    expect(await checkDanglingReferences()).toEqual({});
  });
});
