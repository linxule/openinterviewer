// @vitest-environment node

// Try it with an ephemeral prototype snapshot: /api/studies/[id]/try and the
// shared tryDraft / validateTryDraft core pass a validated stimulusImage as an
// image on the interviewer model call, and refuse malformed images with 400
// (or `invalid` on the shared core) before budget, store or provider work.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADA,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  ORIGIN,
  personFor,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';
import { POST } from '@/app/api/studies/[id]/try/route';
import { validateTryDraft } from '@/lib/reading/tryDraft';
import { MAX_STIMULUS_IMAGE_BYTES } from '@/lib/stimulus/image';

const WORKER_ENV = cloudflareEnv();
const URL_PATH = '/api/studies/study-try-image/try';
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
const workspace = scriptedWorkspace();
const PNG_DATA = Buffer.from(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 11, 12, 13, 14])).toString('base64');

let providerBodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
  stubEnv(WORKER_ENV);
  installInvocation(
    withActorVerifier(
      { ...WORKER_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
      async () => ({ status: 'person', actor: ADA }),
    ),
    { kind: 'address', address: '203.0.113.60' },
  );
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(workspace, 'readStudy', () => ({ status: 'not-found' }));
  scriptMethod(workspace, 'listProjects', () => ({
    status: 'projects',
    projects: [{
      id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role: 'owner', createdAt: 1, updatedAt: 1,
    }],
  }));
  providerBodies = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    providerBodies.push(JSON.parse(await request.text()));
    return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('What do you see?'), { model: 'served-gemini' }));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearInvocation();
});

function tryIt(body: Record<string, unknown>) {
  return POST(new Request(`${ORIGIN}${URL_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: 'study-try-image' }) });
}

describe('Try it with stimulusImage', () => {
  it('sends a valid stimulusImage as multimodal image context on the practice turn and stores nothing', async () => {
    const protocol = makeProtocol({
      stimulus: { title: 'Proto', task: 'Click', source: { kind: 'url', url: 'https://example.test' } },
    });
    const response = await tryIt({
      protocol,
      language: 'en',
      turns: [{ role: 'participant', text: 'Look at this screen.' }],
      minutesSinceStart: 1,
      stimulusImage: { mediaType: 'image/png', data: `data:image/png;base64,${PNG_DATA}` },
    });

    expect(response.status).toBe(200);
    expect(providerBodies).toHaveLength(1);
    expect(Array.isArray(providerBodies[0].input)).toBe(true);
    const parts = providerBodies[0].input as Array<{ type: string; text?: string; mime_type?: string; data?: string }>;
    expect(parts[1]).toEqual({ type: 'image', mime_type: 'image/png', data: PNG_DATA });
    expect(parts[0].text).toContain('STIMULUS SNAPSHOT');
    expect(parts[0].text).toContain('Look at this screen.');
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([expect.objectContaining({ operation: 'interview' })]);
    expect(workspace.methods()).not.toContain('saveRevision');
    expect(workspace.methods()).not.toContain('beginTurn');
  });

  it('refuses malformed stimulusImage payloads with 400 before budget, store or provider work', async () => {
    const overBytes = new Uint8Array(MAX_STIMULUS_IMAGE_BYTES + 1);
    overBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    for (const bad of [
      { mediaType: 'image/gif', data: PNG_DATA },
      { mediaType: 'image/png', data: 'not-base64' },
      { mediaType: 'image/jpeg', data: PNG_DATA },
      { mediaType: 'image/png', data: Buffer.from(overBytes).toString('base64') },
    ]) {
      const response = await tryIt({
        protocol: makeProtocol(), language: 'en', turns: [], minutesSinceStart: 0, stimulusImage: bad,
      });
      expect(response.status).toBe(400);
    }
    expect(providerBodies).toEqual([]);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(workspace.methods()).toEqual([]);
  });
});

describe('validateTryDraft stimulusImage validation', () => {
  it('returns validated stimulusImage when stimulus is configured, omits it when absent, and returns { status: invalid } on malformed input', () => {
    const withStimulus = makeProtocol({
      stimulus: { title: 'Proto', task: 'Click', source: { kind: 'url', url: 'https://example.test' } },
    });
    const ok = validateTryDraft({
      protocol: withStimulus,
      language: 'en',
      turns: [],
      minutesSinceStart: 0,
      stimulusImage: { mediaType: 'image/png', data: PNG_DATA },
    });
    expect(ok).toEqual({
      ok: true,
      value: expect.objectContaining({ stimulusImage: { mediaType: 'image/png', data: PNG_DATA } }),
    });

    const withoutStimulus = validateTryDraft({
      protocol: makeProtocol(),
      language: 'en',
      turns: [],
      minutesSinceStart: 0,
      stimulusImage: { mediaType: 'image/png', data: PNG_DATA },
    });
    expect(withoutStimulus.ok).toBe(true);
    if (withoutStimulus.ok) {
      expect(withoutStimulus.value.stimulusImage).toBeUndefined();
    }

    const bad = validateTryDraft({
      protocol: makeProtocol(),
      language: 'en',
      turns: [],
      minutesSinceStart: 0,
      stimulusImage: { mediaType: 'image/png', data: 'AAAA' },
    });
    expect(bad).toEqual({
      ok: false,
      outcome: { status: 'invalid', error: 'This request is malformed.', httpStatus: 400 },
    });
  });
});
