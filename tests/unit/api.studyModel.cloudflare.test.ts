// @vitest-environment node
//
// Saving a study checks the model's shape only: a supported provider and a
// well-formed model id. Whether the provider still serves the model is the
// provider's answer at request time, so a model missing from this release's
// picker list saves. A save from the form also replaces the stored reasoning
// setting, including back to Low. Real configuration, readiness gate, authentication,
// request context and Durable Object client; only the WorkspaceStore object
// behind WORKSPACE_STORE is scripted.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredStudy, makeStudyConfig } from '../fixtures/models';
import {
  analysisQueue,
  clearInvocation,
  CLOUDFLARE_ENV,
  cookieJar,
  installInvocation,
  ORIGIN,
  scriptedWorkspace,
  stubEnv,
} from '../fixtures/workerRuntime';

vi.mock('next/headers', async () => (await import('../fixtures/workerRuntime')).nextHeadersMock);

import { POST as createPOST } from '@/app/api/studies/route';
import { PUT as updatePUT } from '@/app/api/studies/[id]/route';
import { createSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth';
import { useStudyDraft } from '@/components/studySetup/useStudyDraft';
import { conversationEffort } from '@/lib/providers/shared';
import type { StoredStudy, StudyConfig } from '@/types';

const STUDY_ID = '33333333-3333-4333-8333-333333333333';
// Not in this release's Gemini list; CLOUDFLARE_ENV holds a Gemini key.
const UNLISTED_MODEL = 'gemini-2.5-flash';

const workspace = scriptedWorkspace();
const { handlers, inputs, methods } = workspace;

function storedStudy(): StoredStudy {
  const config = makeStudyConfig({ id: STUDY_ID, aiProvider: 'gemini', aiModel: UNLISTED_MODEL, createdAt: 1_760_000_000_000 });
  return makeStoredStudy({ id: STUDY_ID, config, revision: 2, interviewCount: 0, createdAt: config.createdAt });
}

async function researcherRequest(url: string, method: 'POST' | 'PUT', body: unknown): Promise<Request> {
  const token = await createSessionToken();
  cookieJar.set(SESSION_COOKIE_NAME, token);
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Cookie: `${SESSION_COOKIE_NAME}=${token}`,
      'Idempotency-Key': '44444444-4444-4444-8444-444444444444',
    },
    body: JSON.stringify(body),
  });
}

function create(aiProvider: string, aiModel: string) {
  const { id: _id, createdAt: _createdAt, ...config } = makeStudyConfig({ aiProvider: aiProvider as 'gemini', aiModel });
  return researcherRequest(`${ORIGIN}/api/studies`, 'POST', { config }).then(createPOST);
}

beforeEach(() => {
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
    { kind: 'address', address: '203.0.113.7' },
  );
  cookieJar.clear();
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    getStudy: () => ({ status: 'found', study: storedStudy() }),
    createStudy: (input: { candidate: StoredStudy }) => ({ status: 'created', study: input.candidate }),
    replaceStudyConfig: (input: { config: StoredStudy['config']; now: number }) => ({
      status: 'updated',
      study: { ...storedStudy(), config: input.config, revision: 3, updatedAt: input.now },
    }),
  });
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
});

describe('study save checks the model shape, not this release\'s list', () => {
  it('creates a study with a well-formed model id the picker does not list', async () => {
    const response = await create('gemini', UNLISTED_MODEL);

    expect(response.status).toBe(200);
    const [created] = inputs('createStudy');
    expect(created.candidate).toMatchObject({ config: { aiProvider: 'gemini', aiModel: UNLISTED_MODEL } });
  });

  it.each([
    ['gemini', '   '],
    ['openrouter', 'openrouter/auto'],
    ['mistral', 'mistral-large'],
  ])('refuses provider %s with model %j before the store', async (aiProvider, aiModel) => {
    const response = await create(aiProvider, aiModel);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'AI model is not compatible with the selected provider' });
    expect(methods()).not.toContain('createStudy');
  });

  it('updates a stored study that keeps an unlisted model', async () => {
    const response = await updatePUT(
      await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}`, 'PUT', { config: { name: 'Renamed study' }, expectedRevision: 2 }),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );

    expect(response.status).toBe(200);
    const [replaced] = inputs('replaceStudyConfig');
    expect(replaced.config).toMatchObject({ name: 'Renamed study', aiProvider: 'gemini', aiModel: UNLISTED_MODEL });
  });
});

describe('reasoning set back to Low from the form', () => {
  // The body the study form sends on Update for a draft whose reasoning is Low.
  function formUpdateBody(stored: StudyConfig): unknown {
    let built: StudyConfig | undefined;
    function Capture() {
      built = useStudyDraft({ ...stored, enableReasoning: false }).buildConfig('update');
      return null;
    }
    renderToStaticMarkup(createElement(Capture));
    return JSON.parse(JSON.stringify({ config: built, expectedRevision: 2 }));
  }

  it('replaces a stored Medium, so turns run at low', async () => {
    const stored = storedStudy();
    stored.config.enableReasoning = true;
    handlers.getStudy = () => ({ status: 'found', study: stored });

    const response = await updatePUT(
      await researcherRequest(`${ORIGIN}/api/studies/${STUDY_ID}`, 'PUT', formUpdateBody(stored.config)),
      { params: Promise.resolve({ id: STUDY_ID }) },
    );

    expect(response.status).toBe(200);
    const [replaced] = inputs('replaceStudyConfig');
    expect(conversationEffort(replaced.config as StudyConfig)).toBe('low');
  });
});
