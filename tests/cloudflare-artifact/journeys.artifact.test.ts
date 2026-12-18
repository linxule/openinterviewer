// Production-artifact API journeys (6.0).
// Each journey runs the prebuilt Worker from dist/cloudflare/artifact through
// wrangler's createTestHarness: real OpenNext handlers, real Cloudflare Access
// RS256 verification against the JWKS fixture, the real WorkspaceStore on local
// SQLite, its real alarm and the local Queue consumer. Outbound Worker requests
// reach this Node process, where synthetic fixtures answer in each provider's
// wire format and every other destination is refused and recorded (harness.ts).
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
} from '../../src/types';
import { syntheticProtocol } from '../cloudflare-restart/synthetic.mjs';
import {
  ARTIFACT_WORKER_DIR,
  cookieStartingWith,
  OWNER_EMAIL,
  startArtifact,
  SYNTHETIC_SECRETS,
  type ArtifactHarness,
} from './harness';

type Provider = 'openai' | 'claude' | 'gemini' | 'openrouter';
type Operation = 'opening' | 'answer' | 'reading' | 'unclassified';
type ProviderCall = {
  operation: Operation;
  method: string;
  path: string;
  model: unknown;
  keyPresented: boolean;
  /** Every cf-aig-* request header, by lower-case name. */
  cfAig: Record<string, string>;
  body: string;
};

type ProviderSpec = {
  /** The native path below the gateway's per-provider slug. */
  gatewayPath: string;
  keyName: 'OPENAI_API_KEY' | 'ANTHROPIC_API_KEY' | 'GEMINI_API_KEY' | 'OPENROUTER_API_KEY';
  key: string;
  defaultModel: string;
  /** The study's explicit model; deliberately not the provider default. */
  studyModel: string;
  /** The dated snapshot the fixture reports having served. */
  servedModel: string;
  routedProvider?: string;
};

const PROVIDERS: Readonly<Record<Provider, ProviderSpec>> = {
  openai: {
    gatewayPath: '/openai/responses',
    keyName: 'OPENAI_API_KEY',
    key: SYNTHETIC_SECRETS.OPENAI_API_KEY,
    defaultModel: DEFAULT_OPENAI_MODEL,
    studyModel: 'gpt-6.1-sol',
    servedModel: 'gpt-6.1-sol-2026-09-01',
  },
  claude: {
    gatewayPath: '/anthropic/v1/messages',
    keyName: 'ANTHROPIC_API_KEY',
    key: 'sk-ant-synthetic-artifact-claude-0001',
    defaultModel: DEFAULT_CLAUDE_MODEL,
    studyModel: 'claude-opus-5',
    servedModel: 'claude-opus-5-20260901',
  },
  gemini: {
    gatewayPath: '/google-ai-studio/v1beta/interactions',
    keyName: 'GEMINI_API_KEY',
    key: 'synthetic-artifact-gemini-key-0001',
    defaultModel: DEFAULT_GEMINI_MODEL,
    studyModel: 'gemini-4-carbon',
    servedModel: 'gemini-4-carbon-002',
  },
  openrouter: {
    gatewayPath: '/openrouter/chat/completions',
    keyName: 'OPENROUTER_API_KEY',
    key: 'sk-or-synthetic-artifact-openrouter-0001',
    defaultModel: DEFAULT_OPENROUTER_MODEL,
    studyModel: 'anthropic/claude-sonnet-5',
    servedModel: 'anthropic/claude-sonnet-5-20260901',
    routedProvider: 'Anthropic',
  },
};

const GATEWAY_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const GATEWAY_ID = 'oi-artifact-test';
const GATEWAY_TOKEN = SYNTHETIC_SECRETS.CF_AI_GATEWAY_TOKEN;
const GATEWAY_HOST = 'gateway.ai.cloudflare.com';

const EXPECTED_CF_AIG_HEADERS = {
  'cf-aig-authorization': `Bearer ${GATEWAY_TOKEN}`,
  'cf-aig-collect-log': 'false',
  'cf-aig-collect-log-payload': 'false',
  'cf-aig-skip-cache': 'true',
  'cf-aig-max-attempts': '1',
  'cf-aig-no-wholesale': 'true',
};

function providerRoute(provider: Provider): { host: string; path: string } {
  return { host: GATEWAY_HOST, path: `/v1/${GATEWAY_ACCOUNT_ID}/${GATEWAY_ID}${PROVIDERS[provider].gatewayPath}` };
}

// ---------- Synthetic research content ----------

const GREETING = 'Tell me how you return to a saved research document.';
const ANSWER = 'I keep a short project note so I remember why I saved the document.';
const CLOSING = 'Thank you. That completes our conversation.';
const INSIGHT = 'Project notes preserve the reason for saving.';

const OPENING_REPLY = {
  next: 'continue',
  text: GREETING,
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

const CLOSING_REPLY = {
  next: 'end',
  text: CLOSING,
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

const CONTINUE_REPLY = {
  next: 'continue',
  text: 'Tell me more.',
  asks: null,
  covered: [],
  revisit: [],
  profile: [],
};

const READING_REPLY = {
  summary: INSIGHT,
  passages: [{
    turn: 2,
    quote: ANSWER,
    codeId: null,
    proposedCode: 'Remembering context',
    reason: 'Describes why the note is kept.',
  }],
};

// ---------- Provider fixtures (wire format per adapter) ----------

function at(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function schemaProperties(provider: Provider, body: unknown): Record<string, unknown> | null {
  const schema = provider === 'openai' ? at(body, 'text', 'format', 'schema')
    : provider === 'claude' ? at(body, 'output_config', 'format', 'schema')
      : provider === 'gemini' ? at(body, 'response_format', 'schema')
        : at(body, 'response_format', 'json_schema', 'schema');
  const properties = at(schema, 'properties');
  return properties && typeof properties === 'object' ? properties as Record<string, unknown> : null;
}

function classify(provider: Provider, body: unknown, raw: string): Operation {
  if (!body || typeof body !== 'object') return 'unclassified';
  const properties = schemaProperties(provider, body);
  if (!properties) return 'unclassified';
  if ('summary' in properties && 'passages' in properties) return 'reading';
  if ('next' in properties && 'text' in properties) {
    return raw.includes('Nothing yet. What you write opens the interview.') ? 'opening' : 'answer';
  }
  return 'unclassified';
}

function responseBody(provider: Provider, text: string): unknown {
  const spec = PROVIDERS[provider];
  switch (provider) {
    case 'openai':
      return {
        id: 'resp_synthetic', object: 'response', created_at: 1, status: 'completed', model: spec.servedModel,
        output: [{ type: 'message', id: 'msg_synthetic', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
      };
    case 'claude':
      return {
        id: 'msg_synthetic', type: 'message', role: 'assistant', model: spec.servedModel,
        content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      };
    case 'gemini':
      return {
        id: 'interaction_synthetic', model: spec.servedModel, status: 'completed', role: 'model',
        created: '2026-09-23T00:00:00Z', updated: '2026-09-23T00:00:00Z',
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      };
    case 'openrouter':
      return {
        id: 'gen_synthetic', object: 'chat.completion', created: 1, model: spec.servedModel, system_fingerprint: null,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: text } }],
        openrouter_metadata: {
          attempt: 1,
          attempts: [{ model: spec.studyModel, provider: spec.routedProvider, status: 200 }],
          endpoints: { available: [], total: 0 },
          is_byok: false,
          region: null,
          requested: spec.studyModel,
          strategy: 'direct',
          summary: 'synthetic',
        },
      };
  }
}

function installProviderFixture(
  app: ArtifactHarness,
  provider: Provider,
  options: { concludeOnAnswer?: boolean } = {},
): ProviderCall[] {
  const concludeOnAnswer = options.concludeOnAnswer ?? true;
  const spec = PROVIDERS[provider];
  const route = providerRoute(provider);
  const calls: ProviderCall[] = [];
  app.setFixture(route.host, async (request) => {
    const url = new URL(request.url);
    const raw = await request.text();
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    const operation = classify(provider, body, raw);
    const presented = [...request.headers.values()].some((value) => value.includes(spec.key))
      || url.search.includes(spec.key);
    const cfAig: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      if (name.toLowerCase().startsWith('cf-aig-')) cfAig[name.toLowerCase()] = value;
    });
    calls.push({ operation, method: request.method, path: url.pathname, model: at(body, 'model'), keyPresented: presented, cfAig, body: raw });
    if (request.method !== 'POST' || url.pathname !== route.path || operation === 'unclassified') {
      return Response.json({ error: { message: 'unexpected synthetic request', type: 'invalid_request_error' } }, { status: 400 });
    }
    const payload = operation === 'opening'
      ? OPENING_REPLY
      : operation === 'answer'
        ? (concludeOnAnswer ? CLOSING_REPLY : CONTINUE_REPLY)
        : READING_REPLY;
    return Response.json(responseBody(provider, JSON.stringify(payload)));
  });
  return calls;
}

function countOf(calls: ProviderCall[], operation: Operation): number {
  return calls.filter((call) => call.operation === operation).length;
}

// ---------- Browser-equivalent API clients ----------

const PARTICIPANT_SESSION_HEADER = 'X-OpenInterviewer-Participant-Session';

function send(app: ArtifactHarness, pathname: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(pathname, app.url), { redirect: 'manual', ...init });
}

function sendJson(app: ArtifactHarness, pathname: string, method: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return send(app, pathname, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

async function bootstrapOwner(app: ArtifactHarness, email = OWNER_EMAIL): Promise<void> {
  const response = await sendJson(app, '/api/operator/bootstrap', 'POST', { email }, app.access.operatorHeaders());
  expect(response.status).toBe(200);
  expect(await readJson(response)).toMatchObject({ status: 'created', person: { email, installationOwner: true } });
}

async function rpc(app: ArtifactHarness, method: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const response = await sendJson(app, '/api/rpc', 'POST', { method, input }, app.access.researcherHeaders());
  expect(response.status, `rpc ${method}`).toBe(200);
  return readJson(response);
}

async function createProjectAndStudy(app: ArtifactHarness, provider: Provider, model: string): Promise<{ projectId: string; studyId: string }> {
  const projectReply = await rpc(app, 'createProject', {
    name: `Synthetic ${provider} project`,
    idempotencyKey: `proj-${provider}-${randomUUID()}`,
  });
  expect(projectReply.status).toBe('created');
  const projectId = (projectReply.project as { id: string }).id;
  const studyId = randomUUID();
  const saved = await rpc(app, 'saveRevision', {
    projectId,
    studyId,
    expectedRevision: 0,
    protocol: syntheticProtocol(provider, model, `Synthetic ${provider} artifact study`),
    idempotencyKey: `rev-${provider}-${randomUUID()}`,
  });
  expect(saved).toMatchObject({ status: 'saved', revision: 1 });
  return { projectId, studyId };
}

async function mintLink(app: ArtifactHarness, studyId: string): Promise<string> {
  const reply = await rpc(app, 'createLink', { studyId, label: 'Artifact link', expiresAt: null });
  expect(reply.status).toBe('created');
  const url = reply.url as string;
  expect(url).toMatch(/^https:\/\/workflow\.example\.test\/p\/[A-Za-z0-9_-]{43}$/);
  return url.split('/').pop()!;
}

type ParticipantSession = { cookie: string; handle: string };

async function enterAndConsent(app: ArtifactHarness, code: string): Promise<ParticipantSession> {
  const entered = await sendJson(app, '/p/api/enter', 'POST', { code });
  expect(entered.status).toBe(200);
  expect(entered.headers.get('cache-control')).toBe('no-store');
  const enterBody = await readJson(entered) as { status: string; offer: string };
  expect(enterBody.status).toBe('offered');

  const consented = await sendJson(app, '/p/api/consent', 'POST', { offer: enterBody.offer, language: 'en' });
  expect(consented.status).toBe(200);
  expect(consented.headers.get('cache-control')).toBe('no-store');
  expect(consented.headers.getSetCookie().join(';')).toMatch(/HttpOnly/i);
  const body = await readJson(consented) as { status: string; handle: string };
  expect(body.status).toBe('started');
  const sessionCookie = cookieStartingWith(consented, 'participant-session-');
  expect(sessionCookie).toBeTruthy();
  expect(sessionCookie!.suffix).toBe(body.handle);
  return { cookie: sessionCookie!.cookie, handle: body.handle };
}

function participantPost(app: ArtifactHarness, session: ParticipantSession, pathname: string, body?: unknown): Promise<Response> {
  return send(app, pathname, {
    method: 'POST',
    headers: {
      Cookie: session.cookie,
      [PARTICIPANT_SESSION_HEADER]: session.handle,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type ReadingItem = {
  id: string;
  interviewId: string;
  runId: string;
  summary: string | null;
  generation: number;
  specRevision: number;
  state: string;
  execution: { release: string; model: string | null; routedProvider: string | null } | null;
};

async function awaitReading(app: ArtifactHarness, interviewId: string): Promise<{ reading: ReadingItem; passages: Array<Record<string, unknown>> }> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const body = await rpc(app, 'listReadings', { interviewId }) as {
      status: string;
      readings: ReadingItem[];
      passages: Array<Record<string, unknown>>;
    };
    expect(body.status).toBe('readings');
    const latest = body.readings.at(-1);
    if (latest && latest.state !== 'pending' && latest.state !== 'claimed' && latest.state !== 'started') {
      return { reading: latest, passages: body.passages };
    }
    if (Date.now() > deadline) throw new Error('reading still pending after 60 s');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function exportStudyZip(app: ArtifactHarness, studyId: string): Promise<{ zip: JSZip; bytes: number }> {
  const response = await send(app, `/api/export/studies/${encodeURIComponent(studyId)}`, {
    headers: app.access.researcherHeaders(),
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/zip');
  expect(response.headers.get('cache-control')).toContain('no-store');
  const buffer = await response.arrayBuffer();
  return { zip: await JSZip.loadAsync(buffer), bytes: buffer.byteLength };
}

function logText(app: ArtifactHarness): string {
  return app.harness.getLogs().map((log) => log.message).join('\n');
}

// ---------- 1. One full 6.0 journey per provider ----------

describe.each(Object.keys(PROVIDERS) as Provider[])('%s journey through the production artifact', (provider) => {
  const spec = PROVIDERS[provider];
  const route = providerRoute(provider);
  let app: ArtifactHarness;
  let calls: ProviderCall[];
  let studyId: string;
  let interviewId: string;
  let outboundStart: number;

  beforeAll(async () => {
    app = await startArtifact({
      vars: { AI_PROVIDER: provider },
      omitSecrets: ['OPENAI_API_KEY'],
      secrets: { [spec.keyName]: spec.key },
    });
    calls = installProviderFixture(app, provider);
    await bootstrapOwner(app);
    outboundStart = app.outbound.length;
  });

  afterAll(async () => {
    app?.setFixture(route.host, null);
    await app?.close();
  });

  it(`${provider}: a participant converses through /p/api and queued reading completes in the background with one reading request`, async () => {
    expect(spec.studyModel).not.toBe(spec.defaultModel);
    const readiness = await readJson(await send(app, '/api/config/readiness'));
    expect(readiness).toEqual({ ready: true, errors: [] });

    const instReadiness = await send(app, '/api/installation/readiness', { headers: app.access.researcherHeaders() });
    expect(instReadiness.status).toBe(200);
    expect(await readJson(instReadiness)).toMatchObject({
      status: 'readiness',
      ready: true,
      providers: {
        openai: provider === 'openai',
        anthropic: provider === 'claude',
        gemini: provider === 'gemini',
        openrouter: provider === 'openrouter',
      },
    });

    ({ studyId } = await createProjectAndStudy(app, provider, spec.studyModel));
    const code = await mintLink(app, studyId);
    const session = await enterAndConsent(app, code);

    const opening = await participantPost(app, session, '/p/api/turn', { kind: 'opening' });
    expect(opening.status).toBe(200);
    expect(await readJson(opening)).toMatchObject({
      status: 'recorded',
      turns: [{ seq: 1, role: 'interviewer', text: GREETING }],
    });

    const turn = await participantPost(app, session, '/p/api/turn', {
      kind: 'answer',
      messageId: 'msg-00000001',
      text: ANSWER,
    });
    expect(turn.status).toBe(200);
    expect(await readJson(turn)).toMatchObject({
      status: 'recorded',
      ended: { how: 'concluded' },
      turns: [
        { seq: 2, role: 'participant', text: ANSWER },
        { seq: 3, role: 'interviewer', text: CLOSING },
      ],
    });

    const listReply = await rpc(app, 'listInterviews', { studyId }) as {
      status: string;
      interviews: Array<{ id: string; number: number; ended: { how: string } | null }>;
    };
    expect(listReply.status).toBe('interviews');
    expect(listReply.interviews).toHaveLength(1);
    expect(listReply.interviews[0]).toMatchObject({ number: 1, ended: { how: 'concluded' } });
    interviewId = listReply.interviews[0].id;

    const { reading, passages } = await awaitReading(app, interviewId);
    expect(reading).toMatchObject({
      interviewId,
      generation: 1,
      specRevision: 1,
      state: 'complete',
      summary: INSIGHT,
      execution: {
        model: spec.servedModel,
        routedProvider: spec.routedProvider ?? null,
      },
    });
    expect(passages).toHaveLength(1);
    expect(passages[0]).toMatchObject({ span: { turn: 2 }, text: ANSWER, code: { proposed: 'Remembering context' } });

    expect(calls.map((call) => call.operation).sort()).toEqual(['answer', 'opening', 'reading']);
    for (const call of calls) {
      expect(call).toMatchObject({ method: 'POST', path: route.path, model: spec.studyModel, keyPresented: true });
      expect(call.cfAig).toEqual(EXPECTED_CF_AIG_HEADERS);
    }
    const readingCall = calls.find((call) => call.operation === 'reading')!;
    expect(readingCall.body).toContain(ANSWER);
    expect(countOf(calls, 'reading')).toBe(1);
  });

  it(`the stored ${provider} interview records served turn execution; no key, token or participant answer reaches the logs`, async () => {
    const found = await rpc(app, 'readInterview', { studyId, number: 1 }) as {
      status: string;
      interview: { id: string; ended: { how: string } | null };
      transcript: { kind: string; turns: Array<{ seq: number; role: string; execution?: Record<string, unknown> }> };
    };
    expect(found.status).toBe('found');
    expect(found.interview).toMatchObject({ id: interviewId, ended: { how: 'concluded' } });
    expect(found.transcript.kind).toBe('turns');
    const interviewerTurns = found.transcript.turns.filter((t) => t.role === 'interviewer');
    expect(interviewerTurns).toHaveLength(2);
    for (const t of interviewerTurns) {
      expect(t.execution).toMatchObject({
        model: spec.servedModel,
        routedProvider: spec.routedProvider ?? null,
      });
    }

    const logs = logText(app);
    expect(logs).toContain('"event":"analysis.job"');
    expect(logs).not.toContain(spec.key);
    expect(logs).not.toContain(GATEWAY_TOKEN);
    expect(logs).not.toContain(ANSWER);
  });

  it(`the researcher study archive export of the ${provider} study is complete`, async () => {
    const { zip } = await exportStudyZip(app, studyId);
    for (const name of ['README.md', 'study.json', 'transcripts.md', 'interviews.jsonl', 'interviews.csv', 'turns.csv', 'readings.csv', 'passages.csv', 'manifest.json']) {
      expect(zip.file(name), name).toBeTruthy();
    }
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string')) as { complete: boolean; counts: Record<string, number> };
    expect(manifest.complete).toBe(true);
    expect(manifest.counts).toMatchObject({ interviews: 1, turns: 3, readings: 1, passages: 1 });
    const exportedLine = JSON.parse((await zip.file('interviews.jsonl')!.async('string')).trim()) as { interview: { id: string } };
    expect(exportedLine.interview.id).toBe(interviewId);
    expect(await zip.file('transcripts.md')!.async('string')).toContain(ANSWER);
    expect(await zip.file('readings.csv')!.async('string')).toContain(INSIGHT);
  });

  it(`the ${provider} journey made no outbound request beyond its gateway route and Access JWKS`, () => {
    expect(app.refused).toEqual([]);
    const journeyOutbound = app.outbound.slice(outboundStart).filter((call) => call.url !== app.access.certsUrl);
    expect(journeyOutbound.map((call) => `${call.method} ${call.url}`)).toEqual(
      calls.map(() => `POST https://${route.host}${route.path}`),
    );
    expect(calls).toHaveLength(3);
  });
});

// ---------- 2. A fresh object without WORKSPACE_BOOTSTRAP stays held ----------

describe('fresh workspace object without WORKSPACE_BOOTSTRAP', () => {
  let app: ArtifactHarness;

  beforeAll(async () => {
    app = await startArtifact({ vars: { WORKSPACE_BOOTSTRAP: '' } });
  });

  afterAll(async () => {
    await app?.close();
  });

  async function expectUninitialized(): Promise<void> {
    const health = await send(app, '/api/health/ready');
    expect(health.status).toBe(503);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(await readJson(health)).toEqual({
      ready: false,
      checks: { configuration: true, workspaceStore: false, analysisQueue: true },
    });
    const readiness = await readJson(await send(app, '/api/config/readiness'));
    expect(readiness).toMatchObject({ ready: false });
    expect(readiness.errors).toEqual(['workspace_uninitialized']);
  }

  it('reports not ready with workspace_uninitialized and refuses a researcher write without initializing the object', async () => {
    await expectUninitialized();
    const create = await sendJson(app, '/api/rpc', 'POST', {
      method: 'createProject',
      input: { name: 'Should fail', idempotencyKey: 'proj-held-0000001' },
    }, app.access.researcherHeaders());
    expect(create.status).toBe(503);
    expect(await readJson(create)).toMatchObject({ status: 'held', retryable: false });
    await expectUninitialized();
    expect(app.refused).toEqual([]);
  });
});

// ---------- 3. The deployed bundle carries the backpressure wrapper ----------

describe('deployed bundle (export memory)', () => {
  it('the artifact Worker uses the cloudflare-node-backpressure OpenNext wrapper', () => {
    const bundle = readFileSync(path.join(ARTIFACT_WORKER_DIR, 'worker.js'), 'utf8');
    expect(bundle).toContain('cloudflare-node-backpressure');
  });
});

// ---------- 4. Operator service-token authority and an abandoned study export ----------

describe('operator status and an abandoned export on one workspace', () => {
  const spec = PROVIDERS.openai;
  let app: ArtifactHarness;
  let calls: ProviderCall[];
  const participantSamples: string[] = [];

  beforeAll(async () => {
    app = await startArtifact();
    calls = installProviderFixture(app, 'openai', { concludeOnAnswer: false });
    await bootstrapOwner(app);
  });

  afterAll(async () => {
    app?.setFixture(GATEWAY_HOST, null);
    await app?.close();
  });

  it('a client that reads a little of an export and cancels leaves the Worker serving: a full export and readiness succeed', async () => {
    const { studyId } = await createProjectAndStudy(app, 'openai', spec.studyModel);
    const code = await mintLink(app, studyId);

    for (let participant = 0; participant < 4; participant += 1) {
      const session = await enterAndConsent(app, code);
      expect((await participantPost(app, session, '/p/api/turn', { kind: 'opening' })).status).toBe(200);
      for (let step = 0; step < 20; step += 1) {
        const answer = randomBytes(14_000).toString('base64url');
        if (step === 0) participantSamples.push(answer.slice(0, 64));
        const res = await participantPost(app, session, '/p/api/turn', {
          kind: 'answer',
          messageId: `msg-${participant}-${step}-${randomUUID().slice(0, 8)}`,
          text: answer,
        });
        expect(res.status).toBe(200);
      }
      const finished = await participantPost(app, session, '/p/api/finish');
      expect(finished.status).toBe(200);
      expect(await readJson(finished)).toEqual({ status: 'finished' });
    }

    const listed = await rpc(app, 'listInterviews', { studyId }) as { interviews: Array<{ id: string }> };
    expect(listed.interviews).toHaveLength(4);
    for (const interview of listed.interviews) {
      expect((await awaitReading(app, interview.id)).reading.state).toBe('complete');
    }
    expect(countOf(calls, 'reading')).toBe(4);

    const exportPath = `/api/export/studies/${encodeURIComponent(studyId)}`;
    const abandoned = await send(app, exportPath, { headers: app.access.researcherHeaders() });
    expect(abandoned.status).toBe(200);
    const reader = abandoned.body!.getReader();
    let partialBytes = 0;
    while (partialBytes < 32 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      partialBytes += value.byteLength;
    }
    await reader.cancel();
    expect(partialBytes).toBeGreaterThan(0);

    const { zip, bytes } = await exportStudyZip(app, studyId);
    expect((await zip.file('interviews.jsonl')!.async('string')).trim().split('\n')).toHaveLength(4);
    expect(bytes).toBeGreaterThan(1024 * 1024);
    expect(partialBytes).toBeLessThan(bytes / 4);

    const health = await send(app, '/api/health/ready');
    expect(health.status).toBe(200);
    expect(await readJson(health)).toMatchObject({ ready: true, checks: { configuration: true, workspaceStore: true, analysisQueue: true } });
    expect(countOf(calls, 'reading')).toBe(4);
    expect(app.refused).toEqual([]);
  });

  it('operator status requires both the bearer token and an Access service-token assertion, refusing person assertions', async () => {
    const statusPath = '/api/operator/status';
    const withoutToken = await send(app, statusPath, {
      headers: { 'Cf-Access-Jwt-Assertion': app.access.mintServiceAssertion() },
    });
    expect(withoutToken.status).toBe(401);
    expect(withoutToken.headers.get('cache-control')).toBe('no-store');
    expect(withoutToken.headers.get('www-authenticate')).toBe('Bearer');
    expect(await readJson(withoutToken)).toMatchObject({ code: 'OPERATOR_UNAUTHORIZED' });

    const wrongToken = await send(app, statusPath, {
      headers: app.access.operatorHeaders(`${SYNTHETIC_SECRETS.OPERATOR_TOKEN}x`),
    });
    expect(wrongToken.status).toBe(401);
    await wrongToken.arrayBuffer();

    const withoutAssertion = await send(app, statusPath, {
      headers: { Authorization: `Bearer ${SYNTHETIC_SECRETS.OPERATOR_TOKEN}` },
    });
    expect(withoutAssertion.status).toBe(401);
    expect(await readJson(withoutAssertion)).toMatchObject({ code: 'SIGN_IN_REQUIRED' });

    // A researcher person assertion is never operator authority: wrong audience
    // fails JWT verification (401), and a person assertion signed for the
    // operator audience is refused as a person token (403).
    const wrongAudAssertion = await send(app, statusPath, {
      headers: {
        Authorization: `Bearer ${SYNTHETIC_SECRETS.OPERATOR_TOKEN}`,
        ...app.access.researcherHeaders(),
      },
    });
    expect(wrongAudAssertion.status).toBe(401);
    await wrongAudAssertion.arrayBuffer();

    const personAssertion = await send(app, statusPath, {
      headers: {
        Authorization: `Bearer ${SYNTHETIC_SECRETS.OPERATOR_TOKEN}`,
        'Cf-Access-Jwt-Assertion': app.access.mintPersonAssertion(OWNER_EMAIL, { aud: app.access.operatorAudience }),
      },
    });
    expect(personAssertion.status).toBe(403);
    expect(await readJson(personAssertion)).toMatchObject({ code: 'SERVICE_TOKEN_REQUIRED' });

    const accepted = await send(app, statusPath, { headers: app.access.operatorHeaders() });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('cache-control')).toBe('no-store');
    const text = await accepted.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['alarm', 'counts', 'epoch', 'jobs', 'maintenance', 'schemaVersion', 'status', 'workspaceId']);
    expect(body).toMatchObject({
      status: 'ok',
      workspaceId: 'ws_0000000000000000000000000000a001',
      schemaVersion: 7,
      maintenance: { state: 'open' },
      epoch: { configuredMatches: true },
      jobs: { pending: 0, claimed: 0, started: 0, recoveryRequired: 0, oldestActiveAgeMs: null },
    });

    for (const secret of Object.values(SYNTHETIC_SECRETS)) expect(text).not.toContain(secret);
    for (const sample of participantSamples) expect(text).not.toContain(sample);
    expect(app.refused).toEqual([]);
  });
});
