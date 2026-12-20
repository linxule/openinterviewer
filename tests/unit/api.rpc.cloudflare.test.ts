// @vitest-environment node
//
// The 6.0 researcher RPC spine: `resolveResearcherActor`, `POST /api/rpc`, and
// the browser `createResearcherPorts` client over the real configuration,
// readiness gate, request body bounds, URL composition, budget salting and
// Durable Object client, with only `WORKSPACE_STORE` scripted.

import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as rpcPOST } from '@/app/api/rpc/route';
import { GET as readinessGET } from '@/app/api/installation/readiness/route';
import { GET as askGET } from '@/app/api/studies/[id]/ask/route';
import { ACCESS_ASSERTION_HEADER, ACCESS_AUD_ENV, ACCESS_TEAM_DOMAIN_ENV } from '@/lib/accessAuth';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { readOverview } from '@/components/study/port';
import { listAllInterviews } from '@/components/interviews/port';
import {
  personActor,
  resolveResearcherActor,
  type ResearcherActorOutcome,
} from '@/lib/researcherActor';
import { createResearcherPorts, createResearcherRpc } from '@/services/researcherRpc';
import { makeProtocol } from '../fixtures/protocol';
import {
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
} from '@/lib/protocol/slices';
import {
  ADA,
  BEN,
  CLOUDFLARE_ENV,
  ORIGIN,
  OPERATOR,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  personFor,
  scriptMethod,
  scriptPages,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';

const workspace = scriptedWorkspace();
let actorOutcome: ResearcherActorOutcome = { status: 'person', actor: ADA };

function baseEnv(overrides: Record<string, unknown> = {}) {
  return withActorVerifier(
    { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue, ...overrides },
    () => actorOutcome,
  );
}

function rpcRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const routeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? new URL(input, ORIGIN).toString() : input.toString();
  return rpcPOST(new Request(url, init));
};

beforeEach(() => {
  actorOutcome = { status: 'person', actor: ADA };
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(baseEnv(), { kind: 'address', address: '203.0.113.42' });
  workspace.reset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearInvocation();
});

describe('resolveResearcherActor', () => {
  it('normalizes verified person emails and fails closed in production and Worker invocations', async () => {
    expect(personActor('  Ada.Lovelace@Example.TEST ')).toEqual({ kind: 'person', email: 'ada.lovelace@example.test' });
    expect(personActor('not-an-email')).toBeNull();
    expect(personActor('bad\u0000@example.test')).toBeNull();

    vi.stubEnv('NODE_ENV', 'production');
    clearInvocation();
    const localProd = new Request('http://localhost:3290/api/rpc', {
      method: 'POST',
      headers: { 'x-openinterviewer-dev-actor': 'ada@example.test' },
    });
    expect(await resolveResearcherActor(localProd, {})).toEqual({ status: 'sign-in-not-configured' });
    expect(await resolveResearcherActor(localProd, {
      CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      CF_ACCESS_AUD: 'aud123456',
    })).toEqual({ status: 'unauthenticated' });

    // Even when NODE_ENV is development, an active Worker invocation never uses the next-dev fallback.
    vi.stubEnv('NODE_ENV', 'development');
    installInvocation({ ...CLOUDFLARE_ENV }, { kind: 'address', address: '127.0.0.1' });
    expect(await resolveResearcherActor(localProd, {})).toEqual({ status: 'sign-in-not-configured' });
  });

  it('allows the development actor only on loopback outside a Worker invocation', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    clearInvocation();

    const loopback = new Request('http://localhost:3290/api/rpc', {
      method: 'POST',
      headers: { 'x-openinterviewer-dev-actor': '  ADA@Example.Test ' },
    });
    expect(await resolveResearcherActor(loopback, {})).toEqual({
      status: 'person',
      actor: { kind: 'person', email: 'ada@example.test' },
    });

    const remoteUrl = new Request('https://interviews.uni.example/api/rpc', {
      method: 'POST',
      headers: { 'x-openinterviewer-dev-actor': 'ada@example.test' },
    });
    expect(await resolveResearcherActor(remoteUrl, {})).toEqual({ status: 'sign-in-not-configured' });

    const reboundHost = new Request('http://localhost:3290/api/rpc', {
      method: 'POST',
      headers: { host: 'evil.example.com', 'x-openinterviewer-dev-actor': 'ada@example.test' },
    });
    expect(await resolveResearcherActor(reboundHost, {})).toEqual({ status: 'sign-in-not-configured' });
  });
});

describe('POST /api/rpc and researcherRpc', () => {
  it('accepts JSON from its own origin, not foreign origins or simple form media types', async () => {
    const body = { method: 'whoAmI', input: {} };
    scriptMethod(workspace, 'whoAmI', () => ({ status: 'person', person: personFor(ADA), memberships: [] }));
    expect((await rpcPOST(rpcRequest(body, { Origin: 'https://other.example.test' }))).status).toBe(403);
    expect((await rpcPOST(rpcRequest(body, { 'Content-Type': 'text/plain' }))).status).toBe(415);
    expect(workspace.inputs('whoAmI')).toEqual([]);
    expect((await rpcPOST(rpcRequest(body, { Origin: ORIGIN, 'Content-Type': 'Application/JSON; charset=UTF-8' }))).status).toBe(200);
  });

  it('refuses unauthenticated, service-token and unconfigured sign-in requests before touching storage', async () => {
    actorOutcome = { status: 'unauthenticated' };
    const unauth = await rpcPOST(rpcRequest({ method: 'whoAmI' }));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('no-store');
    expect(await unauth.json()).toEqual({ status: 'signed-out' });

    actorOutcome = { status: 'service-token' };
    const service = await rpcPOST(rpcRequest({ method: 'listProjects' }));
    expect(service.status).toBe(403);
    expect(await service.json()).toEqual({ status: 'forbidden' });

    actorOutcome = { status: 'sign-in-not-configured' };
    const unconfigured = await rpcPOST(rpcRequest({ method: 'whoAmI' }));
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({ status: 'unavailable', retryable: false });

    expect(workspace.calls).toEqual([]);
  });

  it('serves sign-out and read RPCs when AI readiness is incomplete, while refusing write RPCs with 503 DEPLOYMENT_NOT_READY before storage', async () => {
    const unready = cloudflareEnv({ GEMINI_API_KEY: undefined });
    vi.unstubAllEnvs();
    stubEnv(unready);
    installInvocation(
      withActorVerifier(
        { ...unready, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
        () => actorOutcome,
      ),
      { kind: 'address', address: '203.0.113.42' },
    );

    actorOutcome = { status: 'unauthenticated' };
    const signedOutRead = await rpcPOST(rpcRequest({ method: 'whoAmI' }));
    expect(signedOutRead.status).toBe(401);
    expect(await signedOutRead.json()).toEqual({ status: 'signed-out' });

    const signedOutWrite = await rpcPOST(rpcRequest({
      method: 'saveRevision',
      input: { studyId: 'study-1', expectedRevision: 1, protocol: makeProtocol(), idempotencyKey: 'idem_0123456789abcdef' },
    }));
    expect(signedOutWrite.status).toBe(401);
    expect(await signedOutWrite.json()).toEqual({ status: 'signed-out' });

    actorOutcome = { status: 'person', actor: ADA };
    scriptMethod(workspace, 'whoAmI', () => ({ status: 'person', person: personFor(ADA), memberships: [] }));
    const who = await rpcPOST(rpcRequest({ method: 'whoAmI' }));
    expect(who.status).toBe(200);
    expect(await who.json()).toEqual({ status: 'person', person: personFor(ADA), memberships: [] });

    const studyReply = {
      status: 'found' as const,
      study: { id: 'study-1', projectId: 'proj-1', revision: 1, collecting: 'open' as const, createdAt: 1, updatedAt: 1 },
      current: { studyId: 'study-1', revision: 1, createdAt: 1, createdBy: 'upgrade' as const, protocol: makeProtocol() },
      people: [],
    };
    scriptMethod(workspace, 'readStudy', () => studyReply);
    const read = await rpcPOST(rpcRequest({ method: 'readStudy', input: { studyId: 'study-1' } }));
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual(studyReply);

    const writeSave = await rpcPOST(rpcRequest({
      method: 'saveRevision',
      input: { studyId: 'study-1', expectedRevision: 1, protocol: makeProtocol(), idempotencyKey: 'idem_0123456789abcdef' },
    }));
    expect(writeSave.status).toBe(503);
    expect(await writeSave.json()).toMatchObject({ code: 'DEPLOYMENT_NOT_READY' });

    const writeLink = await rpcPOST(rpcRequest({
      method: 'createLink',
      input: { studyId: 'study-1', label: 'Cohort', expiresAt: null },
    }));
    expect(writeLink.status).toBe(503);
    expect(await writeLink.json()).toMatchObject({ code: 'DEPLOYMENT_NOT_READY' });
    expect(workspace.inputs('saveRevision')).toEqual([]);
    expect(workspace.inputs('createLink')).toEqual([]);
  });

  it('rejects non-researcher methods, prototype keys and oversized bodies before storage', async () => {
    for (const forbiddenMethod of ['bootstrapOwner', 'claimRun', 'startRun', 'settleRun', 'enterLink', 'beginTurn', 'readExportStudy', '__proto__', 'constructor']) {
      const response = await rpcPOST(rpcRequest({ method: forbiddenMethod, input: {} }));
      expect({ forbiddenMethod, status: response.status, body: await response.json() })
        .toEqual({ forbiddenMethod, status: 400, body: { status: 'invalid' } });
    }

    const huge = 'x'.repeat(2 * 1024 * 1024 + 8 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`{"method":"setName","input":{"name":"${huge}"}}`));
        controller.close();
      },
    });
    const chunked = await rpcPOST(new Request(`${ORIGIN}/api/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit));
    expect(chunked.status).toBe(413);
    expect(workspace.calls).toEqual([]);
  });

  it('overwrites client-supplied actor, now and budget with server-owned values', async () => {
    scriptMethod(workspace, 'saveRevision', () => ({ status: 'saved', revision: 2 }));
    scriptMethod(workspace, 'readStudy', () => ({ status: 'not-found' }));

    const protocol = makeProtocol();
    const response = await rpcPOST(rpcRequest({
      method: 'saveRevision',
      input: {
        actor: OPERATOR,
        now: 123,
        studyId: 'study-1',
        expectedRevision: 1,
        protocol,
        idempotencyKey: 'idem_0123456789abcdef',
      },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'saved', revision: 2 });
    const sentSave = workspace.inputs('saveRevision')[0];
    expect(sentSave.actor).toEqual(ADA);
    expect(sentSave.now).not.toBe(123);

    await rpcPOST(rpcRequest({
      method: 'readStudy',
      input: { actor: BEN, now: 999, budget: { counters: [] }, studyId: 'study-1' },
    }));
    expect(workspace.inputs('readStudy')).toEqual([{ actor: ADA, studyId: 'study-1' }]);
  });

  it('composes the full participant URL for createLink at the route boundary and never sends a bare code', async () => {
    scriptMethod(workspace, 'createLink', (input) => ({
      status: 'created',
      link: {
        id: input.linkId,
        studyId: input.studyId,
        label: input.label,
        createdAt: input.now,
        expiresAt: input.expiresAt,
        revokedAt: null,
      },
    }));

    const ports = createResearcherPorts({ fetchImpl: routeFetch });
    const created = await ports.overview.createLink({ studyId: 'study-1', label: 'Spring cohort', expiresAt: null });

    expect(created.status).toBe('created');
    if (created.status !== 'created') throw new Error(created.status);
    expect('code' in created).toBe(false);
    expect(created.url).toMatch(new RegExp(`^${ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/p/[A-Za-z0-9_-]{43}$`));
    const code = created.url.slice(`${ORIGIN}/p/`.length);
    const expectedDigest = createHash('sha256').update(code).digest('hex');
    expect(created.link.id).toBe(expectedDigest);
    expect(workspace.inputs('createLink')).toEqual([{
      actor: ADA,
      studyId: 'study-1',
      label: 'Spring cohort',
      expiresAt: null,
      now: expect.any(Number),
      linkId: expectedDigest,
    }]);

    // If a broken endpoint ever leaked `code`, the browser client refuses it rather than passing it on.
    const leakyPorts = createResearcherPorts({
      fetchImpl: async () => Response.json({ status: 'created', link: created.link, url: created.url, code }),
    });
    expect(await leakyPorts.overview.createLink({ studyId: 'study-1', label: 'Leak', expiresAt: null }))
      .toEqual({ status: 'ambiguous' });
  });

  it('enriches unknown whoAmI replies with the verified sign-in email', async () => {
    scriptMethod(workspace, 'whoAmI', () => ({ status: 'unknown' }));
    const ports = createResearcherPorts({ fetchImpl: routeFetch });
    expect(await ports.shell.whoAmI()).toEqual({ status: 'unknown', email: ADA.email });

    scriptMethod(workspace, 'whoAmI', () => ({ status: 'person', person: personFor(ADA), memberships: [] }));
    expect(await ports.shell.whoAmI()).toEqual({ status: 'person', person: personFor(ADA), memberships: [] });
  });

  it('salts researcher AI budgets for requestReading and requestCrossCase and forwards Retry-After on 429', async () => {
    scriptMethod(workspace, 'requestReading', () => ({ status: 'limited', retryAfterSeconds: 45 }));
    const raw = await rpcPOST(rpcRequest({
      method: 'requestReading',
      input: { interviewId: 'interview-1', expectedGeneration: 1, idempotencyKey: 'idem_0123456789abcdef' },
    }));
    expect(raw.status).toBe(429);
    expect(raw.headers.get('retry-after')).toBe('45');
    expect(await raw.json()).toEqual({ status: 'limited', retryAfterSeconds: 45 });

    const sent = workspace.inputs('requestReading')[0] as { budget: { counters: Array<{ key: string; maximum: number; windowSeconds: number }> } };
    const personSubject = createHash('sha256').update(`researcher-person\u0000${ADA.email}`).digest('hex');
    const expectedPersonKey = createHmac('sha256', CLOUDFLARE_ENV.RATE_LIMIT_SALT)
      .update(`researcher-ai:analysis:person:3600:${personSubject}`)
      .digest('hex');
    const expectedWorkspaceKey = createHmac('sha256', CLOUDFLARE_ENV.RATE_LIMIT_SALT)
      .update('researcher-ai:analysis:researcher:86400:workspace')
      .digest('hex');
    expect(sent.budget.counters).toEqual([
      { key: expectedPersonKey, maximum: 100, windowSeconds: 3_600 },
      { key: expectedWorkspaceKey, maximum: 500, windowSeconds: 86_400 },
    ]);

    scriptMethod(workspace, 'requestCrossCase', () => ({ status: 'accepted', runId: 'run-cc-1' }));
    const rpc = createResearcherRpc({ fetchImpl: routeFetch });
    expect(await rpc.call('requestCrossCase', {
      studyId: 'study-1',
      interviewIds: ['i-1', 'i-2'],
      idempotencyKey: 'idem_0123456789abcdef',
    })).toEqual({ status: 'accepted', runId: 'run-cc-1' });

    scriptMethod(workspace, 'requestCrossCase', () => ({ status: 'unread-by-model', interviewIds: ['i-1'] }));
    const unread = await rpcPOST(rpcRequest({
      method: 'requestCrossCase',
      input: { studyId: 'study-1', interviewIds: ['i-1'], idempotencyKey: 'idem_unread_01234567' },
    }));
    expect(unread.status).toBe(409);
    expect(await unread.json()).toEqual({ status: 'unread-by-model', interviewIds: ['i-1'] });

    scriptMethod(workspace, 'importInterview', () => ({ status: 'invalid' }));
    for (const turns of ['not-an-array', [null]]) {
      const badImport = await rpcPOST(rpcRequest({
        method: 'importInterview',
        input: { studyId: 'study-1', idempotencyKey: 'idem_import_bad_0123', language: 'en', turns },
      }));
      expect(badImport.status).toBe(400);
      expect(await badImport.json()).toEqual({ status: 'invalid' });
    }
  });

  it('sanitizes internal hold reasons on 503, maps network drops to ambiguous/unavailable, and pages lists over /api/rpc', async () => {
    scriptMethod(workspace, 'readStudy', () => ({ status: 'held', reason: 'recovery-epoch-mismatch' }));
    const heldRaw = await rpcPOST(rpcRequest({ method: 'readStudy', input: { studyId: 'study-1' } }));
    expect(heldRaw.status).toBe(503);
    const heldJson = await heldRaw.json();
    expect(heldJson.reason).toBe('workspace-unavailable');
    expect(JSON.stringify(heldJson)).not.toContain('recovery-epoch-mismatch');

    const ports = createResearcherPorts({ fetchImpl: routeFetch });
    expect(await ports.protocol.readStudy({ studyId: 'study-1' })).toEqual({ status: 'held', reason: 'maintenance' });

    // Network loss: writes are ambiguous, reads are unavailable.
    const offline = createResearcherPorts({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    expect(await offline.protocol.saveRevision({
      studyId: 'study-1', expectedRevision: 1, protocol: makeProtocol(), idempotencyKey: 'idem_0123456789abcdef',
    })).toEqual({ status: 'ambiguous' });
    expect(await offline.protocol.readStudy({ studyId: 'study-1' })).toEqual({ status: 'unavailable' });

    // Continuation pages over /api/rpc.
    const items = Array.from({ length: 5 }, (_, idx) => ({
      id: `interview-${idx + 1}`,
      studyId: 'study-1',
      number: idx + 1,
      ended: { sessionDigest: `${idx}`.padStart(64, '0'), how: 'finished' as const, at: 1_790_000_000_000 + idx },
      completedAt: 1_790_000_000_000 + idx,
      revision: null,
      link: null,
    }));
    const links = Array.from({ length: 3 }, (_, idx) => ({
      id: `${idx + 1}`.padStart(64, 'f'),
      studyId: 'study-1',
      label: `Cohort ${idx + 1}`,
      createdAt: 1_790_000_000_000 - idx,
      expiresAt: null,
      revokedAt: null,
      interviews: 1,
    }));
    scriptMethod(workspace, 'countInProgress', () => ({ status: 'counted', open: 0, byRevision: [] }));
    scriptPages(workspace, 'listInterviews', items, 2);
    scriptPages(workspace, 'listLinks', links, 2);

    const overview = await readOverview(ports.overview, 'study-1');
    expect(overview).toEqual({
      status: 'read',
      data: {
        inProgress: { open: 0, byRevision: [] },
        interviews: items,
        links,
        readAt: expect.any(Number),
      },
    });
    expect(workspace.inputs('listInterviews').map((input) => input.cursor)).toEqual([undefined, '2', '4']);
    expect(workspace.inputs('listLinks').map((input) => input.cursor)).toEqual([undefined, '2']);

    workspace.calls.length = 0;
    expect(await listAllInterviews(ports.interviews, 'study-1')).toEqual({ status: 'interviews', interviews: items });
    expect(workspace.inputs('listInterviews').map((input) => input.cursor)).toEqual([undefined, '2', '4']);
  });

  it('verifies real RS256 Cf-Access-Jwt-Assertion tokens on /api/rpc and serves people and installation ports', async () => {
    const team = 'join-team.cloudflareaccess.com';
    const aud = '9'.repeat(64);
    const jwks = await createDevAccessJwks({ teamDomain: team, audience: aud });
    const ownerToken = await jwks.mintEmailAssertion('Ada@Example.Test');
    const serviceToken = await jwks.mintServiceAssertion('cli.access', { aud });

    const env = {
      ...cloudflareEnv({ [ACCESS_TEAM_DOMAIN_ENV]: team, [ACCESS_AUD_ENV]: aud }),
      WORKSPACE_STORE: workspace.namespace,
      ANALYSIS_QUEUE: analysisQueue,
    };
    workspace.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
    stubEnv({ ...CLOUDFLARE_ENV, [ACCESS_TEAM_DOMAIN_ENV]: team, [ACCESS_AUD_ENV]: aud, NODE_ENV: 'production' });
    installInvocation(env, { kind: 'address', address: '203.0.113.77' });

    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `https://${team}/cdn-cgi/access/certs`) {
        return Response.json(jwks.jwks, { status: 200 });
      }
      return origFetch(input, init);
    });

    const unauth = await rpcPOST(rpcRequest({ method: 'whoAmI' }));
    expect(unauth.status).toBe(401);

    const svc = await rpcPOST(rpcRequest({ method: 'whoAmI' }, { [ACCESS_ASSERTION_HEADER]: serviceToken }));
    expect(svc.status).toBe(403);

    scriptMethod(workspace, 'whoAmI', (input) => ({
      status: 'person',
      person: personFor(input.actor as typeof ADA, { installationOwner: true }),
      memberships: [{ projectId: 'proj-1', personId: 'person-ada', role: 'owner' }],
    }));
    scriptMethod(workspace, 'listInstallationOwners', () => ({
      status: 'owners',
      owners: [personFor(ADA, { installationOwner: true })],
    }));
    scriptMethod(workspace, 'readSampleStatus', () => ({ status: 'sample', loaded: false }));
    scriptMethod(workspace, 'seedSampleStudy', () => ({ status: 'seeded', projectId: 'sample', studyId: 'sample-study' }));
    scriptMethod(workspace, 'setName', () => ({ status: 'saved' }));
    scriptMethod(workspace, 'listCrossCaseReadings', () => ({
      status: 'cross-case-readings',
      readings: [],
      decisions: [],
      people: [],
    }));
    scriptMethod(workspace, 'readStudy', () => ({
      status: 'found',
      study: {
        id: 'study-1',
        projectId: 'proj-1',
        revision: 1,
        collecting: 'open',
        createdAt: 1_790_000_000_000,
        updatedAt: 1_790_000_000_000,
      },
      current: {
        studyId: 'study-1',
        revision: 1,
        createdAt: 1_790_000_000_000,
        createdBy: { by: 'person-ada' },
        protocol: makeProtocol(),
      },
      people: [personFor(ADA, { installationOwner: true })],
    }));
    workspace.handlers.listExplorations = () => ({ status: 'ok', answers: [], nextCursor: null });
    scriptMethod(workspace, 'listRevisions', () => ({ status: 'revisions', revisions: [], people: [] }));
    scriptMethod(workspace, 'deleteStudy', () => ({ status: 'deleted' }));

    let activeToken: string | null = ownerToken;
    let signedOutCount = 0;
    const authedFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString(), ORIGIN);
      const headers = new Headers(init?.headers);
      if (activeToken) headers.set(ACCESS_ASSERTION_HEADER, activeToken);
      const req = new Request(url.toString(), { ...init, headers });
      if (url.pathname === '/api/installation/readiness') return readinessGET(req);
      if (url.pathname === '/api/studies/study-1/ask') return askGET(req, { params: Promise.resolve({ id: 'study-1' }) });
      return rpcPOST(req);
    };

    const ports = createResearcherPorts({
      fetchImpl: authedFetch,
      onSignedOut: () => { signedOutCount += 1; },
    });

    expect(await ports.people.setName({ name: 'Ada Lovelace' })).toEqual({ status: 'saved' });
    expect(workspace.inputs('setName')[0]).toMatchObject({ actor: ADA, name: 'Ada Lovelace' });

    expect(await ports.installation.listInstallationOwners()).toEqual({
      status: 'owners',
      owners: [personFor(ADA, { installationOwner: true })],
    });
    expect(await ports.installation.readSampleStatus()).toEqual({ status: 'sample', loaded: false });
    expect(await ports.installation.seedSampleStudy()).toEqual({
      status: 'seeded',
      projectId: 'sample',
      studyId: 'sample-study',
    });
    expect(await ports.installation.readReadiness()).toMatchObject({ status: 'readiness', ready: true });
    expect(await ports.analysis.listCrossCaseReadings({ studyId: 'study-1' })).toEqual({
      status: 'cross-case-readings',
      readings: [],
      decisions: [],
      people: [],
    });
    expect(await ports.analysis.listQuestions({ studyId: 'study-1' })).toEqual({ status: 'answers', answers: [] });
    expect(await ports.files.listRevisions({ studyId: 'study-1' })).toEqual({
      status: 'revisions',
      revisions: [],
      people: [],
    });
    expect(await ports.files.deleteStudy({ studyId: 'study-1' })).toEqual({ status: 'deleted' });

    activeToken = null;
    expect(await ports.people.listProjects()).toEqual({ status: 'signed-out' });
    expect(await ports.installation.readReadiness()).toEqual({ status: 'signed-out' });
    expect(await ports.analysis.listQuestions({ studyId: 'study-1' })).toEqual({ status: 'unavailable' });
    expect(signedOutCount).toBe(3);
    vi.restoreAllMocks();
  });

  it('routes createStudy and scoped slice saves through /api/rpc and createResearcherRpc with server actor/now injection', async () => {
    const proto = makeProtocol();
    const current = {
      studyId: 'study-1',
      revision: 2,
      createdAt: 1_790_000_000_000,
      createdBy: { by: 'person-ada' },
      protocol: proto,
    };
    scriptMethod(workspace, 'createStudy', (input) => ({
      status: 'created',
      studyId: input.studyId,
      revision: 1,
    }));
    scriptMethod(workspace, 'saveStudyFraming', () => ({
      status: 'saved',
      revision: 2,
      current,
      people: [personFor(ADA)],
    }));
    scriptMethod(workspace, 'saveInterviewProtocol', () => ({
      status: 'stale',
      current,
      people: [personFor(ADA)],
    }));
    scriptMethod(workspace, 'saveAnalysisProtocol', () => ({
      status: 'saved',
      revision: 3,
      current: { ...current, revision: 3 },
      people: [personFor(ADA)],
    }));

    const rpc = createResearcherRpc({
      fetchImpl: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.toString(), ORIGIN);
        const headers = new Headers(init?.headers);
        headers.set('Origin', ORIGIN);
        return rpcPOST(new Request(url.toString(), { ...init, headers }));
      },
    });

    expect(
      await rpc.call('createStudy', {
        projectId: 'proj-1',
        studyId: 'study-1',
        name: 'Scoped RPC study',
        idempotencyKey: 'key-0000000000000001',
      }),
    ).toEqual({ status: 'created', studyId: 'study-1', revision: 1 });
    expect(workspace.inputs('createStudy')[0]).toMatchObject({
      actor: ADA,
      projectId: 'proj-1',
      studyId: 'study-1',
      name: 'Scoped RPC study',
      now: expect.any(Number),
    });

    const framing = extractStudyFraming(proto);
    expect(
      await rpc.call('saveStudyFraming', {
        studyId: 'study-1',
        base: framing,
        framing,
        idempotencyKey: 'key-0000000000000002',
      }),
    ).toMatchObject({ status: 'saved', revision: 2 });

    const interview = extractInterviewProtocol(proto);
    expect(
      await rpc.call('saveInterviewProtocol', {
        studyId: 'study-1',
        base: interview,
        interview,
        idempotencyKey: 'key-0000000000000003',
      }),
    ).toMatchObject({ status: 'stale', current: { revision: 2 } });

    const analysis = extractAnalysisProtocol(proto);
    expect(
      await rpc.call('saveAnalysisProtocol', {
        studyId: 'study-1',
        base: analysis,
        analysis,
        idempotencyKey: 'key-0000000000000004',
      }),
    ).toMatchObject({ status: 'saved', revision: 3 });

    // Also verify createResearcherPorts exposes all newly wired browser port methods cleanly.
    const ports = createResearcherPorts({
      fetchImpl: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.toString(), ORIGIN);
        const headers = new Headers(init?.headers);
        headers.set('Origin', ORIGIN);
        return rpcPOST(new Request(url.toString(), { ...init, headers }));
      },
    });
    expect(
      await ports.studies.createStudy({
        projectId: 'proj-1',
        studyId: 'study-2',
        name: 'Via StudiesPort',
        idempotencyKey: 'key-0000000000000005',
      }),
    ).toEqual({ status: 'created', studyId: 'study-2', revision: 1 });
    expect(
      await ports.overview.saveStudyFraming({
        studyId: 'study-1',
        base: framing,
        framing,
        idempotencyKey: 'key-0000000000000006',
      }),
    ).toMatchObject({ status: 'saved', revision: 2 });
    expect(
      await ports.protocol.saveInterviewProtocol({
        studyId: 'study-1',
        base: interview,
        interview,
        idempotencyKey: 'key-0000000000000007',
      }),
    ).toMatchObject({ status: 'stale', current: { revision: 2 } });
    expect(
      await ports.analysis.saveAnalysisProtocol({
        studyId: 'study-1',
        base: analysis,
        analysis,
        idempotencyKey: 'key-0000000000000008',
      }),
    ).toMatchObject({ status: 'saved', revision: 3 });
  });
});
