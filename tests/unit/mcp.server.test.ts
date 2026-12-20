// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST, DELETE } from '@/app/mcp/route';
import { POST as browserRpc } from '@/app/api/rpc/route';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { utf8Bytes } from '@/lib/byteSize';
import { sha256Hex } from '@/lib/digest';
import { MAX_BODY_BYTES } from '@/lib/mcp/server';
import { LIMITS } from '@/lib/mcp/limits';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { RESEARCHER_RPC_METHODS } from '@/lib/storage/methods';
import { INTERVIEW_DEADLINE_MS } from '@/lib/providers/shared';
import { hasLoneSurrogate } from '@/lib/stimulus/bridge';
import { makeProtocol } from '../fixtures/protocol';
import {
  extractAnalysisProtocol,
  extractInterviewProtocol,
  extractStudyFraming,
} from '@/lib/protocol/slices';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';
import { ADA, analysisQueue, clearInvocation, cloudflareEnv, installInvocation, memoBy, ORIGIN, personFor, scriptMethod, scriptedWorkspace, stubEnv, withActorVerifier } from '../fixtures/workerRuntime';

const ws = scriptedWorkspace();
let jwks: Awaited<ReturnType<typeof createDevAccessJwks>>;
let bearer: string;
beforeAll(async () => { jwks = await createDevAccessJwks(); bearer = 'Bearer ' + await jwks.mintEmailAssertion(ADA.email); });
function install(overrides: Record<string, string | undefined> = {}) {
  stubEnv({ ...cloudflareEnv(), ...overrides });
  const clean = { ...cloudflareEnv({ ...jwks.env, ...overrides }), WORKSPACE_STORE: ws.namespace, ANALYSIS_QUEUE: analysisQueue };
  installInvocation(withActorVerifier(clean, (request, _env, options) =>
    resolveResearcherActor(request, clean, { ...options, keySetFor: () => jwks.keySet })), null);
}
beforeEach(() => { ws.reset(); install(); });
afterEach(() => { clearInvocation(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function req(value: unknown, authorization: string | null = bearer) {
  return new Request(ORIGIN + '/mcp', { method: 'POST', headers: {
    'content-type': 'application/json', ...(authorization === null ? {} : { authorization }),
  }, body: JSON.stringify(value) });
}
const rpc = (method: string, params = {}, id: number | string = 1) => ({ jsonrpc: '2.0', id, method, params });
async function tool(name: string, args = {}) {
  const res = await POST(req(rpc('tools/call', { name, arguments: args })));
  expect(res.headers.get('cache-control')).toBe('no-store');
  const { result } = await res.json();
  expect(result.isError).toBeUndefined();
  return result.content[0].text as string;
}
const call = async (operation: string, input = {}) => JSON.parse(await tool('call_operation', { operation, input }));

it('counts serialized UTF-8 bytes for direct replies and lets execute project the same data', async () => {
  const input = { studyId: 'study-1', target: { kind: 'study' } };
  const memos = Array.from({ length: 32 }, (_, i) => memoBy(ADA, { id: 'm' + i, text: '' }));
  const reply = { status: 'memos', people: [], memos };
  const textBytes = LIMITS.maxResultBytes - Buffer.byteLength(JSON.stringify(reply));
  for (const memo of memos) memo.text = '猫'.repeat(Math.floor(textBytes / (3 * memos.length)));
  memos[0].text += 'x'.repeat(textBytes % (3 * memos.length));
  ws.reset({ listMemos: () => reply });
  const args = { operation: 'listMemos', input };
  expect(Buffer.byteLength(await tool('call_operation', args))).toBe(LIMITS.maxResultBytes);

  memos[0].text += 'x';
  const response = await (await POST(req(rpc('tools/call', { name: 'call_operation', arguments: args })))).json();
  expect(response.result.isError).toBe(true);
  expect(response.result.content).toEqual([{ type: 'text', text: 'Result exceeds 256 KiB; project, paginate, or slice in execute' }]);
  const projected = JSON.parse(await tool('execute', { code: 'return (await oi.memos.list(args)).memos.length', args: input }));
  expect(projected.result).toBe(reply.memos.length);
});
it('returns a tool error at the direct-call deadline without retrying a delayed write', async () => {
  vi.useFakeTimers();
  const started = Promise.withResolvers<void>();
  const stored = Promise.withResolvers<{ status: 'saved' }>();
  try {
    ws.reset({ setName: () => { started.resolve(); return stored.promise; } });
    const response = POST(req(rpc('tools/call', { name: 'call_operation', arguments: { operation: 'setName', input: { name: 'Ada' } } })));
    await started.promise;
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs);
    const { result } = await (await response).json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/maxWallMs exceeded.*may have committed/);
    expect(ws.methods()).toEqual(['setName']);
  } finally {
    stored.resolve({ status: 'saved' });
    vi.useRealTimers();
  }
});

it('only admits personal Access tokens; caches no refusal, advertises Bearer only on 401', async () => {
  for (const bad of [null, 'Bearer invalid']) {
    const res = await POST(req(rpc('ping'), bad));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="OpenInterviewer MCP"');
    expect(res.headers.get('cache-control')).toBe('no-store');
  }
  const service = await POST(req(rpc('ping'), 'Bearer ' + await jwks.mintServiceAssertion('robot', { aud: jwks.audience })));
  expect(service.status).toBe(403);
  expect(service.headers.get('www-authenticate')).toBeNull();
  expect(service.headers.get('cache-control')).toBe('no-store');
  expect((await browserRpc(req({ method: 'whoAmI' }))).status).toBe(401);
  install({ CF_ACCESS_AUD: undefined });
  expect((await POST(req(rpc('ping')))).status).toBe(503);
  expect(ws.calls).toHaveLength(0);
});
it('negotiates, responds to requests in order, and omits only valid notifications from batches', async () => {
  const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
  const batch = [rpc('initialize', { protocolVersion: '2024-11-05' }, 'a'), notification, null, rpc('ping', {}, 2), rpc('unknown', {}, 3)];
  const result = await (await POST(req(batch))).json();
  expect(result).toHaveLength(4);
  expect(result[0]).toMatchObject({ id: 'a', result: { protocolVersion: '2024-11-05', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'openinterviewer' } } });
  expect(result[1]).toMatchObject({ id: null, error: { code: -32600 } });
  expect(result[2]).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  expect(result[3]).toMatchObject({ id: 3, error: { code: -32601 } });
  const negotiated = await (await POST(req(rpc('initialize')))).json();
  expect(negotiated.result.protocolVersion).toBe('2025-03-26');
  for (const body of [notification, [notification]]) {
    const res = await POST(req(body));
    expect(res.status).toBe(202); expect(await res.text()).toBe('');
  }
  for (const handler of [GET, DELETE]) {
    const res = handler();
    expect([res.status, res.headers.get('allow'), res.headers.get('cache-control')]).toEqual([405, 'POST', 'no-store']);
  }
});
it('bounds declared and streamed requests at 2 MiB, admits bodies above 256 KiB, and keeps results at 256 KiB', async () => {
  expect(MAX_BODY_BYTES).toBe(2_097_152);
  expect(LIMITS.maxResultBytes).toBe(262_144);
  const headers = { authorization: bearer, 'content-type': 'application/json' };
  const broken = new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: '{' });
  expect(await (await POST(broken)).json()).toMatchObject({ error: { code: -32700 } });

  const pingBody = JSON.stringify(rpc('ping'));
  const exact = pingBody + ' '.repeat(2_097_152 - Buffer.byteLength(pingBody));
  expect(Buffer.byteLength(exact)).toBe(2_097_152);
  const exactResponse = await POST(new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: exact }));
  expect(exactResponse.status).toBe(200);
  expect(await exactResponse.json()).toMatchObject({ result: {} });
  expect((await POST(new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: exact + ' ' }))).status).toBe(413);

  const declared = req(rpc('ping')); declared.headers.set('content-length', '2097153');
  expect((await POST(declared)).status).toBe(413);
  const oldCap = req(rpc('ping')); oldCap.headers.set('content-length', '262145');
  expect((await POST(oldCap)).status).toBe(200);

  const chunk = new Uint8Array(1_048_577);
  const stream = new ReadableStream({ start(c) { c.enqueue(chunk); c.enqueue(chunk); c.close(); } });
  expect((await POST(new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit))).status).toBe(413);
  for (const body of [[], Array(17).fill(rpc('ping'))]) expect((await POST(req(body))).status).toBe(400);
  const wrong = await (await POST(req(rpc('tools/call', { name: 'search', arguments: { writes: 'true' } })))).json();
  expect(wrong.error.code).toBe(-32602);
  expect(ws.calls).toHaveLength(0);
});
it('shares one request wall deadline across a batch instead of multiplying MAX_WALL_MS by batch size', async () => {
  vi.useFakeTimers();
  const hanging = new Promise<{ status: 'saved' }>(() => {});
  const started = Promise.withResolvers<void>();
  try {
    ws.reset({ setName: () => { started.resolve(); return hanging; } });
    const batch = Array.from({ length: 16 }, (_, i) =>
      rpc('tools/call', { name: 'call_operation', arguments: { operation: 'setName', input: { name: 'N' + i } } }, i + 1));
    const pending = POST(req(batch)).then(r => r.json());
    await started.promise;
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs + 100);
    const results = await pending;
    expect(results).toHaveLength(16);
    for (const reply of results) {
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/maxWallMs exceeded.*may have committed/);
    }
    expect(ws.methods()).toEqual(['setName']);
  } finally {
    vi.useRealTimers();
  }
});
it('discovers precisely the five tools, every researcher operation, navigable schemas and role-aware aliases', async () => {
  const list = await (await POST(req(rpc('tools/list')))).json();
  expect(list.result.tools.map((t: {name: string}) => t.name)).toEqual(['search','execute','call_operation','list_skills','read_skill']);
  const all = JSON.parse(await tool('search'));
  const names = all.operations.map((o: {name: string}) => o.name);
  expect(names.sort()).toEqual([
    ...Object.keys(RESEARCHER_RPC_METHODS),
    'askStudy','saveAskReceipt','listExplorations','getExploration','draftFollowupStudy','readStudyExport',
    'putStudyStimulus','readStudyStimulus','tryStudy','importInterviews',
  ].sort());
  expect(new Set(all.operations.map((op: {alias: string}) => op.alias)).size).toBe(names.length);
  for (const name of ['putStudyStimulus', 'readStudyStimulus', 'tryStudy']) {
    const found = all.operations.find((op: { name: string }) => op.name === name);
    expect(found.inputSchema).toMatchObject({ type: 'object' });
    expect(found.alias).toMatch(/^oi\./);
  }
  const search = JSON.parse(await tool('search', { query: 'full transcript', category: 'interviews', writes: false }));
  expect(search.operations).toHaveLength(1);
  const [detail] = search.operations;
  expect(detail).toMatchObject({ name: 'readInterview', alias: 'oi.interviews.read', requiredRole: 'read',
    inputSchema: { properties: { studyId: {type: 'string'}, number: {type: 'number'} }, required: expect.arrayContaining(['studyId','number']) } });
  expect(detail.example).toContain('oi.call("readInterview"');
  const variants = detail.replySchema.anyOf.map((ref: { $ref: string }) => search.$defs[ref.$ref.slice('#/$defs/'.length)]);
  expect(variants).toContainEqual(expect.objectContaining({ properties: expect.objectContaining({ status: { const: 'found' }, transcript: expect.anything() }) }));
  expect(ws.calls).toHaveLength(0);
});
it('reads each packed Markdown byte-for-byte, through either skills or resources', async () => {
  const { skills } = JSON.parse(await tool('list_skills'));
  const list = await (await POST(req(rpc('resources/list')))).json();
  expect(skills).toHaveLength(4);
  for (const { slug, uri } of skills) {
    const expected = readFileSync(new URL(`../../skills/${slug}/SKILL.md`, import.meta.url), 'utf8');
    expect(await tool('read_skill', { slug })).toBe(expected);
    expect(list.result.resources).toContainEqual(expect.objectContaining({ uri, mimeType: 'text/markdown' }));
    const got = await (await POST(req(rpc('resources/read', { uri })))).json();
    expect(got.result.contents).toEqual([{ uri, mimeType: 'text/markdown', text: expected }]);
  }
  for (const slug of ['openinterviewer-analysis', 'openinterviewer-codemode']) {
    const source = readFileSync(new URL(`../../skills/${slug}/SKILL.md`, import.meta.url), 'utf8');
    expect(source).toContain('2 MiB');
    expect(source).toContain('256 KiB');
  }
});
it('direct and composed calls inject the person, time and salted budget and reveal a link URL, never a code field', async () => {
  ws.reset({ whoAmI: () => ({ status: 'unknown' }), createLink: input => ({ status: 'created', link: { id: input.linkId } }),
    requestReading: () => ({ status: 'accepted', runId: 'r', generation: 1 }), setName: () => ({ status: 'saved' }) });
  const forged = { actor: { kind: 'operator' }, now: -1, budget: { counters: [] } };
  expect(await call('whoAmI', forged)).toEqual({ status: 'unknown', email: ADA.email });
  const output = JSON.parse(await tool('execute', { code: 'await oi.people.setName({...args, name: "Ann"}); return await oi.readings.request({...args, interviewId: "i", expectedGeneration: 0, idempotencyKey: "reading-key-1234567"});', args: forged }));
  expect(output.stats).toMatchObject({ oiCalls: 2, paidCalls: 1 });
  expect(ws.inputs('setName')[0]).toMatchObject({ actor: ADA, name: 'Ann', now: expect.any(Number) });
  expect(ws.inputs('setName')[0]).not.toHaveProperty('budget');
  const paid = ws.inputs('requestReading')[0];
  expect(paid).toMatchObject({ actor: ADA, budget: { counters: [
    { key: expect.stringMatching(/^[a-f0-9]{64}$/) }, { key: expect.stringMatching(/^[a-f0-9]{64}$/) },
  ] } });
  expect(paid.now).not.toBe(-1);
  const link = await call('createLink', { ...forged, studyId: 's', label: 'Pilot', expiresAt: null });
  expect(Object.keys(link).sort()).toEqual(['link','status','url']);
  expect(link.url).toMatch(new RegExp('^' + ORIGIN + '/p/[A-Za-z0-9_-]{43}$'));
  expect(ws.inputs('createLink')[0]).not.toHaveProperty('code');
});
it('applies deployment readiness to writes and the matching open/draining policy to composed actions', async () => {
  install({ CF_AI_GATEWAY_TOKEN: undefined });
  expect(await call('setName', { name: 'Blocked' })).toMatchObject({ status: 'unavailable' });
  expect(ws.calls).toHaveLength(0);
  install(); ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'draining' }), readStudy: () => ({ status: 'not-found' }) });
  expect(await call('askStudy', { studyId: 's', question: 'What happened?', idempotencyKey: 'key-0123456789abcdef' })).toEqual({ status: 'held', reason: 'maintenance' });
  expect(await call('saveAskReceipt', { studyId: 's', answer: {} })).toMatchObject({ status: 'held' });
  expect(await call('draftFollowupStudy', { studyId: 's', crossCaseId: 'c', patternId: 'p', idempotencyKey: 'key-0123456789abcdef' })).toEqual({ status: 'not-found' });
  expect(ws.methods()).toEqual(['readiness','readiness','readiness','readStudy']);
});
it('never dispatches non-catalog operations or reads a notebook for a nonmember', async () => {
  ws.reset({ readStudy: () => ({ status: 'not-found' }) });
  for (const operation of ['bootstrapOwner', 'readExportInterviews', '__proto__', 'constructor', 'admitResearcherAiRequest']) {
    const response = await (await POST(req(rpc('tools/call', { name: 'call_operation', arguments: { operation } })))).json();
    expect(response.result.isError).toBe(true);
  }
  expect(await call('getExploration', { studyId: 'hidden', answerId: 'answer' })).toEqual({ status: 'not-found' });
  expect(ws.methods()).toEqual(['readStudy']);
});

const PROJECTS_WRITE = {
  status: 'projects' as const,
  projects: [{ id: 'p1', name: 'Fieldwork', owner: personFor(ADA), role: 'write' as const, createdAt: 1, updatedAt: 1 }],
};

it('puts and slices stimuli through bridge authority and stays under MAX_RESULT_BYTES on escaped and emoji HTML', async () => {
  const fullHtml = ('🧪猫"\\\n').repeat(80_000);
  const fullSha = await sha256Hex(fullHtml);
  const putHtml = '<p>猫</p>';
  const putSha = await sha256Hex(putHtml);
  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }) });
  scriptMethod(ws, 'putStudyStimulus', input => ({
    status: 'stored', stimulusId: 'stim-abc', sha256: input.html === putHtml ? putSha : fullSha, byteLength: utf8Bytes(input.html),
  }));
  scriptMethod(ws, 'readStudyStimulus', () => ({
    status: 'found', stimulusId: 'stim-abc', html: fullHtml, sha256: fullSha, byteLength: utf8Bytes(fullHtml), createdAt: 1, createdBy: 'person-1',
  }));
  const forged = { actor: { kind: 'operator' }, now: -1 };
  const invalidInputs = [
    { ...forged, studyId: 's', html: '   ' },
    { ...forged, studyId: 's', html: '<p>a\0b</p>' },
    { ...forged, studyId: 's', html: '<p>\ud800</p>' },
  ];
  for (const input of invalidInputs) expect(await call('putStudyStimulus', input)).toEqual({ status: 'invalid' });
  expect(await call('putStudyStimulus', { ...forged, studyId: 's', html: '猫'.repeat(350_000) })).toEqual({ status: 'too-large' });
  expect(ws.methods()).not.toContain('putStudyStimulus');

  const stored = await tool('execute', {
    code: 'return await oi.stimuli.put(args);', args: { ...forged, studyId: 's', html: putHtml },
  });
  expect(JSON.parse(stored).result).toMatchObject({ status: 'stored', stimulusId: 'stim-abc' });
  expect(ws.inputs('putStudyStimulus')[0]).toMatchObject({ actor: ADA, studyId: 's', html: putHtml, now: expect.any(Number) });

  let offset = 0;
  let joined = '';
  let slices = 0;
  for (;;) {
    const text = await tool('call_operation', { operation: 'readStudyStimulus', input: { ...forged, studyId: 's', stimulusId: 'stim-abc', offset } });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(LIMITS.maxResultBytes);
    const page = JSON.parse(text);
    expect(page).toMatchObject({ status: 'found', stimulusId: 'stim-abc', totalChars: fullHtml.length, byteLength: utf8Bytes(fullHtml) });
    expect(hasLoneSurrogate(page.html)).toBe(false);
    joined += page.html;
    slices += 1;
    if (page.nextOffset === null) break;
    offset = page.nextOffset;
  }
  expect(slices).toBeGreaterThan(2);
  expect(joined).toBe(fullHtml);

  const capped = await call('readStudyStimulus', { studyId: 's', stimulusId: 'stim-abc', offset: 0, limit: 2 });
  expect(capped).toMatchObject({ html: '🧪猫', nextOffset: 3 });
  const midPair = await call('readStudyStimulus', { studyId: 's', stimulusId: 'stim-abc', offset: 1 });
  expect(midPair.offset).toBe(2);
  expect(midPair.html.startsWith('猫')).toBe(true);
  expect(hasLoneSurrogate(midPair.html)).toBe(false);
  expect(await call('readStudyStimulus', { studyId: 's', stimulusId: 'bad id' })).toEqual({ status: 'invalid' });
});

it('runs tryStudy through call_operation for unsaved and saved drafts with greeting/interview budgets and no writes to interviews', async () => {
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => PROJECTS_WRITE);
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push(JSON.parse(await request.text()));
    return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('Opening question?'), { model: 'gemini-4-carbon-001' }));
  }));
  const protocol = makeProtocol();
  const opening = await call('tryStudy', { protocol, language: 'en', turns: [], minutesSinceStart: 0 });
  expect(opening).toMatchObject({ status: 'reply', reply: { text: 'Opening question?', concludes: false } });
  expect(ws.methods()).toEqual(['readiness', 'listProjects', 'admitResearcherAiRequest']);
  expect(ws.inputs('admitResearcherAiRequest')[0]).toMatchObject({ operation: 'greeting' });

  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => PROJECTS_WRITE);
  scriptMethod(ws, 'readStudy', () => ({ status: 'not-found' }));
  const next = await call('tryStudy', {
    studyId: 'unsaved-study', protocol, language: 'en', minutesSinceStart: 3,
    turns: [{ role: 'participant', text: 'A pilot answer.' }],
  });
  expect(next).toMatchObject({ status: 'reply' });
  expect(ws.inputs('admitResearcherAiRequest')[0]).toMatchObject({ operation: 'interview' });

  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => ({ status: 'projects', projects: [{ ...PROJECTS_WRITE.projects[0], role: 'read' as const }] }));
  expect(await call('tryStudy', { protocol, language: 'en', turns: [], minutesSinceStart: 0 })).toEqual({
    status: 'forbidden', error: 'You cannot start a study in this workspace.',
  });
  expect(ws.inputs('admitResearcherAiRequest')).toEqual([]);

  ws.reset({ readiness: () => ({ status: 'ready', maintenance: 'open' }), admitResearcherAiRequest: () => ({ status: 'admitted' }) });
  scriptMethod(ws, 'listProjects', () => PROJECTS_WRITE);
  const openaiDraft = makeProtocol({
    models: { ...protocol.models, interview: { provider: 'openai', model: 'gpt-unconfigured-test' } },
  });
  expect(await call('tryStudy', { protocol: openaiDraft, language: 'en', turns: [], minutesSinceStart: 0 })).toEqual({
    status: 'provider-unconfigured',
  });
  expect(bodies).toHaveLength(2);
});

it('gives direct call_operation tryStudy the 60s deadline and aborts its provider fetch, while execute keeps 25s and also aborts', async () => {
  const fetchSignals: AbortSignal[] = [];
  let fetchStarted = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    fetchSignals.push(request.signal);
    fetchStarted.resolve();
    return new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
  }));
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => PROJECTS_WRITE);
  const protocol = makeProtocol();

  vi.useFakeTimers();
  try {
    let directSettled = false;
    const directPending = POST(req(rpc('tools/call', {
      name: 'call_operation',
      arguments: { operation: 'tryStudy', input: { protocol, language: 'en', turns: [], minutesSinceStart: 0 } },
    }))).then(r => r.json()).then(body => { directSettled = true; return body; });
    await fetchStarted.promise;
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs + 100);
    expect(directSettled).toBe(false);
    expect(fetchSignals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(INTERVIEW_DEADLINE_MS - LIMITS.maxWallMs);
    const directBody = await directPending;
    expect(directBody.result.isError).toBeUndefined();
    expect(JSON.parse(directBody.result.content[0].text)).toEqual({ status: 'timeout' });
    expect(fetchSignals[0].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }

  fetchSignals.length = 0;
  fetchStarted = Promise.withResolvers<void>();
  vi.useFakeTimers();
  try {
    let execSettled = false;
    const execPending = POST(req(rpc('tools/call', {
      name: 'execute',
      arguments: { code: 'return await oi.studies.try(args);', args: { protocol, language: 'en', turns: [], minutesSinceStart: 0 } },
    }))).then(r => r.json()).then(body => { execSettled = true; return body; });
    await fetchStarted.promise;
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs + 100);
    const execBody = await execPending;
    expect(execSettled).toBe(true);
    expect(fetchSignals[0].aborted).toBe(true);
    expect(execBody.result.isError).toBeUndefined();
    expect(JSON.parse(execBody.result.content[0].text).result).toEqual({ status: 'timeout' });
  } finally {
    vi.useRealTimers();
  }

  // Storage delay before provider start is deducted from the true outer deadlineAt, and
  // a batch containing direct tryStudy still caps execute's oi.studies.try to 25s.
  fetchSignals.length = 0;
  fetchStarted = Promise.withResolvers<void>();
  const listProjectsStarted = Promise.withResolvers<void>();
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
    listProjects: () => {
      listProjectsStarted.resolve();
      return new Promise(resolve => setTimeout(() => resolve(PROJECTS_WRITE), 5_000));
    },
  });
  vi.useFakeTimers();
  try {
    const delayedPending = POST(req(rpc('tools/call', {
      name: 'call_operation',
      arguments: { operation: 'tryStudy', input: { protocol, language: 'en', turns: [], minutesSinceStart: 0 } },
    }))).then(r => r.json());
    await listProjectsStarted.promise;
    await vi.advanceTimersByTimeAsync(5_000);
    await fetchStarted.promise;
    // Only 55s remains after the 5s listProjects RPC, so advancing 55s reaches the 60s outer deadline.
    await vi.advanceTimersByTimeAsync(INTERVIEW_DEADLINE_MS - 5_000);
    const delayedBody = await delayedPending;
    expect(delayedBody.result.isError).toBeUndefined();
    expect(JSON.parse(delayedBody.result.content[0].text)).toEqual({ status: 'timeout' });
    expect(fetchSignals[0].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }

  fetchSignals.length = 0;
  fetchStarted = Promise.withResolvers<void>();
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => PROJECTS_WRITE);
  vi.useFakeTimers();
  try {
    let mixedExecSettled = false;
    const mixedBatch = [
      rpc('tools/call', { name: 'call_operation', arguments: { operation: 'whoAmI', input: {} } }, 1),
      rpc('tools/call', {
        name: 'execute',
        arguments: { code: 'return await oi.studies.try(args);', args: { protocol, language: 'en', turns: [], minutesSinceStart: 0 } },
      }, 2),
      rpc('tools/call', {
        name: 'call_operation',
        arguments: { operation: 'tryStudy', input: { protocol, language: 'en', turns: [], minutesSinceStart: 0 } },
      }, 3),
    ];
    // Replace fetch for the 3rd call (call_operation tryStudy) with a quick valid reply after the 2nd (execute) times out at 25s.
    let callIndex = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      callIndex += 1;
      if (callIndex === 1) {
        fetchSignals.push(request.signal);
        fetchStarted.resolve();
        return new Promise<Response>((_resolve, reject) => {
          request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        });
      }
      return Promise.resolve(Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('Quick reply.'), { model: 'gemini-4-carbon-001' })));
    }));
    const mixedPending = POST(req(mixedBatch)).then(r => r.json()).then(body => { mixedExecSettled = true; return body; });
    await fetchStarted.promise;
    await vi.advanceTimersByTimeAsync(LIMITS.maxWallMs + 100);
    const mixedResults = await mixedPending;
    expect(mixedExecSettled).toBe(true);
    expect(fetchSignals[0].aborted).toBe(true);
    expect(mixedResults[1].result.isError).toBeUndefined();
    expect(JSON.parse(mixedResults[1].result.content[0].text).result).toEqual({ status: 'timeout' });
    expect(JSON.parse(mixedResults[2].result.content[0].text)).toMatchObject({ status: 'reply' });
  } finally {
    vi.useRealTimers();
  }
});

it('exposes createStudy and scoped slice saves (saveStudyFraming, saveInterviewProtocol, saveAnalysisProtocol) through MCP aliases', async () => {
  const proto = makeProtocol();
  const rev2 = { studyId: 's-new', revision: 2, createdAt: 2, createdBy: { by: personFor(ADA).id }, protocol: proto };
  scriptMethod(ws, 'createStudy', (input) => ({ status: 'created', studyId: input.studyId, revision: 1 }));
  scriptMethod(ws, 'saveStudyFraming', () => ({ status: 'saved', revision: 2, current: rev2, people: [personFor(ADA)] }));
  scriptMethod(ws, 'saveInterviewProtocol', () => ({ status: 'saved', revision: 3, current: { ...rev2, revision: 3 }, people: [personFor(ADA)] }));
  scriptMethod(ws, 'saveAnalysisProtocol', () => ({ status: 'saved', revision: 4, current: { ...rev2, revision: 4 }, people: [personFor(ADA)] }));

  const exec = JSON.parse(await tool('execute', {
    code: `
      const created = await oi.studies.create({ projectId: 'p1', studyId: 's-new', name: 'New study', idempotencyKey: 'key-create-000000001' });
      const framing = await oi.studies.saveFraming({ studyId: 's-new', base: args.framing, framing: args.framing, idempotencyKey: 'key-frame-0000000001' });
      const iproto = await oi.studies.saveInterviewProtocol({ studyId: 's-new', base: args.interview, interview: args.interview, idempotencyKey: 'key-ip-0000000000001' });
      const aproto = await oi.studies.saveAnalysisProtocol({ studyId: 's-new', base: args.analysis, analysis: args.analysis, idempotencyKey: 'key-ap-0000000000001' });
      return { created: created.status, revisions: [framing.revision, iproto.revision, aproto.revision] };
    `,
    args: {
      framing: extractStudyFraming(proto),
      interview: extractInterviewProtocol(proto),
      analysis: extractAnalysisProtocol(proto),
    },
  }));

  expect(exec.result).toEqual({ created: 'created', revisions: [2, 3, 4] });
  expect(ws.inputs('createStudy')[0]).toMatchObject({
    actor: ADA,
    projectId: 'p1',
    studyId: 's-new',
    name: 'New study',
    now: expect.any(Number),
  });
});
