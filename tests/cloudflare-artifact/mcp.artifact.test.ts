// The prebuilt OpenNext route, Access RS256 verification, Code Mode and the
// SQLite workspace run in workerd. Only the synthetic Access JWKS may leave it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { OWNER_EMAIL, startArtifact, type ArtifactHarness } from './harness';

let app: ArtifactHarness;
beforeAll(async () => { app = await startArtifact(); });
afterAll(async () => { await app?.close(); });

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(new URL('/mcp', app.url), {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}
it('negotiates bearer auth and executes a researcher workflow without a sandbox-originated network request', async () => {
  const ping = { jsonrpc: '2.0', method: 'ping', id: 1 };
  const signedOut = await post(ping);
  expect(signedOut.status).toBe(401);
  expect(signedOut.headers.get('www-authenticate')).toBe('Bearer realm="OpenInterviewer MCP"');
  await signedOut.arrayBuffer();
  const forbidden = await post(ping, { authorization: 'Bearer ' + app.access.mintServiceAssertion('robot', {aud: app.access.audience}) });
  expect(forbidden.status).toBe(403); await forbidden.arrayBuffer();
  const bearer = { authorization: 'Bearer ' + app.access.mintPersonAssertion() };
  const init = await post([{ jsonrpc: '2.0', method: 'initialize', id: 2 }, { jsonrpc: '2.0', method: 'notifications/initialized' }], bearer);
  expect(await init.json()).toMatchObject([{ id: 2, result: { protocolVersion: '2025-03-26' } }]);
  const boot = await fetch(new URL('/api/operator/bootstrap', app.url), {
    method: 'POST', headers: { 'content-type': 'application/json', ...app.access.operatorHeaders() },
    body: JSON.stringify({ email: OWNER_EMAIL }),
  });
  expect(boot.status).toBe(200); await boot.arrayBuffer();
  const execute = async (code: string) => {
    const response = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'execute', arguments: { code } } }, bearer);
    expect(response.status).toBe(200);
    return (await response.json() as {result: {isError?: boolean; content: [{text: string}]}}).result;
  };
  const created = await execute(`
    const saved = await oi.projects.create({name:"Fieldwork"});
    if (saved.status !== "created") return saved;
    const {projects} = await oi.call("listProjects", {});
    return projects.filter(p => p.id === saved.project.id).map(({name,role}) => ({name,role}));
  `);
  expect(created.isError).toBeUndefined();
  expect(JSON.parse(created.content[0].text)).toMatchObject({ result: [{ name: 'Fieldwork', role: 'owner' }], stats: { oiCalls: 2, paidCalls: 0 } });
  // JWKS discovery is host authentication, not a guest capability.
  const before = app.outbound.length;
  const noNetwork = await execute('return typeof fetch;');
  expect(JSON.parse(noNetwork.content[0].text).result).toBe('undefined');
  const denied = await execute('return await fetch("https://unused.invalid/");');
  expect(denied).toMatchObject({ isError: true, content: [{ text: 'Unknown name: fetch' }] });
  expect(app.outbound.length).toBe(before);
  expect(app.outbound.every(call => call.url === app.access.certsUrl)).toBe(true);
  expect(app.refused).toEqual([]);
});
