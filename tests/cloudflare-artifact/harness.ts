// Starts the prebuilt production Worker in local workerd and guards outbound
// network access: only explicitly registered synthetic fixtures (including the
// Cloudflare Access JWKS endpoint) answer; any other destination (including
// *.upstash.io) is recorded and refused. Before wrangler is loaded it removes
// credential-like variables from this process's environment, so no inherited
// provider or cloud credential can reach wrangler, the runtime or a fixture;
// the Worker receives only the synthetic bindings passed below.
import type { createTestHarness as CreateTestHarness } from 'wrangler';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { CREDENTIAL_NAME, credentialNames, scrubCredentials, scrubNotice } from '../../scripts/cloudflare/credential-env.mjs';
import {
  ACCESS_AUD,
  ACCESS_OPERATOR_AUD,
  ACCESS_TEAM_DOMAIN,
  OWNER_EMAIL,
  createSyntheticAccessIssuer,
} from '../cloudflare-restart/synthetic.mjs';

const ROOT = path.resolve(__dirname, '../..');
export const ARTIFACT_WORKER_DIR = path.join(ROOT, 'dist/cloudflare/artifact/worker');
export const ARTIFACT_CONFIG = path.join(ROOT, 'cloudflare/test/wrangler.artifact.jsonc');

export const SYNTHETIC_SECRETS = {
  PARTICIPANT_TOKEN_SECRET: 'synthetic-participant-secret-000000000000000001',
  RATE_LIMIT_SALT: 'synthetic-rate-limit-salt-00000000000000000001',
  OPERATOR_TOKEN: 'synthetic-operator-token-00000000000000000001',
  OPENAI_API_KEY: 'sk-synthetic-artifact-openai',
  CF_AI_GATEWAY_TOKEN: 'synthetic-artifact-ai-gateway-run-token-0001',
};

export { ACCESS_AUD, ACCESS_OPERATOR_AUD, ACCESS_TEAM_DOMAIN, CREDENTIAL_NAME, OWNER_EMAIL };

/** Names (never values) of credential-like variables in `environment`. */
export function inheritedCredentialNames(environment: Record<string, string | undefined> = process.env): string[] {
  return credentialNames(environment);
}

/**
 * Removes credential-like variables from this process's environment and
 * prints their names (never values). Returns the names removed.
 */
export function scrubInheritedCredentials(): string[] {
  const removed = scrubCredentials(process.env);
  if (removed.length > 0) console.warn(scrubNotice('artifact harness', removed));
  return removed;
}

export type OutboundCall = { url: string; method: string; host: string };
type FixtureHandler = (request: Request) => Promise<Response> | Response;

export type AccessFixture = {
  teamDomain: string;
  audience: string;
  operatorAudience: string;
  certsUrl: string;
  jwks: { keys: ReadonlyArray<Record<string, unknown>> };
  mintPersonAssertion(email?: string, overrides?: Record<string, unknown>): string;
  mintServiceAssertion(commonName?: string, overrides?: Record<string, unknown>): string;
  researcherHeaders(email?: string): Record<string, string>;
  operatorHeaders(operatorToken?: string): Record<string, string>;
};

export type ArtifactHarness = {
  harness: Awaited<ReturnType<typeof CreateTestHarness>>;
  url: string;
  access: AccessFixture;
  outbound: OutboundCall[];
  refused: OutboundCall[];
  setFixture(host: string, handler: FixtureHandler | null): void;
  close(): Promise<void>;
};

// One process-wide outbound guard shared by every harness in this file.
const realFetch = globalThis.fetch;
const harnessOrigins = new Set<string>();
const fixtures = new Map<string, FixtureHandler>();
const outboundLog: OutboundCall[] = [];
const refusedLog: OutboundCall[] = [];
let guardInstalled = false;

function installGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (harnessOrigins.has(url.origin)) return realFetch(request);
    const call = { url: `${url.origin}${url.pathname}`, method: request.method, host: url.host };
    const handler = fixtures.get(url.host);
    if (!handler) {
      refusedLog.push(call);
      return new Response('outbound request refused by artifact test guard', { status: 599 });
    }
    outboundLog.push(call);
    return handler(request);
  }) as typeof fetch;
}

export type StartOptions = {
  vars?: Record<string, string>;
  secrets?: Record<string, string>;
  /** Default synthetic secrets to leave out (applied before `secrets`), e.g. the OpenAI key. */
  omitSecrets?: ReadonlyArray<keyof typeof SYNTHETIC_SECRETS>;
};

export async function startArtifact(overrides: StartOptions = {}): Promise<ArtifactHarness> {
  // Before wrangler is loaded: nothing it reads at import or start time can see a credential.
  scrubInheritedCredentials();
  if (!existsSync(ARTIFACT_WORKER_DIR)) {
    throw new Error('Build the artifact first: npm run build:cloudflare');
  }
  const { createTestHarness } = await import('wrangler');
  installGuard();

  const teamDomain = overrides.vars?.CF_ACCESS_TEAM_DOMAIN ?? ACCESS_TEAM_DOMAIN;
  const audience = overrides.vars?.CF_ACCESS_AUD ?? ACCESS_AUD;
  const operatorAudience = overrides.vars?.CF_ACCESS_OPERATOR_AUD ?? ACCESS_OPERATOR_AUD;
  const issuer = createSyntheticAccessIssuer({ teamDomain, audience, operatorAudience });
  fixtures.set(teamDomain, (request) => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/cdn-cgi/access/certs') {
      return Response.json(issuer.jwks);
    }
    return new Response('unexpected access request', { status: 404 });
  });

  const base: Record<string, string> = { ...SYNTHETIC_SECRETS };
  for (const name of overrides.omitSecrets ?? []) delete base[name];
  const mergedSecrets = { ...base, ...overrides.secrets };
  const harness = await createTestHarness({
    workers: [{
      configPath: ARTIFACT_CONFIG,
      prebuiltWorkerDir: ARTIFACT_WORKER_DIR,
      vars: overrides.vars,
      secrets: mergedSecrets,
    }],
  });
  const listened = await harness.listen();
  const url = String(listened.url);
  const origin = new URL(url).origin;
  harnessOrigins.add(origin);

  const access: AccessFixture = {
    teamDomain,
    audience,
    operatorAudience,
    certsUrl: issuer.certsUrl,
    jwks: issuer.jwks,
    mintPersonAssertion: (email = OWNER_EMAIL, tokenOverrides = {}) => issuer.mintPersonAssertion(email, tokenOverrides),
    mintServiceAssertion: (commonName = 'oi-test-operator.access', tokenOverrides = {}) => issuer.mintServiceAssertion(commonName, tokenOverrides),
    researcherHeaders: (email = OWNER_EMAIL) => ({
      'Cf-Access-Jwt-Assertion': issuer.mintPersonAssertion(email),
    }),
    operatorHeaders: (operatorToken = mergedSecrets.OPERATOR_TOKEN) => ({
      ...(operatorToken ? { Authorization: `Bearer ${operatorToken}` } : {}),
      'Cf-Access-Jwt-Assertion': issuer.mintServiceAssertion(),
    }),
  };

  return {
    harness,
    url,
    access,
    outbound: outboundLog,
    refused: refusedLog,
    setFixture(host, handler) {
      if (handler) fixtures.set(host, handler);
      else fixtures.delete(host);
    },
    async close() {
      fixtures.delete(teamDomain);
      harnessOrigins.delete(origin);
      await harness.close();
    },
  };
}

export function cookieFrom(response: Response, name: string): string | null {
  const values = response.headers.getSetCookie?.() ?? [];
  for (const value of values) {
    const [pair] = value.split(';');
    const [key, ...rest] = pair.split('=');
    if (key.trim() === name) return `${key.trim()}=${rest.join('=')}`;
  }
  return null;
}

export function cookieStartingWith(response: Response, prefix: string): { cookie: string; suffix: string } | null {
  const values = response.headers.getSetCookie?.() ?? [];
  for (const value of values) {
    const [pair] = value.split(';');
    const [key, ...rest] = pair.split('=');
    const trimmed = key.trim();
    if (trimmed.startsWith(prefix)) {
      return { cookie: `${trimmed}=${rest.join('=')}`, suffix: trimmed.slice(prefix.length) };
    }
  }
  return null;
}
