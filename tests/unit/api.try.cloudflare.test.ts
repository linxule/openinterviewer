// @vitest-environment node
//
// "Try it" (src/app/api/studies/[id]/try/route.ts): a practice turn from an
// unsaved draft. Real configuration, readiness gate, person AI budget, adapter
// and SDK; only the WorkspaceStore object and actor verifier are scripted and
// global fetch is the synthetic provider behind the AI Gateway.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADA,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  ORIGIN,
  personFor,
  revisionBy,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';
import { researcherRouteGuards } from './helpers/researcherRouteGuards';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';

import { POST } from '@/app/api/studies/[id]/try/route';
import { RELEASE } from '@/lib/release';
import { resolveProviderRoute } from '@/lib/providers/endpoint';
import { tryDraft, validateTryDraft } from '@/lib/reading/tryDraft';

const WORKER_ENV = cloudflareEnv();
const URL_PATH = '/api/studies/study-try/try';
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const workspace = scriptedWorkspace();
let providerBodies: Array<Record<string, unknown>> = [];

beforeEach(() => {
  stubEnv(WORKER_ENV);
  installInvocation(
    withActorVerifier(
      { ...WORKER_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
      async () => ({ status: 'person', actor: ADA }),
    ),
    { kind: 'address', address: '203.0.113.40' },
  );
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(workspace, 'readStudy', () => ({ status: 'not-found' }));
  scriptMethod(workspace, 'listProjects', () => ({
    status: 'projects',
    projects: [{
      id: PROJECT_ID,
      name: 'Fieldwork',
      owner: personFor(ADA),
      role: 'owner',
      createdAt: 1,
      updatedAt: 1,
    }],
  }));
  providerBodies = [];
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    providerBodies.push(JSON.parse(await request.text()));
    return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('Pouvez-vous me parler de votre équipe ?'), { model: 'gemini-4-carbon-001' }));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearInvocation();
});

async function tryIt(body: Record<string, unknown>) {
  return POST(new Request(`${ORIGIN}${URL_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

describe('Try it', () => {
  researcherRouteGuards('POST /try', () => tryIt({
    protocol: makeProtocol(), language: 'en', minutesSinceStart: 0, turns: [],
  }), workspace, 'also-draining');

  it('refuses a foreign origin or non-JSON practice request before storage or provider work', async () => {
    const request = (headers: Record<string, string>) => new Request(`${ORIGIN}${URL_PATH}`, { method: 'POST', headers, body: '{}' });
    expect((await POST(request({ origin: 'https://other.example.test', 'content-type': 'application/json' }))).status).toBe(403);
    expect((await POST(request({ 'content-type': 'text/plain' }))).status).toBe(415);
    expect(workspace.inputs('readiness')).toEqual([]);
    expect(providerBodies).toEqual([]);
  });

  it('runs one practice turn from the unsaved draft and stores nothing', async () => {
    const draft = makeProtocol({ instructions: [{ title: '', text: 'A sentence written a moment ago and never saved.' }] });

    const response = await tryIt({ protocol: draft, language: 'fr', minutesSinceStart: 0, turns: [] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      reply: { text: 'Pouvez-vous me parler de votre équipe ?', covered: [], revisit: [], profile: [], concludes: false },
      execution: { release: RELEASE, model: 'gemini-4-carbon-001', routedProvider: null },
    });
    expect(providerBodies).toHaveLength(1);
    expect(providerBodies[0].system_instruction).toContain('A sentence written a moment ago and never saved.');
    expect(workspace.methods()).toEqual(['readiness', 'readStudy', 'listProjects', 'admitResearcherAiRequest']);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([expect.objectContaining({ operation: 'greeting' })]);
  });

  it('sends the practice turns back to the model as the conversation so far', async () => {
    const turns = [
      { role: 'interviewer', text: 'Parlez-moi de votre travail.', covered: [], revisit: [], profile: [] },
      { role: 'participant', text: 'Je suis enseignante.' },
    ];

    const response = await tryIt({ protocol: makeProtocol(), language: 'fr', minutesSinceStart: 2, turns });

    expect(response.status).toBe(200);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([expect.objectContaining({ operation: 'interview' })]);
    expect(providerBodies[0].input).toContain('[1] INTERVIEWER: Parlez-moi de votre travail.\n\n[2] PARTICIPANT: Je suis enseignante.');
  });

  it('refuses a draft validateProtocol refuses, with its problems, before any store or provider call', async () => {
    const protocol = makeProtocol();
    const draft = { ...protocol, guide: [...protocol.guide, protocol.guide[1]] };

    const response = await tryIt({ protocol: draft, language: 'en', minutesSinceStart: 0, turns: [] });

    expect(response.status).toBe(400);
    expect((await response.json()).problems).toEqual([{ kind: 'duplicate-id', path: ['guide', protocol.guide.length, 'id'] }]);
    expect(providerBodies).toHaveLength(0);
    expect(workspace.methods()).toEqual([]);
  });

  it.each([
    ['a language the draft does not offer', { protocol: makeProtocol(), language: 'ja', minutesSinceStart: 0, turns: [] }],
    ['a malformed practice turn', { protocol: makeProtocol(), language: 'en', minutesSinceStart: 0, turns: [{ role: 'interviewer', text: 'Hi' }] }],
  ])('refuses %s before any store or provider call', async (_name, body) => {
    const response = await tryIt(body);

    expect(response.status).toBe(400);
    expect(providerBodies).toHaveLength(0);
    expect(workspace.methods()).toEqual([]);
  });

  it('refuses a reader who cannot edit the study before charging the budget or calling a provider', async () => {
    scriptMethod(workspace, 'readStudy', () => ({
      status: 'found',
      study: {
        id: 'study-try',
        projectId: PROJECT_ID,
        name: 'Field study',
        ground: 'vermilion',
        revision: 1,
        collecting: 'paused',
        interviewCount: 0,
        inProgressCount: 0,
        parentStudyId: null,
        createdAt: 1,
        updatedAt: 1,
      },
      current: revisionBy(ADA, { studyId: 'study-try' }),
      people: [personFor(ADA)],
    }));
    scriptMethod(workspace, 'listProjects', () => ({
      status: 'projects',
      projects: [{
        id: PROJECT_ID,
        name: 'Fieldwork',
        owner: personFor(ADA),
        role: 'read',
        createdAt: 1,
        updatedAt: 1,
      }],
    }));

    const response = await tryIt({ protocol: makeProtocol(), language: 'en', minutesSinceStart: 0, turns: [] });
    expect(response.status).toBe(403);
    expect(providerBodies).toHaveLength(0);
    expect(workspace.methods()).toEqual(['readiness', 'readStudy', 'listProjects']);
  });

  it('returns the exact 429 budget-limited response with Retry-After and charges nothing to the provider', async () => {
    workspace.handlers.admitResearcherAiRequest = () => ({ status: 'limited', retryAfterSeconds: 17 });
    const response = await tryIt({ protocol: makeProtocol(), language: 'en', minutesSinceStart: 0, turns: [] });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('17');
    expect(await response.json()).toEqual({ error: 'Too many AI requests from this workspace. Please wait before trying again.', retryable: true });
    expect(providerBodies).toHaveLength(0);
  });
});

describe('tryDraft shared core', () => {
  it('returns the typed union for provider-unconfigured and validates stimulusEvents and minutes', async () => {
    const parsed = validateTryDraft({ protocol: makeProtocol(), language: 'en', turns: [], minutesSinceStart: 1 });
    if (!parsed.ok) throw new Error('Expected valid draft');
    const outcome = await tryDraft({
      actor: ADA,
      methods: {
        listProjects: async () => ({ status: 'projects', projects: [{
          id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role: 'owner', createdAt: 1, updatedAt: 1,
        }] }),
        readStudy: async () => ({ status: 'not-found' }),
      },
      keys: {},
      chargeBudget: async () => ({ status: 'admitted' }),
      draft: parsed.value,
    });
    expect(outcome).toEqual({ status: 'provider-unconfigured' });

    const protocol = makeProtocol({
      stimulus: { title: 'Proto', task: 'Click', source: { kind: 'url', url: 'https://example.test' } },
    });
    const withEvents = validateTryDraft({
      protocol, language: 'en', turns: [], minutesSinceStart: 0,
      stimulusEvents: [{ atMs: 10, kind: 'ready', label: 'Ready', detail: null }],
    });
    expect(withEvents.ok && withEvents.value.stimulusEvents).toHaveLength(1);
    expect(validateTryDraft({ protocol: makeProtocol(), language: 'en', turns: [], minutesSinceStart: 10_081 }).ok).toBe(false);
  });

  it('aborts the in-flight provider request at its deadlineMs and honours an already-aborted signal', async () => {
    const route = resolveProviderRoute(WORKER_ENV);
    if (!route.ok) throw new Error('Expected route');
    const methods = {
      listProjects: async () => ({ status: 'projects' as const, projects: [{
        id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role: 'owner' as const, createdAt: 1, updatedAt: 1,
      }] }),
      readStudy: async () => ({ status: 'not-found' as const }),
    };
    const draft = (() => {
      const parsed = validateTryDraft({ protocol: makeProtocol(), language: 'en', turns: [], minutesSinceStart: 0 });
      if (!parsed.ok) throw new Error('Expected valid draft');
      return parsed.value;
    })();

    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      signals.push(request.signal);
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      });
    }));
    const outcome = await tryDraft({
      actor: ADA, methods, keys: { geminiApiKey: 'synthetic-key', route: route.route },
      chargeBudget: async () => ({ status: 'admitted' }), draft, deadlineMs: 30,
    });
    expect(outcome).toEqual({ status: 'timeout' });
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);

    signals.length = 0;
    const controller = new AbortController();
    controller.abort();
    expect(await tryDraft({
      actor: ADA, methods, keys: { geminiApiKey: 'synthetic-key', route: route.route },
      chargeBudget: async () => ({ status: 'admitted' }), draft, signal: controller.signal,
    })).toEqual({ status: 'timeout' });
    expect(signals).toHaveLength(0);
  });
});
