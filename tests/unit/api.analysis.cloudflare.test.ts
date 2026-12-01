// @vitest-environment node
//
// 6.0 researcher analysis HTTP routes (`/api/studies/[id]/ask` and
// `/api/studies/[id]/followup`) over the real Worker configuration, readiness
// gate, Access actor verifier (`withActorVerifier`, zero 5.x cookies), Durable
// Object client, salted person-scoped researcher AI budgets, and Gemini adapter.

import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as askGET, POST as askPOST, PUT as askPUT } from '@/app/api/studies/[id]/ask/route';
import { POST as followupPOST } from '@/app/api/studies/[id]/followup/route';
import type {
  CompleteExplorationInput,
  ExplorationAnswer,
  ExplorationReservation,
  FailExplorationInput,
  ReserveFollowupDraftInput,
  ReserveFollowupDraftOutcome,
  SettleFollowupDraftInput,
} from '@/lib/exploration/types';
import type { ProjectRole } from '@/lib/people/types';
import { RELEASE } from '@/lib/release';
import type { ResearcherActorOutcome } from '@/lib/researcherActor';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, syntheticBody } from '../fixtures/syntheticProvider';
import {
  ADA,
  CLOUDFLARE_ENV,
  ORIGIN,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  personFor,
  revisionBy,
  scriptMethod,
  scriptPages,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';

const STUDY_ID = 'study-analysis-1';
const PROJECT_ID = 'project-1';
const workspace = scriptedWorkspace();

let actorOutcome: ResearcherActorOutcome = { status: 'person', actor: ADA };
let providerBodies: Array<Record<string, unknown>> = [];
let nextProviderPayload: unknown = {};

function params() {
  return { params: Promise.resolve({ id: STUDY_ID }) };
}

function installEnv(overrides: Record<string, string | undefined> = {}) {
  const env = cloudflareEnv(overrides);
  vi.unstubAllEnvs();
  stubEnv(env);
  installInvocation(
    withActorVerifier(
      { ...env, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
      () => actorOutcome,
    ),
    { kind: 'address', address: '203.0.113.77' },
  );
}

function scriptStudyRole(role: ProjectRole | null) {
  const protocol = makeProtocol({
    models: {
      interview: { provider: 'gemini', model: 'gemini-4-carbon' },
      reading: { provider: 'gemini', model: 'gemini-4-carbon' },
      crossCase: { provider: 'gemini', model: 'gemini-4-cross-case' },
      explore: { provider: 'gemini', model: 'gemini-4-explore' },
    },
  });
  scriptMethod(workspace, 'readStudy', () => ({
    status: 'found',
    study: {
      id: STUDY_ID,
      projectId: PROJECT_ID,
      collecting: 'open',
      revision: 2,
      createdAt: 1_790_000_000_000,
      updatedAt: 1_790_000_000_000,
    },
    current: revisionBy(ADA, { studyId: STUDY_ID, revision: 2, protocol }),
    people: [personFor(ADA)],
  }));
  scriptMethod(workspace, 'whoAmI', () => ({
    status: 'person',
    person: personFor(ADA),
    memberships: role ? [{ projectId: PROJECT_ID, personId: personFor(ADA).id, role }] : [],
  }));
}

function makeStoredAnswer(index: number): ExplorationAnswer {
  const createdAt = 1_790_000_100_000 - index * 1000;
  return {
    id: `answer-${index}`,
    studyId: STUDY_ID,
    question: `Saved question ${index}?`,
    scope: {
      studyId: STUDY_ID,
      selection: {},
      sources: [
        {
          interviewId: 'interview-1',
          studyRevision: 2,
          contentHash: 'a'.repeat(64),
        },
      ],
      totalSaved: 1,
      selectedCount: 1,
      excludedCount: 0,
      unknownProfileCount: 0,
      pendingAnalysisCount: 0,
      sourceFingerprint: 'b'.repeat(64),
    },
    createdAt,
    updatedAt: createdAt,
    status: 'complete',
    requestFingerprint: 'c'.repeat(64),
    execution: {
      provider: 'gemini',
      requestedModel: 'gemini-4-explore',
      model: 'gemini-4-explore-001',
      aiTransport: 'cloudflare-gateway',
    },
    result: {
      answer: `Answer ${index}`,
      findings: [],
      limitations: ['Synthetic scope.'],
    },
  };
}

function expectedBudgetCounters(operation: 'followup' | 'exploration', email: string) {
  const personSubject = createHash('sha256').update(`researcher-person\u0000${email}`).digest('hex');
  const expectedPersonKey = createHmac('sha256', CLOUDFLARE_ENV.RATE_LIMIT_SALT)
    .update(`researcher-ai:${operation}:person:3600:${personSubject}`)
    .digest('hex');
  const expectedWorkspaceKey = createHmac('sha256', CLOUDFLARE_ENV.RATE_LIMIT_SALT)
    .update(`researcher-ai:${operation}:researcher:86400:workspace`)
    .digest('hex');
  return [
    { key: expectedPersonKey, maximum: 20, windowSeconds: 3_600 },
    { key: expectedWorkspaceKey, maximum: 100, windowSeconds: 86_400 },
  ];
}

beforeEach(() => {
  actorOutcome = { status: 'person', actor: ADA };
  providerBodies = [];
  nextProviderPayload = {};
  installEnv();
  const followupReceipts = new Map<
    string,
    {
      fingerprint: string;
      disposition: string;
      replay?: Extract<ReserveFollowupDraftOutcome, { status: 'replay' }>;
    }
  >();
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
    reserveFollowupDraft: (raw) => {
      const input = raw as unknown as ReserveFollowupDraftInput;
      const key = `${input.studyId}:${input.keyDigest}`;
      const existing = followupReceipts.get(key);
      if (existing) {
        if (existing.fingerprint !== input.fingerprint) return { status: 'key-reuse' };
        if (existing.disposition === 'complete' && existing.replay) {
          return existing.replay;
        }
        if (existing.disposition === 'in-progress') return { status: 'in-progress' };
        if (existing.disposition === 'recovery-required') return { status: 'recovery-required' };
        return { status: 'failed' };
      }
      followupReceipts.set(key, { fingerprint: input.fingerprint, disposition: 'in-progress' });
      return { status: 'reserved' };
    },
    settleFollowupDraft: (raw) => {
      const input = raw as unknown as SettleFollowupDraftInput;
      const key = `${input.studyId}:${input.keyDigest}`;
      if (input.outcome.kind === 'aborted') {
        followupReceipts.delete(key);
      } else if (input.outcome.kind === 'complete') {
        followupReceipts.set(key, {
          fingerprint: input.fingerprint,
          disposition: 'complete',
          replay: {
            status: 'replay',
            protocol: input.outcome.protocol,
            suggestion: input.outcome.suggestion,
            execution: input.outcome.execution,
          },
        });
      } else {
        followupReceipts.set(key, {
          fingerprint: input.fingerprint,
          disposition: input.outcome.kind === 'recovery-required' ? 'recovery-required' : 'failed',
        });
      }
      return { status: 'settled' };
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init);
      providerBodies.push(JSON.parse(await request.text()) as Record<string, unknown>);
      return Response.json(
        syntheticBody(gatewayProviderOf(request.url), JSON.stringify(nextProviderPayload), {
          model: 'gemini-4-served-001',
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearInvocation();
});

describe('6.0 /api/studies/[id]/ask and /api/studies/[id]/followup routes', () => {
  it('refuses unauthenticated, service-token and unconfigured sign-in requests before readiness or storage', async () => {
    // Missing GEMINI_API_KEY makes the installation AI-unready; auth still runs first and returns 401/403/503.
    installEnv({ GEMINI_API_KEY: undefined });

    actorOutcome = { status: 'unauthenticated' };
    const unauthGet = await askGET(new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`), params());
    expect(unauthGet.status).toBe(401);
    expect(await unauthGet.json()).toEqual({ status: 'signed-out', error: 'Unauthorized' });

    const unauthAsk = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_0123456789abcdef' },
        body: JSON.stringify({ question: 'What happened?' }),
      }),
      params(),
    );
    expect(unauthAsk.status).toBe(401);
    expect(await unauthAsk.json()).toEqual({ status: 'signed-out', error: 'Unauthorized' });

    const unauthFollowup = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(unauthFollowup.status).toBe(401);
    expect(await unauthFollowup.json()).toEqual({ status: 'signed-out', error: 'Unauthorized' });

    actorOutcome = { status: 'service-token' };
    const serviceRes = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(serviceRes.status).toBe(403);
    expect(await serviceRes.json()).toEqual({ status: 'forbidden', error: 'Forbidden' });

    actorOutcome = { status: 'sign-in-not-configured' };
    const unconfiguredRes = await askGET(new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`), params());
    expect(unconfiguredRes.status).toBe(503);
    expect(await unconfiguredRes.json()).toEqual({ status: 'unavailable', retryable: false });

    expect(workspace.calls).toEqual([]);
    expect(providerBodies).toHaveLength(0);
  });

  it('serves GET /ask (paging >25 answers) to Can read even when AI keys are missing, and refuses POST /ask & /followup with 403 before budget or provider', async () => {
    const allAnswers = Array.from({ length: 30 }, (_, idx) => makeStoredAnswer(idx + 1));
    scriptStudyRole('read');
    workspace.handlers.listExplorations = (input) => {
      const cursor = input.cursor as string | undefined;
      if (!cursor) {
        const page = allAnswers.slice(0, 25);
        const last = page[page.length - 1];
        return { status: 'ok', answers: page, nextCursor: `${last.createdAt}:${last.id}` };
      }
      return { status: 'ok', answers: allAnswers.slice(25), nextCursor: null };
    };

    // Even when GEMINI_API_KEY is unset, GET /ask succeeds for a reader without DEPLOYMENT_NOT_READY.
    installEnv({ GEMINI_API_KEY: undefined });
    const getRes = await askGET(new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`), params());
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as { answers: ExplorationAnswer[] };
    expect(getJson.answers).toHaveLength(30);
    expect(workspace.inputs('listExplorations')).toHaveLength(2);

    // Restore ready env so POST reaches role authorization, and verify 403 happens before budget or provider.
    installEnv();
    workspace.calls.length = 0;

    const postAsk = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_0123456789abcdef' },
        body: JSON.stringify({ question: 'How do teams prioritize?' }),
      }),
      params(),
    );
    expect(postAsk.status).toBe(403);

    const postFollowup = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(postFollowup.status).toBe(403);

    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(providerBodies).toHaveLength(0);
  });

  it('allows Can edit on POST /followup and POST /ask with zero 5.x cookies, paging listInterviews and charging salted person budgets', async () => {
    scriptStudyRole('write');
    scriptMethod(workspace, 'listCrossCaseReadings', () => ({
      status: 'cross-case-readings',
      readings: [
        {
          reading: {
            id: 'cc-1',
            studyId: STUDY_ID,
            runId: 'run-cc-1',
            patterns: [
              {
                id: 'pat-1',
                heading: 'Quiet triage',
                centralIdea: 'People drop low-visibility administrative tasks first.',
                supporting: ['p-1'],
                challenging: ['p-2'],
              },
            ],
            divergences: [],
            limitations: ['Small cohort.'],
          },
          sources: [{ interviewId: 'interview-1', passageIds: ['p-1'] }],
          passages: [
            { id: 'p-1', interviewId: 'interview-1', text: 'I quietly skip status spreadsheets.', code: null },
            { id: 'p-2', interviewId: 'interview-2', text: 'My manager checks the tracker daily.', code: null },
          ],
          specRevision: 2,
          execution: { release: '6.0.0', model: 'gemini-4-cross-case', routedProvider: null },
          completedAt: 1_790_000_050_000,
          deletedInterviews: 0,
        },
      ],
      runs: [],
      decisions: [],
      people: [personFor(ADA)],
    }));

    nextProviderPayload = {
      name: 'Follow-up: Quiet triage',
      researchQuestion: 'When does quiet triage break down across shared teams?',
      coreQuestions: [
        'Tell me about the last task you dropped without announcing it.',
        'Who noticed first when something stayed undone?',
      ],
    };

    const followupRes = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_followup_0123456789' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(followupRes.status).toBe(200);
    const followupBody = (await followupRes.json()) as {
      protocol: { parentStudyId?: string; name: string };
      execution: { release: string; model: string | null };
    };
    expect(followupBody.protocol.parentStudyId).toBe(STUDY_ID);
    expect(followupBody.protocol.name).toBe('Follow-up: Quiet triage');
    expect(followupBody.execution).toEqual({
      release: RELEASE,
      model: 'gemini-4-served-001',
      routedProvider: null,
    });
    expect(providerBodies).toHaveLength(1);
    expect(providerBodies[0].model).toBe('gemini-4-cross-case');
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([
      {
        operation: 'followup',
        counters: expectedBudgetCounters('followup', ADA.email),
        now: expect.any(Number),
      },
    ]);

    // Replaying the same Idempotency-Key replays the cached follow-up draft with zero extra budget or provider calls!
    const followupReplayRes = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_followup_0123456789' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(followupReplayRes.status).toBe(200);
    expect(await followupReplayRes.json()).toMatchObject({
      protocol: { name: 'Follow-up: Quiet triage' },
    });
    expect(providerBodies).toHaveLength(1);
    expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(1);

    // Now test POST /ask paging listInterviews across continuation cursors and charging exploration budget.
    workspace.calls.length = 0;
    providerBodies = [];
    const items = [
      {
        id: 'interview-1',
        studyId: STUDY_ID,
        number: 1,
        ended: { sessionDigest: '1'.repeat(64), how: 'finished' as const, at: 1_790_000_010_000 },
        completedAt: 1_790_000_010_000,
      },
      {
        id: 'interview-2',
        studyId: STUDY_ID,
        number: 2,
        ended: { sessionDigest: '2'.repeat(64), how: 'finished' as const, at: 1_790_000_020_000 },
        completedAt: 1_790_000_020_000,
      },
    ];
    scriptPages(workspace, 'listInterviews', items, 1);
    scriptMethod(workspace, 'readInterview', ({ number }) => ({
      status: 'found',
      interview: items[number - 1],
      transcript: {
        kind: 'turns',
        revision: 2,
        language: 'en',
        turns: [
          {
            seq: 1,
            at: 1_790_000_001_000,
            role: 'interviewer',
            text: 'How do you decide what to set aside?',
            covered: [],
            revisit: [],
            profile: [],
            concludes: false,
            execution: { release: '6.0.0', model: 'gemini-4-carbon', routedProvider: null },
          },
          {
            seq: 2,
            at: 1_790_000_002_000,
            role: 'participant',
            text: number === 1 ? 'I drop status sheets first.' : 'I renegotiate deadlines with my lead.',
            messageId: `msg-${number}`,
          },
        ],
      },
    }));

    const storedAnswers = new Map<string, ExplorationAnswer>();
    workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
    workspace.handlers.reserveExploration = (raw) => {
      const input = raw as unknown as ExplorationReservation;
      const copy = structuredClone(input.answer);
      storedAnswers.set(copy.id, copy);
      return { status: 'created', answer: copy };
    };
    workspace.handlers.completeExploration = (raw) => {
      const input = raw as unknown as CompleteExplorationInput;
      const base = storedAnswers.get(input.answerId)!;
      const saved: ExplorationAnswer = {
        ...base,
        updatedAt: input.now,
        status: 'complete',
        result: input.result,
        execution: input.execution,
      };
      storedAnswers.set(saved.id, saved);
      return { status: 'saved', answer: saved };
    };

    nextProviderPayload = {
      answer: 'Participants split between silent triage and explicit renegotiation.',
      findings: [
        {
          heading: 'Silent vs negotiated',
          interpretation: 'Both interviews describe distinct strategies.',
          supporting: [{ interviewIndex: 1, turnIndex: 2, quote: 'I drop status sheets first.' }],
          challenging: [{ interviewIndex: 2, turnIndex: 2, quote: 'I renegotiate deadlines with my lead.' }],
          uncertain: [],
        },
      ],
      limitations: ['Two interviews only.'],
    };

    const askRes = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_ask_0123456789abcdef' },
        body: JSON.stringify({ question: 'How do people handle overload across interviews?' }),
      }),
      params(),
    );
    expect(askRes.status).toBe(200);
    const askJson = (await askRes.json()) as { answer: ExplorationAnswer };
    expect(askJson.answer.status).toBe('complete');
    expect(askJson.answer.scope.selectedCount).toBe(2);
    expect(askJson.answer.result?.findings[0].supporting[0].interviewId).toBe('interview-1');
    expect(askJson.answer.result?.findings[0].challenging[0].interviewId).toBe('interview-2');
    expect(workspace.inputs('listInterviews').map((c) => c.cursor)).toEqual([undefined, '1']);
    expect(providerBodies).toHaveLength(1);
    expect(providerBodies[0].model).toBe('gemini-4-explore');
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([
      {
        operation: 'exploration',
        counters: expectedBudgetCounters('exploration', ADA.email),
        now: expect.any(Number),
      },
    ]);

    // Save-only PUT /ask persists an unsaved completed answer without calling the provider or charging the budget.
    const pendingId = '01960000-0000-4000-8000-000000000099';
    const unsavedCompleted: ExplorationAnswer = {
      ...askJson.answer,
      id: pendingId,
    };
    storedAnswers.set(pendingId, {
      ...unsavedCompleted,
      status: 'running',
      result: undefined,
      execution: undefined,
    });
    const saveOnlyRes = await askPUT(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answer: unsavedCompleted }),
      }),
      params(),
    );
    expect(saveOnlyRes.status).toBe(200);
    expect(await saveOnlyRes.json()).toMatchObject({
      answer: { id: pendingId, status: 'complete' },
    });
    expect(providerBodies).toHaveLength(1);
    expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(1);
  });

  it('returns 429 with Retry-After when the person or workspace AI budget is exhausted, without calling the provider', async () => {
    scriptStudyRole('write');
    workspace.handlers.admitResearcherAiRequest = () => ({
      status: 'limited',
      scope: 'session',
      retryAfterSeconds: 42,
    });

    scriptMethod(workspace, 'listCrossCaseReadings', () => ({
      status: 'cross-case-readings',
      readings: [
        {
          reading: {
            id: 'cc-1',
            studyId: STUDY_ID,
            runId: 'run-cc-1',
            patterns: [{ id: 'pat-1', heading: 'H', centralIdea: 'C', supporting: [], challenging: [] }],
            divergences: [],
            limitations: [],
          },
          sources: [{ interviewId: 'interview-1', passageIds: [] }],
          passages: [],
          specRevision: 2,
          execution: null,
          completedAt: 1_790_000_050_000,
          deletedInterviews: 0,
        },
      ],
      runs: [],
      decisions: [],
      people: [personFor(ADA)],
    }));

    const followupRes = await followupPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_followup_limited_01' },
        body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
      }),
      params(),
    );
    expect(followupRes.status).toBe(429);
    expect(followupRes.headers.get('retry-after')).toBe('42');
    expect(await followupRes.json()).toMatchObject({ retryAfterSeconds: 42 });

    // Also verify POST /ask returns 429 with Retry-After and fails the reserved answer without calling the provider.
    const item = {
      id: 'interview-1',
      studyId: STUDY_ID,
      number: 1,
      ended: { sessionDigest: '1'.repeat(64), how: 'finished' as const, at: 1_790_000_010_000 },
      completedAt: 1_790_000_010_000,
    };
    scriptMethod(workspace, 'listInterviews', () => ({ status: 'interviews', interviews: [item] }));
    scriptMethod(workspace, 'readInterview', () => ({
      status: 'found',
      interview: item,
      transcript: {
        kind: 'turns',
        revision: 2,
        language: 'en',
        turns: [
          {
            seq: 1,
            at: 1_790_000_001_000,
            role: 'interviewer',
            text: 'What happened?',
            covered: [],
            revisit: [],
            profile: [],
            concludes: false,
            execution: { release: '6.0.0', model: 'gemini-4-carbon', routedProvider: null },
          },
          { seq: 2, at: 1_790_000_002_000, role: 'participant', text: 'I set it aside.', messageId: 'msg-1' },
        ],
      },
    }));
    const storedAnswers = new Map<string, ExplorationAnswer>();
    let failedInput: FailExplorationInput | null = null;
    workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
    workspace.handlers.reserveExploration = (raw) => {
      const input = raw as unknown as ExplorationReservation;
      const copy = structuredClone(input.answer);
      storedAnswers.set(copy.id, copy);
      return { status: 'created', answer: copy };
    };
    workspace.handlers.failExploration = (raw) => {
      const input = raw as unknown as FailExplorationInput;
      failedInput = input;
      const base = storedAnswers.get(input.answerId)!;
      return {
        status: 'saved',
        answer: { ...base, updatedAt: input.now, status: input.status, failureKind: input.failureKind },
      };
    };

    const askRes = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_limited_0123456789' },
        body: JSON.stringify({ question: 'Why was it set aside?' }),
      }),
      params(),
    );
    expect(askRes.status).toBe(429);
    expect(askRes.headers.get('retry-after')).toBe('42');
    expect(failedInput).toMatchObject({ status: 'failed', failureKind: 'budget-limited' });
    expect(providerBodies).toHaveLength(0);
  });
});
