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
import { researcherRouteGuards } from './helpers/researcherRouteGuards';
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
      () => ({ status: 'person', actor: ADA }),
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
      const input = raw.input as ReserveFollowupDraftInput;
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
      const input = raw.input as SettleFollowupDraftInput;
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
  for (const [method, endpoint, route, body, policy] of [
    ['GET', 'ask', askGET, undefined, 'read'],
    ['POST', 'ask', askPOST, { question: 'What happened?' }, 'open-only'],
    ['PUT', 'ask', askPUT, { answer: {} }, 'open-only'],
    ['POST', 'followup', followupPOST, { crossCaseId: 'cc-1', patternId: 'pat-1' }, 'also-draining'],
  ] as const) {
    researcherRouteGuards(`${method} /${endpoint}`, () => route(new Request(`${ORIGIN}/api/studies/${STUDY_ID}/${endpoint}`, {
      method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_0123456789abcdef' },
      body: JSON.stringify(body),
    }), params()), workspace, policy);
  }

  it('serves GET /ask (paging >25 answers) to Can read even when AI keys are missing, and refuses POST /ask & /followup with 403 before budget or provider', async () => {
    const allAnswers = Array.from({ length: 30 }, (_, idx) => makeStoredAnswer(idx + 1));
    scriptStudyRole('read');
    workspace.handlers.listExplorations = (input) => {
      const { cursor } = input.input as { cursor?: string };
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

    workspace.handlers.settleFollowupDraft = () => ({ status: 'unavailable' });
    const unsettled = await followupPOST(new Request(`${ORIGIN}/api/studies/${STUDY_ID}/followup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_followup_unsettled' },
      body: JSON.stringify({ crossCaseId: 'cc-1', patternId: 'pat-1' }),
    }), params());
    expect(unsettled.status).toBe(503);
    expect(providerBodies).toHaveLength(2);
    expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(2);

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
      people: [],
    }));

    const storedAnswers = new Map<string, ExplorationAnswer>();
    workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
    workspace.handlers.reserveExploration = (raw) => {
      const input = raw.input as ExplorationReservation;
      const copy = structuredClone(input.answer);
      storedAnswers.set(copy.id, copy);
      return { status: 'created', answer: copy };
    };
    let savingAvailable = false;
    workspace.handlers.completeExploration = (raw) => {
      if (!savingAvailable) return { status: 'unavailable' };
      const input = raw.input as CompleteExplorationInput;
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
    const askJson = (await askRes.json()) as { answer: ExplorationAnswer; saveReceipt: string; unsaved: boolean };
    expect(askJson.unsaved).toBe(true);
    expect(askJson.saveReceipt).toMatch(/^[a-f0-9]{64}$/);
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
    savingAvailable = true;
    const saveOnly = (answer: ExplorationAnswer, saveReceipt?: string) => askPUT(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer, saveReceipt }),
      }), params());
    const { answer, saveReceipt } = askJson;
    expect((await saveOnly(answer)).status).toBe(400);
    expect((await saveOnly(answer, '0'.repeat(64))).status).toBe(400);
    expect((await saveOnly({ ...answer, result: { ...answer.result!, answer: 'Different words' } }, saveReceipt)).status).toBe(400);
    expect((await saveOnly({ ...answer, execution: { ...answer.execution!, model: 'another-model' } }, saveReceipt)).status).toBe(400);
    expect(workspace.inputs('completeExploration')).toHaveLength(1);
    const saveOnlyRes = await saveOnly(answer, saveReceipt);
    expect(saveOnlyRes.status).toBe(200);
    expect(await saveOnlyRes.json()).toMatchObject({ answer: { id: answer.id, status: 'complete' } });
    expect(providerBodies).toHaveLength(1);
    expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(1);
  });

  it('refuses POST /ask that names an interview it cannot read or cannot find, before any reservation, budget or provider call', async () => {
    scriptStudyRole('write');
    const calls: string[] = [];
    workspace.handlers.admitResearcherAiRequest = () => { calls.push('budget'); return { status: 'admitted' }; };
    workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
    workspace.handlers.reserveExploration = () => { calls.push('reserve'); return { status: 'unavailable' }; };
    const item = (number: number) => ({
      id: `interview-${number}`,
      studyId: STUDY_ID,
      number,
      ended: { sessionDigest: String(number).repeat(64), how: 'finished' as const, at: 1_790_000_010_000 },
      completedAt: 1_790_000_010_000,
    });
    scriptMethod(workspace, 'listInterviews', () => ({ status: 'interviews', interviews: [item(1), item(2), item(3)] }));
    scriptMethod(workspace, 'readInterview', ({ number }) => ({
      status: 'found',
      interview: item(number as number),
      transcript: number === 2
        ? { kind: 'unreadable' }
        : {
            kind: 'turns',
            revision: 2,
            language: 'en',
            turns: [{ seq: 1, at: 1_790_000_002_000, role: 'participant', text: 'I set it aside.', messageId: `msg-${number}` }],
          },
      people: [],
    }));

    const res = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_unreadable_0123456' },
        body: JSON.stringify({ question: 'Why was it set aside?', interviewIds: ['interview-1', 'interview-2', 'interview-3'] }),
      }),
      params(),
    );
    expect(res.status).toBe(422);
    const body = await res.json() as { error: string; unreadable: number[] };
    expect(body.unreadable).toEqual([2]);
    expect(body.error).toMatch(/Interview 2 can.t be read/);

    // A chosen interview that does not exist is refused the same way, not dropped.
    const missing = await askPOST(
      new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem_missing_0123456789' },
        body: JSON.stringify({ question: 'Why was it set aside?', interviewIds: ['interview-1', 'interview-9'] }),
      }),
      params(),
    );
    expect(missing.status).toBe(404);
    expect(calls).toEqual([]);
    expect(providerBodies).toHaveLength(0);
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
      people: [],
    }));
    const storedAnswers = new Map<string, ExplorationAnswer>();
    let failedInput: FailExplorationInput | null = null;
    workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
    workspace.handlers.reserveExploration = (raw) => {
      const input = raw.input as ExplorationReservation;
      const copy = structuredClone(input.answer);
      storedAnswers.set(copy.id, copy);
      return { status: 'created', answer: copy };
    };
    workspace.handlers.failExploration = (raw) => {
      const input = raw.input as FailExplorationInput;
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

  describe('POST /ask with chosen interviews and comparison groups', () => {
    // Numbered 11 to 13: an interview's study number is never its place among the interviews asked about.
    const kept = ['a', 'b', 'c'].map((letter, index) => ({
      id: `interview-${letter}`,
      studyId: STUDY_ID,
      number: 11 + index,
      ended: { sessionDigest: String(index + 1).repeat(64), how: 'finished' as const, at: 1_790_000_010_000 },
      completedAt: 1_790_000_010_000,
    }));
    let reservations: ExplorationReservation[] = [];

    function ask(body: unknown, key = 'idem_groups_0123456789ab') {
      return askPOST(
        new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify(body),
        }),
        params(),
      );
    }

    /** The source JSON the provider was sent, wherever its request shape holds it. */
    function promptSent(body: unknown): { comparisonGroups?: unknown; interviewRecords: Array<Record<string, unknown>> } {
      const found: string[] = [];
      const walk = (value: unknown) => {
        if (typeof value === 'string' && value.includes('"interviewRecords"')) found.push(value);
        else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk);
      };
      walk(body);
      expect(found).toHaveLength(1);
      return JSON.parse(found[0]);
    }

    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

    beforeEach(() => {
      reservations = [];
      scriptStudyRole('write');
      scriptMethod(workspace, 'listInterviews', () => ({ status: 'interviews', interviews: kept }));
      scriptMethod(workspace, 'readInterview', ({ number }) => ({
        status: 'found',
        interview: kept[number - 11],
        transcript: {
          kind: 'turns',
          revision: 2,
          language: 'en',
          turns: [{ seq: 1, at: 1_790_000_002_000, role: 'participant', text: `Words of interview ${number}.`, messageId: `msg-${number}` }],
        },
        people: [],
      }));
      workspace.handlers.lookupExploration = () => ({ status: 'not-found' });
      workspace.handlers.reserveExploration = (raw) => {
        const input = structuredClone(raw.input as ExplorationReservation);
        reservations.push(input);
        return { status: 'created', answer: input.answer };
      };
      workspace.handlers.reserveExplorationV8 = workspace.handlers.reserveExploration;
      workspace.handlers.completeExploration = () => ({ status: 'unavailable' });
      nextProviderPayload = { answer: 'The groups differ.', findings: [], limitations: [] };
    });

    it('refuses a malformed list of interviews or groups with 400 instead of asking about every interview', async () => {
      const two = ['interview-a', 'interview-b'];
      const group = (id: string, interviewIds: unknown) => ({ id, label: `Group ${id}`, interviewIds });
      for (const body of [
        { interviewIds: 'interview-a' },
        { interviewIds: { 0: 'interview-a' } },
        { interviewIds: ['interview-a', 7] },
        { interviewIds: null },
        { interviewIds: two, groups: 'origin' },
        { interviewIds: two, groups: null },
        { interviewIds: two, groups: [group('one', two)] },
        { interviewIds: two, groups: [group('one', ['interview-a']), group('one', ['interview-b'])] },
        { interviewIds: two, groups: [group('one', ['interview-a']), group('two', ['interview-a'])] },
        { interviewIds: two, groups: [group('one', ['interview-a']), group('two', ['interview-c'])] },
        { interviewIds: [...two, 'interview-c'], groups: [group('one', ['interview-a']), group('two', ['interview-b'])] },
        { interviewIds: two, groups: [group('one', ['interview-a']), { id: 'two', label: '  ', interviewIds: ['interview-b'] }] },
        { parentAnswerId: 7 },
      ]) {
        const response = await ask({ question: 'What differs?', ...body });
        expect([JSON.stringify(body), response.status]).toEqual([JSON.stringify(body), 400]);
      }
      // Refused where the body is read: the study, its interviews, the budget and the provider were never reached.
      expect(workspace.methods().filter((method) => method !== 'readiness')).toEqual([]);
      expect(providerBodies).toHaveLength(0);

      // Asked of every interview, groups that leave one out are refused once the study's interviews are known.
      const partial = await ask({ question: 'What differs?', groups: [group('one', ['interview-a']), group('two', ['interview-b'])] });
      expect(partial.status).toBe(400);
      expect(reservations).toHaveLength(0);
      expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
      expect(providerBodies).toHaveLength(0);
    });

    it('reads a body naming 100 long interview ids twice and a 2,000-character question, and refuses one past 64 KiB', async () => {
      const ids = Array.from({ length: 100 }, (_, index) => `session-${index.toString(16).padStart(64, '0')}`);
      const body = {
        question: '汉'.repeat(2_000),
        interviewIds: ids,
        groups: [
          { id: 'before-3', label: 'Before version 3', interviewIds: ids.slice(0, 50) },
          { id: 'from-3', label: 'From version 3', interviewIds: ids.slice(50) },
        ],
      };
      expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(16_384);
      // Read and understood: the study simply holds none of these interviews.
      expect((await ask(body)).status).toBe(404);

      const over = await ask({ ...body, padding: 'x'.repeat(65_536) });
      expect(over.status).toBe(413);
    });

    it('sends groups by place among the interviews asked about, stores them with the answer, and tells a grouped question from an ungrouped one', async () => {
      const question = 'Where do the two groups differ?';
      const groups = [
        { id: 'conducted', label: ' Conducted here ', interviewIds: ['interview-c'] },
        { id: 'imported', label: 'Imported', interviewIds: ['interview-b'] },
      ];
      const grouped = await ask({ question, interviewIds: ['interview-c', 'interview-b'], groups });
      expect(grouped.status).toBe(200);

      // Interviews 12 and 13 are the first and second of the two asked about.
      const sent = promptSent(providerBodies[0]);
      expect(sent.comparisonGroups).toEqual([
        { group: 'Conducted here', interviewIndices: [2] },
        { group: 'Imported', interviewIndices: [1] },
      ]);
      expect(sent.interviewRecords.map((entry) => [entry.interviewIndex, entry.comparisonGroup, (entry.turns as Array<{ content: string }>)[0].content]))
        .toEqual([[1, 'Imported', 'Words of interview 12.'], [2, 'Conducted here', 'Words of interview 13.']]);

      const stored = [
        { id: 'conducted', label: 'Conducted here', interviewIds: ['interview-c'] },
        { id: 'imported', label: 'Imported', interviewIds: ['interview-b'] },
      ];
      const answer = reservations[0].answer;
      expect(answer.scope.selection).toEqual({ interviewIds: ['interview-b', 'interview-c'], groups: stored });
      expect(answer.scope.sources.map((source) => source.interviewId)).toEqual(['interview-b', 'interview-c']);

      // The same question without groups keeps the fingerprint it had before groups existed.
      const plain = await ask({ question, interviewIds: ['interview-c', 'interview-b'] }, 'idem_plain_0123456789abc');
      expect(plain.status).toBe(200);
      expect(promptSent(providerBodies[1]).comparisonGroups).toBeUndefined();
      expect(reservations[1].answer.requestFingerprint).toBe(sha256(
        `{"parentAnswerId":null,"question":${JSON.stringify(question)},"selection":{"interviewIds":["interview-b","interview-c"]}}`,
      ));
      // With groups, the digest also reads them, each in its stored form with its keys in order.
      expect(reservations[0].answer.requestFingerprint).toBe(sha256(
        `{"parentAnswerId":null,"question":${JSON.stringify(question)},"selection":{"groups":[`
        + '{"id":"conducted","interviewIds":["interview-c"],"label":"Conducted here"},'
        + '{"id":"imported","interviewIds":["interview-b"],"label":"Imported"}'
        + '],"interviewIds":["interview-b","interview-c"]}}',
      ));

      // Other groups over the same interviews are another question.
      const regrouped = await ask({
        question,
        interviewIds: ['interview-c', 'interview-b'],
        groups: [{ ...groups[0], interviewIds: ['interview-b'] }, { ...groups[1], interviewIds: ['interview-c'] }],
      }, 'idem_regrouped_012345678');
      expect(regrouped.status).toBe(200);
      expect(new Set(reservations.map((entry) => entry.answer.requestFingerprint)).size).toBe(3);

      // The grouped answer came back unsaved: its receipt saves it as it stands, groups and all.
      const unsaved = (await grouped.json()) as { answer: ExplorationAnswer; saveReceipt: string; unsaved: boolean };
      expect(unsaved.unsaved).toBe(true);
      expect(unsaved.answer.scope.selection.groups).toEqual(stored);
      workspace.handlers.completeExploration = (raw) => {
        const input = raw.input as CompleteExplorationInput;
        return { status: 'saved', answer: { ...answer, updatedAt: input.now, status: 'complete', result: input.result, execution: input.execution } };
      };
      const saved = await askPUT(
        new Request(`${ORIGIN}/api/studies/${STUDY_ID}/ask`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answer: unsaved.answer, saveReceipt: unsaved.saveReceipt }),
        }),
        params(),
      );
      expect(saved.status).toBe(200);
      expect(((await saved.json()) as { answer: ExplorationAnswer }).answer.scope.selection.groups).toEqual(stored);
    });

    it('groups every interview of the study when none are named, by the same places', async () => {
      const response = await ask({
        question: 'Where do the groups differ?',
        groups: [
          { id: 'from-3', label: 'From version 3', interviewIds: ['interview-c'] },
          { id: 'before-3', label: 'Before version 3', interviewIds: ['interview-b', 'interview-a'] },
        ],
      });
      expect(response.status).toBe(200);
      expect(promptSent(providerBodies[0]).comparisonGroups).toEqual([
        { group: 'From version 3', interviewIndices: [3] },
        { group: 'Before version 3', interviewIndices: [1, 2] },
      ]);
      expect(reservations[0].answer.scope.selection).toEqual({
        groups: [
          { id: 'from-3', label: 'From version 3', interviewIds: ['interview-c'] },
          { id: 'before-3', label: 'Before version 3', interviewIds: ['interview-a', 'interview-b'] },
        ],
      });

      // Deploy skew: an older object without reserveExplorationV8 refuses grouped reservations with 503 before charging budget or calling the provider.
      delete workspace.handlers.reserveExplorationV8;
      const beforeCalls = providerBodies.length;
      const skew = await ask({
        question: 'Where do the groups differ?',
        groups: [
          { id: 'from-3', label: 'From version 3', interviewIds: ['interview-c'] },
          { id: 'before-3', label: 'Before version 3', interviewIds: ['interview-a', 'interview-b'] },
        ],
      }, 'idem_skew_0123456789abcd');
      expect(skew.status).toBe(503);
      expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(1);
      expect(providerBodies).toHaveLength(beforeCalls);
    });
  });
});
