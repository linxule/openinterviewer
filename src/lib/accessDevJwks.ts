// Ephemeral RS256 JWKS and assertion signer for unit/walk/e2e tests and
// loopback `NODE_ENV === 'development'` ONLY.
//
// Strictly unreachable in production Workers:
//  - `src/lib/accessAuth.ts` never imports this module;
//  - every function here refuses when running inside a production environment
//    or a live Worker invocation;
//  - loopback dev sign-in additionally requires `NODE_ENV === 'development'`,
//    no Worker invocation, no Cloudflare edge headers, and a loopback request
//    hostname (`localhost`, `127.0.0.1`, `[::1]`), then verifies its signed
//    RS256 token through the exact same `verifyResearcherAccessAssertion` path.

import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import {
  ACCESS_ASSERTION_HEADER,
  ACCESS_AUD_ENV,
  ACCESS_OPERATOR_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  accessIssuer,
  verifyResearcherAccessAssertion,
  type AccessResearcherAuthResult,
} from './accessAuth';
import { DEV_ACCESS_TEAM_DOMAIN } from './accessUrls';
import { isLocalHostname } from './appBaseUrl';
import { currentWorkerInvocation } from './runtime/workerInvocation';

export { DEV_ACCESS_TEAM_DOMAIN };
export const DEV_ACCESS_AUD = 'devlocal00000000000000000000000000000000000000000000000000000001';
export const DEV_ACCESS_OPERATOR_AUD = 'devlocal00000000000000000000000000000000000000000000000000000002';
export const DEV_PERSONA_HEADER = 'x-oi-dev-persona';

export const DEV_PERSONA_EMAILS = {
  owner: 'ana.silva@uni.example',
  editor: 'ben.okafor@uni.example',
  reader: 'chen.wei@uni.example',
  stranger: 'dana@uni.example',
} as const;

export type DevPersona = keyof typeof DEV_PERSONA_EMAILS;

export type MintAccessAssertionOptions = {
  aud?: string | string[] | null;
  iss?: string | null;
  exp?: number | null;
  nbf?: number;
  iat?: number;
  kid?: string;
  alg?: string;
  claims?: Record<string, unknown>;
};

export type DevAccessJwks = {
  readonly teamDomain: string;
  readonly audience: string;
  readonly operatorAudience: string;
  readonly env: Readonly<Record<string, string>>;
  readonly kid: string;
  readonly jwks: JSONWebKeySet;
  readonly keySet: JWTVerifyGetKey;
  readonly privateKey: CryptoKey;
  mintAssertion(options?: MintAccessAssertionOptions): Promise<string>;
  mintPersonaAssertion(persona: DevPersona, overrides?: Omit<MintAccessAssertionOptions, 'claims'>): Promise<string>;
  mintEmailAssertion(email: string, overrides?: Omit<MintAccessAssertionOptions, 'claims'>): Promise<string>;
  mintServiceAssertion(commonName?: string, overrides?: Omit<MintAccessAssertionOptions, 'claims'>): Promise<string>;
};

function isTestProcess(): boolean {
  return process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
}

/**
 * True in any production build or Worker runtime outside the test runner.
 * Keeps key generation and persona minting strictly unreachable in deployed Workers.
 */
export function isDevJwksForbidden(): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  if (currentWorkerInvocation() !== null && !isTestProcess()) return true;
  return false;
}

function assertDevOrTestAllowed(): void {
  if (isDevJwksForbidden()) {
    throw new Error('accessDevJwks is forbidden in production and Worker runtimes.');
  }
}

export async function createDevAccessJwks(options: {
  teamDomain?: string;
  audience?: string;
  operatorAudience?: string;
  kid?: string;
} = {}): Promise<DevAccessJwks> {
  assertDevOrTestAllowed();
  const teamDomain = options.teamDomain ?? DEV_ACCESS_TEAM_DOMAIN;
  const audience = options.audience ?? DEV_ACCESS_AUD;
  const operatorAudience = options.operatorAudience ?? DEV_ACCESS_OPERATOR_AUD;
  const kid = options.kid ?? 'dev-access-rs256-1';

  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const publicJwk = await exportJWK(publicKey);
  const jwks: JSONWebKeySet = {
    keys: [{ ...publicJwk, kid, alg: 'RS256', use: 'sig' }],
  };
  const keySet = createLocalJWKSet(jwks);
  const defaultIssuer = accessIssuer(teamDomain);

  async function mintAssertion(mintOptions: MintAccessAssertionOptions = {}): Promise<string> {
    assertDevOrTestAllowed();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const payload: JWTPayload = {
      type: 'app',
      ...(mintOptions.claims ?? {}),
    };
    let builder = new SignJWT(payload).setProtectedHeader({
      alg: mintOptions.alg ?? 'RS256',
      kid: mintOptions.kid ?? kid,
    });
    builder = builder.setIssuedAt(mintOptions.iat ?? nowSeconds - 5);
    const exp = mintOptions.exp === undefined ? nowSeconds + 600 : mintOptions.exp;
    if (exp !== null) builder = builder.setExpirationTime(exp);
    const aud = mintOptions.aud === undefined ? audience : mintOptions.aud;
    if (aud !== null) builder = builder.setAudience(aud);
    const iss = mintOptions.iss === undefined ? defaultIssuer : mintOptions.iss;
    if (iss !== null) builder = builder.setIssuer(iss);
    if (mintOptions.nbf !== undefined) builder = builder.setNotBefore(mintOptions.nbf);
    return builder.sign(privateKey);
  }

  return {
    teamDomain,
    audience,
    operatorAudience,
    env: Object.freeze({
      [ACCESS_TEAM_DOMAIN_ENV]: teamDomain,
      [ACCESS_AUD_ENV]: audience,
      [ACCESS_OPERATOR_AUD_ENV]: operatorAudience,
    }),
    kid,
    jwks,
    keySet,
    privateKey,
    mintAssertion,
    mintPersonaAssertion(persona, overrides = {}) {
      return mintAssertion({
        ...overrides,
        claims: { email: DEV_PERSONA_EMAILS[persona], sub: `dev-${persona}` },
      });
    },
    mintEmailAssertion(email, overrides = {}) {
      return mintAssertion({
        ...overrides,
        claims: { email, sub: `dev-${email.toLowerCase()}` },
      });
    },
    mintServiceAssertion(commonName = 'dev-operator-client.access', overrides = {}) {
      return mintAssertion({
        aud: operatorAudience,
        ...overrides,
        claims: { common_name: commonName, sub: '' },
      });
    },
  };
}

let cachedLoopbackJwks: Promise<DevAccessJwks> | null = null;

function loopbackJwks(): Promise<DevAccessJwks> {
  if (!cachedLoopbackJwks) {
    cachedLoopbackJwks = createDevAccessJwks();
  }
  return cachedLoopbackJwks;
}

function isPersona(value: string | null | undefined): value is DevPersona {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DEV_PERSONA_EMAILS, value);
}

/**
 * Loopback-only `next dev` researcher authentication: signs a real RS256
 * assertion for the selected dev persona (or verifies one already on the
 * request) through `verifyResearcherAccessAssertion`. Returns `null` in
 * production, inside any Worker invocation, when Cloudflare edge headers are
 * present, or on any non-loopback request URL.
 */
export async function verifyLoopbackDevResearcherAssertion(
  request: Request,
  options: { persona?: DevPersona; email?: string; allowBearer?: boolean } = {},
): Promise<AccessResearcherAuthResult | null> {
  if (process.env.NODE_ENV !== 'development') return null;
  if (currentWorkerInvocation() !== null) return null;
  if (request.headers.has('cf-connecting-ip') || request.headers.has('cf-worker')) return null;

  let hostname: string;
  try {
    hostname = new URL(request.url).hostname;
  } catch {
    return null;
  }
  if (!isLocalHostname(hostname)) return null;

  const issuer = await loopbackJwks();
  let targetRequest = request;

  if (!request.headers.has(ACCESS_ASSERTION_HEADER) && !(options.allowBearer && request.headers.has('authorization'))) {
    const requestedHeader = request.headers.get(DEV_PERSONA_HEADER)?.trim().toLowerCase();
    const envPersona = process.env.DEV_ACCESS_PERSONA?.trim().toLowerCase();
    const envEmail = process.env.DEV_ACCESS_EMAIL?.trim();
    const token = options.email
      ? await issuer.mintEmailAssertion(options.email)
      : options.persona
        ? await issuer.mintPersonaAssertion(options.persona)
        : envEmail
          ? await issuer.mintEmailAssertion(envEmail)
          : isPersona(requestedHeader)
            ? await issuer.mintPersonaAssertion(requestedHeader)
            : isPersona(envPersona)
              ? await issuer.mintPersonaAssertion(envPersona)
              : await issuer.mintPersonaAssertion('owner');
    const headers = new Headers(request.headers);
    headers.set(ACCESS_ASSERTION_HEADER, token);
    targetRequest = new Request(request.url, { method: request.method, headers });
  }

  return verifyResearcherAccessAssertion(targetRequest, issuer.env, {
    keySetFor: () => issuer.keySet,
    allowBearer: options.allowBearer,
  });
}
