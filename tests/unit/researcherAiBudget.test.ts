// @vitest-environment node
// Researcher AI budget: the policy, the session and workspace subjects
// handed to the workspace store, and the HTTP mapping of each admission
// outcome. The store here only records the request and answers a scripted
// outcome; the Durable Object's own windows are tested against real SQLite
// in tests/workers/researcherAi.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import {
  researcherAiBudgetResponse,
  researcherAiCounters,
  RESEARCHER_AI_POLICY,
} from '@/lib/researcherAiBudget';
import type { AdmissionOutcome, ResearcherAiCounter, ResearcherAiOperation } from '@/lib/storage/types';

const ROUTE = '/api/synthesis/aggregate';
const T0 = Date.UTC(2026, 8, 25, 12, 0, 0);
const OPERATIONS = Object.keys(RESEARCHER_AI_POLICY) as ResearcherAiOperation[];

async function sessionRequest(): Promise<Request> {
  const token = await createSessionToken();
  return new Request(`http://localhost${ROUTE}`, {
    method: 'POST',
    headers: { Cookie: `theme=dark; ${SESSION_COOKIE_NAME}=${token}` },
  });
}

type Admission = { operation: ResearcherAiOperation; counters: ResearcherAiCounter[]; now: number };

function storeAnswering(outcome: AdmissionOutcome = { status: 'admitted' }) {
  const admitResearcherAiRequest = vi.fn(async (_input: Admission): Promise<AdmissionOutcome> => outcome);
  return { admitResearcherAiRequest };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  vi.stubEnv('SESSION_SECRET', 'synthetic-session-secret-0123456789abcdefgh');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('RESEARCHER_AI_POLICY', () => {
  it('gives every operation a session and a workspace scope and no network scope', () => {
    expect([...OPERATIONS].sort()).toEqual([
      'aggregate', 'analysis', 'exploration', 'followup', 'greeting', 'interview', 'synthesis', 'transcribe',
    ]);
    for (const operation of OPERATIONS) {
      const policy = RESEARCHER_AI_POLICY[operation];
      expect(Object.keys(policy).sort()).toEqual(['researcher', 'session']);
      expect(policy.session.maximum).toBeLessThanOrEqual(policy.researcher.maximum);
      expect(policy.session.windowSeconds).toBeLessThanOrEqual(policy.researcher.windowSeconds);
    }
  });
});

describe('researcherAiBudgetResponse', () => {
  it('charges a digested session scope and the workspace scope once, never the raw session token', async () => {
    const request = await sessionRequest();
    const token = request.headers.get('cookie')!.split(`${SESSION_COOKIE_NAME}=`)[1];
    const store = storeAnswering();

    expect(await researcherAiBudgetResponse(request, 'aggregate', store, ROUTE)).toBeNull();

    expect(store.admitResearcherAiRequest).toHaveBeenCalledExactlyOnceWith({
      operation: 'aggregate',
      counters: [
        { key: expect.stringMatching(/^researcher-ai:aggregate:session:3600:[a-f0-9]{64}$/), maximum: 20, windowSeconds: 3_600 },
        { key: 'researcher-ai:aggregate:researcher:86400:workspace', maximum: 100, windowSeconds: 86_400 },
      ],
      now: T0,
    });
    expect(JSON.stringify(store.admitResearcherAiRequest.mock.calls)).not.toContain(token);
  });

  it('keys the session scope by sign-in and operation, and shares the workspace scope across sign-ins', async () => {
    const first = await sessionRequest();
    vi.setSystemTime(T0 + 1_000); // a later iat signs a new session token
    const second = await sessionRequest();

    const [firstSession, firstWorkspace] = (await researcherAiCounters(first, 'aggregate'))!;
    const [again] = (await researcherAiCounters(first.clone(), 'aggregate'))!;
    const [secondSession, secondWorkspace] = (await researcherAiCounters(second, 'aggregate'))!;
    const [followupSession, followupWorkspace] = (await researcherAiCounters(first.clone(), 'followup'))!;

    expect(again.key).toBe(firstSession.key);
    expect(secondSession.key).not.toBe(firstSession.key);
    // A new sign-in does not reset the workspace budget.
    expect(secondWorkspace.key).toBe(firstWorkspace.key);
    // Other operations keep their own budgets.
    expect(followupSession.key).not.toBe(firstSession.key);
    expect(followupWorkspace.key).not.toBe(firstWorkspace.key);
  });

  it('answers a limited admission with 429 and Retry-After', async () => {
    const limited = await researcherAiBudgetResponse(
      await sessionRequest(),
      'synthesis',
      storeAnswering({ status: 'limited', rejectedIndex: 0, retryAfterSeconds: 3_540 }),
      ROUTE,
    );

    expect(limited?.status).toBe(429);
    expect(limited?.headers.get('Retry-After')).toBe('3540');
    expect(limited?.headers.get('Cache-Control')).toBe('no-store');
    await expect(limited?.json()).resolves.toEqual({
      error: 'Too many AI requests from this workspace. Please wait before trying again.',
      retryable: true,
    });
  });

  it.each([
    ['no cookie', () => new Request(`http://localhost${ROUTE}`)],
    ['a forged session cookie', () => new Request(`http://localhost${ROUTE}`, { headers: { Cookie: `${SESSION_COOKIE_NAME}=forged` } })],
  ])('fails closed with 503 and charges nothing for %s', async (_label, request) => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const store = storeAnswering();

    const response = await researcherAiBudgetResponse(request(), 'analysis', store, ROUTE);

    expect(response?.status).toBe(503);
    await expect(response?.json()).resolves.toEqual({
      error: 'Unable to verify AI request limits. Please try again later.',
      retryable: true,
    });
    expect(store.admitResearcherAiRequest).not.toHaveBeenCalled();
    expect(logSpy.mock.calls.flat().join('\n')).toContain('identity-missing');
  });

  it('fails closed with 503 when the store is unavailable or throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unavailable = storeAnswering({ status: 'unavailable' });
    expect((await researcherAiBudgetResponse(await sessionRequest(), 'interview', unavailable, ROUTE))?.status).toBe(503);

    const throwing = { admitResearcherAiRequest: vi.fn(async (): Promise<AdmissionOutcome> => { throw new Error('boom'); }) };
    expect((await researcherAiBudgetResponse(await sessionRequest(), 'interview', throwing, ROUTE))?.status).toBe(503);
  });

  it('maps a held workspace to the held-workspace response', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await researcherAiBudgetResponse(
      await sessionRequest(), 'followup', storeAnswering({ status: 'held', reason: 'maintenance' }), ROUTE,
    );

    expect(response?.status).toBe(503);
    await expect(response?.json()).resolves.toMatchObject({ reason: 'maintenance', retryable: true });
  });
});
