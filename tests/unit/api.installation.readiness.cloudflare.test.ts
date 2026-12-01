// @vitest-environment node

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/installation/readiness/route';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
} from '@/lib/accessAuth';
import { createDevAccessJwks, type DevAccessJwks } from '@/lib/accessDevJwks';
import {
  ADA,
  BEN,
  analysisQueue,
  clearInvocation,
  cloudflareEnv,
  installInvocation,
  personFor,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
} from '../fixtures/workerRuntime';

const TEAM = 'inst-team.cloudflareaccess.com';
const AUD = '3'.repeat(64);
const workspace = scriptedWorkspace();

let jwks: DevAccessJwks;
let svcToken: string;
let memberToken: string;
let ownerToken: string;

beforeAll(async () => {
  jwks = await createDevAccessJwks({
    teamDomain: TEAM,
    audience: AUD,
    kid: 'inst-key-1',
  });
  svcToken = await jwks.mintServiceAssertion('cli.access', { aud: AUD });
  memberToken = await jwks.mintEmailAssertion(BEN.email);
  ownerToken = await jwks.mintEmailAssertion(ADA.email);
});

beforeEach(() => {
  workspace.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
  });
  const env = cloudflareEnv({
    [ACCESS_TEAM_DOMAIN_ENV]: TEAM,
    [ACCESS_AUD_ENV]: AUD,
  });
  stubEnv({ ...env, NODE_ENV: 'production' });
  installInvocation(
    {
      ...env,
      WORKSPACE_STORE: workspace.namespace,
      ANALYSIS_QUEUE: analysisQueue,
    },
    { kind: 'address', address: '203.0.113.25' },
  );
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/installation/readiness', () => {
  it('returns non-secret readiness and provider availability to installation owners only', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `https://${TEAM}/cdn-cgi/access/certs`) {
        return Response.json(jwks.jwks, { status: 200 });
      }
      throw new Error(`Unexpected outbound fetch: ${url}`);
    });

    // Unauthenticated -> 401
    const unauth = await GET(new Request('https://study.example.edu/api/installation/readiness'));
    expect(unauth.status).toBe(401);

    // Service token -> 403
    const svcRes = await GET(
      new Request('https://study.example.edu/api/installation/readiness', {
        headers: { [ACCESS_ASSERTION_HEADER]: svcToken },
      }),
    );
    expect(svcRes.status).toBe(403);

    // Regular project member (not installationOwner) -> 403
    scriptMethod(workspace, 'whoAmI', () => ({
      status: 'person',
      person: personFor(BEN, { installationOwner: false }),
      memberships: [],
    }));
    const memberRes = await GET(
      new Request('https://study.example.edu/api/installation/readiness', {
        headers: { [ACCESS_ASSERTION_HEADER]: memberToken },
      }),
    );
    expect(memberRes.status).toBe(403);

    // Installation owner -> 200 with non-secret readiness summary
    scriptMethod(workspace, 'whoAmI', () => ({
      status: 'person',
      person: personFor(ADA, { installationOwner: true }),
      memberships: [],
    }));
    const ownerRes = await GET(
      new Request('https://study.example.edu/api/installation/readiness', {
        headers: { [ACCESS_ASSERTION_HEADER]: ownerToken },
      }),
    );
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.headers.get('cache-control')).toBe('no-store');
    const body = await ownerRes.json();
    expect(body).toMatchObject({
      status: 'readiness',
      ready: true,
      errors: [],
      providers: {
        gemini: true,
        anthropic: false,
        openai: false,
        openrouter: false,
      },
    });
    expect(JSON.stringify(body)).not.toContain('synthetic-gemini-provider-key');
  });
});
