// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST, DELETE } from '@/app/mcp/route';
import { POST as browserRpc } from '@/app/api/rpc/route';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { LIMITS } from '@/lib/mcp/limits';
import { resolveResearcherActor } from '@/lib/researcherActor';
import { RESEARCHER_RPC_METHODS } from '@/lib/storage/methods';
import { ADA, analysisQueue, clearInvocation, cloudflareEnv, installInvocation, memoBy, ORIGIN, scriptedWorkspace, stubEnv, withActorVerifier } from '../fixtures/workerRuntime';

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
afterEach(() => { clearInvocation(); vi.unstubAllEnvs(); });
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
it('bounds declared and streamed requests, rejects invalid JSON, batches and tool parameters before storage', async () => {
  const headers = { authorization: bearer };
  const broken = new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: '{' });
  expect(await (await POST(broken)).json()).toMatchObject({ error: { code: -32700 } });
  const declared = req(rpc('ping')); declared.headers.set('content-length', '262145');
  expect((await POST(declared)).status).toBe(413);
  const bytes = new Uint8Array(150_000);
  const stream = new ReadableStream({ start(c) { c.enqueue(bytes); c.enqueue(bytes); c.close(); } });
  expect((await POST(new Request(ORIGIN + '/mcp', { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit))).status).toBe(413);
  for (const body of [[], Array(17).fill(rpc('ping'))]) expect((await POST(req(body))).status).toBe(400);
  const wrong = await (await POST(req(rpc('tools/call', { name: 'search', arguments: { writes: 'true' } })))).json();
  expect(wrong.error.code).toBe(-32602);
  expect(ws.calls).toHaveLength(0);
});
it('discovers precisely the five tools, every researcher operation, navigable schemas and role-aware aliases', async () => {
  const list = await (await POST(req(rpc('tools/list')))).json();
  expect(list.result.tools.map((t: {name: string}) => t.name)).toEqual(['search','execute','call_operation','list_skills','read_skill']);
  const all = JSON.parse(await tool('search'));
  const names = all.operations.map((o: {name: string}) => o.name);
  expect(names.sort()).toEqual([...Object.keys(RESEARCHER_RPC_METHODS), 'askStudy','saveAskReceipt','listExplorations','getExploration','draftFollowupStudy','readStudyExport'].sort());
  expect(new Set(all.operations.map((op: {alias: string}) => op.alias)).size).toBe(names.length);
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
