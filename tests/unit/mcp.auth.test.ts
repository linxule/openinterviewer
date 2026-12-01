// @vitest-environment node
import { beforeAll, expect, it, vi } from 'vitest';
import { ACCESS_ASSERTION_HEADER, verifyResearcherAccessAssertion } from '@/lib/accessAuth';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { resolveResearcherActor } from '@/lib/researcherActor';

let issuer: Awaited<ReturnType<typeof createDevAccessJwks>>;
beforeAll(async () => { issuer = await createDevAccessJwks(); });
function request(token: string, assertion?: string) {
  return new Request('https://study.example/mcp', { headers: {
    authorization: token, ...(assertion === undefined ? {} : { [ACCESS_ASSERTION_HEADER]: assertion }),
  } });
}
it('opts in only on the personal MCP path; an Access assertion takes precedence over Bearer', async () => {
  const personal = await issuer.mintPersonaAssertion('reader');
  const service = await issuer.mintServiceAssertion('robot', { aud: issuer.audience });
  const req = request(`bEaReR ${personal}`);
  const keys = { keySetFor: () => issuer.keySet };
  const options = { ...keys, allowBearer: true };
  expect(await verifyResearcherAccessAssertion(req, issuer.env, keys)).toMatchObject({ status: 'unauthenticated' });
  expect(await resolveResearcherActor(req, issuer.env, options)).toMatchObject({ status: 'person' });
  expect(await verifyResearcherAccessAssertion(request(`Bearer ${personal}`, service), issuer.env, options)).toEqual({ status: 'service-token' });
  expect(await verifyResearcherAccessAssertion(request(`Bearer ${personal}`, 'invalid'), issuer.env, options)).toMatchObject({ status: 'unauthenticated' });
});
it('rejects malformed, oversized, expired, premature, wrong-audience and wrong-issuer bearer credentials', async () => {
  const options = { keySetFor: () => issuer.keySet, allowBearer: true };
  for (const header of ['Basic xx', 'Bearer a b', 'Bearer ' + 'x'.repeat(16_385),
    ...await Promise.all([{ exp: 1 }, { nbf: 4e9 }, { aud: 'wrong' }, { iss: 'https://other.example' }].map(
      async overrides => `Bearer ${await issuer.mintPersonaAssertion('reader', overrides)}`,
    ))]) {
    expect(await verifyResearcherAccessAssertion(request(header), issuer.env, options)).toMatchObject({ status: 'unauthenticated' });
  }
});
it('never silently mints a loopback persona to replace an invalid bearer', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  try {
    expect(await resolveResearcherActor(new Request('http://localhost/mcp', { headers: { authorization: 'Bearer invalid' } }), {}, { allowBearer: true })).toEqual({ status: 'unauthenticated' });
  } finally { vi.unstubAllEnvs(); }
});
