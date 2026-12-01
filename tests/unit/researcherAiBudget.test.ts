// @vitest-environment node
// Researcher AI budget: the policy, the person and workspace subjects handed
// to the workspace store, and the HTTP responses for limited and unavailable
// admissions.

import { describe, expect, it } from 'vitest';
import {
  personAiCounters,
  researcherAiLimitedResponse,
  researcherAiUnavailableResponse,
  RESEARCHER_AI_POLICY,
} from '@/lib/researcherAiBudget';
import type { ResearcherAiOperation } from '@/lib/storage/types';

const OPERATIONS = Object.keys(RESEARCHER_AI_POLICY) as ResearcherAiOperation[];

describe('RESEARCHER_AI_POLICY', () => {
  it('gives every operation a per-person and a workspace scope and no network scope', () => {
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

describe('personAiCounters and HTTP responses', () => {
  it('keys the personal window by digested email and operation, never raw email, and shares the workspace scope across people', async () => {
    const [adaAggregate, workspaceAggregate] = await personAiCounters('ada@example.test', 'aggregate');
    const [again] = await personAiCounters('ada@example.test', 'aggregate');
    const [benAggregate, benWorkspace] = await personAiCounters('ben@example.test', 'aggregate');
    const [adaFollowup, workspaceFollowup] = await personAiCounters('ada@example.test', 'followup');

    expect(adaAggregate).toEqual({
      key: expect.stringMatching(/^researcher-ai:aggregate:person:3600:[a-f0-9]{64}$/),
      maximum: 20,
      windowSeconds: 3_600,
    });
    expect(workspaceAggregate).toEqual({
      key: 'researcher-ai:aggregate:researcher:86400:workspace',
      maximum: 100,
      windowSeconds: 86_400,
    });
    expect(JSON.stringify([adaAggregate, benAggregate])).not.toContain('example.test');
    expect(again.key).toBe(adaAggregate.key);
    expect(benAggregate.key).not.toBe(adaAggregate.key);
    expect(benWorkspace.key).toBe(workspaceAggregate.key);
    expect(adaFollowup.key).not.toBe(adaAggregate.key);
    expect(workspaceFollowup.key).not.toBe(workspaceAggregate.key);
  });

  it('answers limited admissions with 429 + Retry-After and unavailable ones with 503', async () => {
    const limited = researcherAiLimitedResponse(3_539.2);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('3540');
    expect(limited.headers.get('Cache-Control')).toBe('no-store');
    await expect(limited.json()).resolves.toEqual({
      error: 'Too many AI requests from this workspace. Please wait before trying again.',
      retryable: true,
    });

    const unavailable = researcherAiUnavailableResponse();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('Cache-Control')).toBe('no-store');
    await expect(unavailable.json()).resolves.toEqual({
      error: 'Unable to verify AI request limits. Please try again later.',
      retryable: true,
    });
  });
});
