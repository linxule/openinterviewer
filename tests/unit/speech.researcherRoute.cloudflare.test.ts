// @vitest-environment node

// POST /api/studies/[id]/speak: researcher practice speech for Try it. Real
// configuration, readiness gate, person AI budget and SDKs over AI Gateway; only
// WorkspaceStore and actor verification are scripted.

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
import { POST } from '@/app/api/studies/[id]/speak/route';

const WORKER_ENV = cloudflareEnv({ OPENAI_API_KEY: 'synthetic-openai-provider-key' });
const STUDY_ID = 'study-speak-researcher';
const URL_PATH = `/api/studies/${STUDY_ID}/speak`;
const PROJECT_ID = '00000000-0000-4000-8000-0000000000a1';
const workspace = scriptedWorkspace();

const MP3 = Uint8Array.from([0x49, 0x44, 0x33, 9, 8, 7, 6]);
let speechRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

beforeEach(() => {
  stubEnv(WORKER_ENV);
  installInvocation(
    withActorVerifier(
      { ...WORKER_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
      async () => ({ status: 'person', actor: ADA }),
    ),
    { kind: 'address', address: '203.0.113.50' },
  );
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(workspace, 'readStudy', () => ({ status: 'not-found' }));
  scriptMethod(workspace, 'listProjects', () => ({
    status: 'projects',
    projects: [{ id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role: 'owner', createdAt: 1, updatedAt: 1 }],
  }));
  speechRequests = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    speechRequests.push({
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body: JSON.parse(await request.text()),
    });
    return Response.json({
      id: 'chatcmpl-speak',
      object: 'chat.completion',
      created: 1,
      model: 'gpt-audio-1.5',
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: 'Bonjour.',
          audio: { id: 'a1', data: Buffer.from(MP3).toString('base64'), expires_at: 100, transcript: 'Bonjour.' },
        },
      }],
    });
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearInvocation();
});

function speakIt(body: unknown) {
  return POST(new Request(`${ORIGIN}${URL_PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: STUDY_ID }) });
}

function savedStudyWithRole(role: 'owner' | 'write' | 'read') {
  scriptMethod(workspace, 'readStudy', () => ({
    status: 'found',
    study: {
      id: STUDY_ID, projectId: PROJECT_ID, name: 'Field study', ground: 'teal', revision: 1,
      collecting: 'open', interviewCount: 0, inProgressCount: 0, parentStudyId: null, createdAt: 1, updatedAt: 1,
    },
    current: revisionBy(ADA, { studyId: STUDY_ID }),
    people: [personFor(ADA)],
  }));
  scriptMethod(workspace, 'listProjects', () => ({
    status: 'projects',
    projects: [{ id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role, createdAt: 1, updatedAt: 1 }],
  }));
}

describe('POST /api/studies/[id]/speak', () => {
  it('synthesizes draft text via preferred OpenAI audio, charges greeting budget, and returns uncached MP3', async () => {
    const response = await speakIt({ text: 'Une question à voix haute.', language: 'fr', provider: 'openai' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/mpeg');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(Array.from(MP3));

    expect(speechRequests).toHaveLength(1);
    expect(speechRequests[0].url).toContain('/openai/chat/completions');
    const body = speechRequests[0].body as {
      model: string;
      store: boolean;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe('gpt-audio-1.5');
    expect(body.store).toBe(false);
    expect(body.messages[0]).toEqual({
      role: 'system',
      content: expect.stringContaining('not a conversational assistant'),
    });
    expect(body.messages[1]).toEqual({ role: 'user', content: '<verbatim>Une question à voix haute.</verbatim>' });
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([
      expect.objectContaining({ operation: 'greeting' }),
    ]);
    expect(workspace.methods()).toEqual(['readiness', 'readStudy', 'listProjects', 'admitResearcherAiRequest']);
  });

  it('defaults to Gemini TTS when no provider is specified and Gemini is configured', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      candidates: [{ content: { role: 'model', parts: [{ inlineData: { mimeType: 'audio/wav', data: Buffer.from(MP3).toString('base64') } }] } }],
    })));
    const response = await speakIt({ text: 'Question par défaut' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual(Array.from(MP3));
  });

  it('allows an editor to speak an unsaved new draft study on a project they can write', async () => {
    const response = await speakIt({ text: 'Draft greeting', provider: 'openai' });
    expect(response.status).toBe(200);
    expect(workspace.inputs('readStudy')).toEqual([expect.objectContaining({ studyId: STUDY_ID })]);
    expect(workspace.inputs('admitResearcherAiRequest')).toHaveLength(1);
  });

  it('refuses a reader on the saved study project before charging budget or calling TTS', async () => {
    savedStudyWithRole('read');
    const response = await speakIt({ text: 'Should not run', provider: 'openai' });
    expect(response.status).toBe(403);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(speechRequests).toEqual([]);
  });

  it('refuses an unsaved study when the person has write on no project', async () => {
    scriptMethod(workspace, 'listProjects', () => ({
      status: 'projects',
      projects: [{ id: PROJECT_ID, name: 'Read only', owner: personFor(ADA), role: 'read', createdAt: 1, updatedAt: 1 }],
    }));
    const response = await speakIt({ text: 'Should not run' });
    expect(response.status).toBe(403);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(speechRequests).toEqual([]);
  });

  it.each([
    {},
    { text: '' },
    { text: '   ' },
    { text: '\n\t ' },
    { text: 'x'.repeat(4_001) },
    { text: 'ok', language: 'de' },
    { text: 'ok', provider: 'workers-ai' },
  ])('refuses malformed body %j before budget or provider work', async (body) => {
    const response = await speakIt(body);
    expect(response.status).toBe(400);
    expect(speechRequests).toEqual([]);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(workspace.methods()).not.toContain('readStudy');
  });

  it('refuses a body over 32 KiB with 413 before store or provider calls', async () => {
    const response = await speakIt({ text: 'x'.repeat(4_000), pad: 'y'.repeat(35_000) });
    expect(response.status).toBe(413);
    expect(speechRequests).toEqual([]);
    expect(workspace.methods()).not.toContain('readStudy');
  });

  it('returns 429 with Retry-After when the researcher greeting budget is limited', async () => {
    workspace.handlers.admitResearcherAiRequest = () => ({ status: 'limited', retryAfterSeconds: 23 });
    const response = await speakIt({ text: 'Limited', provider: 'openai' });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('23');
    expect(speechRequests).toEqual([]);
  });

  it('returns 503 before charging budget when no speech backend key is configured', async () => {
    const cleanEnv = cloudflareEnv({
      AI_PROVIDER: 'claude',
      ANTHROPIC_API_KEY: 'sk-ant-synthetic-only',
      GEMINI_API_KEY: undefined,
    });
    installInvocation(
      withActorVerifier(
        { ...cleanEnv, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
        async () => ({ status: 'person', actor: ADA }),
      ),
      { kind: 'address', address: '203.0.113.50' },
    );
    const response = await speakIt({ text: 'No keys here', provider: 'openai' });
    expect(response.status).toBe(503);
    expect(workspace.inputs('admitResearcherAiRequest')).toEqual([]);
    expect(speechRequests).toEqual([]);
  });
});
