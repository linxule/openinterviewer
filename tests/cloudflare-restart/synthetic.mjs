// Synthetic values shared by the artifact, restart and browser-artifact lanes.
// None of these is a real credential; the Worker receives them as secret
// bindings only, and Node built-ins only are used so sandboxed launcher tests
// run without external packages.
import crypto from 'node:crypto';

export const SECRETS = Object.freeze({
  PARTICIPANT_TOKEN_SECRET: 'restart-lane-participant-secret-0000000001',
  RATE_LIMIT_SALT: 'restart-lane-rate-limit-salt-000000000001',
  OPERATOR_TOKEN: 'restart-lane-operator-token-0000000000000001',
  OPENAI_API_KEY: 'sk-restart-lane-synthetic',
  CF_AI_GATEWAY_TOKEN: 'restart-lane-ai-gateway-run-token-000000001',
});

/** Matches cloudflare/test/wrangler.artifact.jsonc. */
export const ACCESS_TEAM_DOMAIN = 'oi-test.cloudflareaccess.com';
export const ACCESS_AUD = 'a111111111111111111111111111111111111111111111111111111111111111';
export const ACCESS_OPERATOR_AUD = 'b222222222222222222222222222222222222222222222222222222222222222';
export const ACCESS_CERTS_URL = `https://${ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
export const OWNER_EMAIL = 'ana.silva@uni.example';

/** The gateway path of OpenAI Responses under cloudflare/test/wrangler.artifact.jsonc's synthetic gateway. */
export const OPENAI_GATEWAY_URL = 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/oi-artifact-test/openai/responses';

/** The study's explicit OpenAI model; the fixture reports serving this snapshot. */
export const STUDY_MODEL = 'gpt-6.2-sol';
export const SERVED_MODEL = 'gpt-6.2-sol-2026-09-01';

/** Lines the runner prints on stdout; everything else it prints is diagnostic. */
export const READY_PREFIX = 'RESTART-RUNNER-READY ';
export const FAILED_PREFIX = 'RESTART-RUNNER-FAILED ';
export const HELD_PREFIX = 'RESTART-RUNNER-HELD ';

/** Plain wire-format 6.0 protocol for black-box artifact and restart tests (shares no app module). */
export function syntheticProtocol(provider, model, name = `Synthetic ${provider} study`) {
  const choice = { provider, model };
  return {
    name,
    description: 'Synthetic fixture study.',
    researchQuestion: 'How do people resume research after a break?',
    topicAreas: ['resuming work'],
    languages: ['en'],
    consent: {
      label: { en: 'Research consent' },
      blocks: [{ text: { en: 'This synthetic study records your answers for research purposes.' } }],
      acceptLabel: { en: 'I consent — begin the interview' },
    },
    guide: [
      { id: 'q1', kind: 'question', text: 'How do you return to a saved document?', probes: [] },
    ],
    instructions: [
      { title: 'How to ask', text: 'Ask one short question at a time.' },
    ],
    thankYou: { en: 'Thank you for participating.' },
    voice: 'off',
    unfinished: 'discard',
    models: {
      interview: choice,
      reading: choice,
      crossCase: choice,
      explore: choice,
    },
    conversationReasoning: 'low',
    reading: {
      focus: 'Identify passages that answer the research question.',
      codebook: [],
      language: 'en',
    },
  };
}

/**
 * Ephemeral RS256 JWKS and assertion signer using Node built-in crypto only.
 * Accepts an exported `{ publicJwk, privateJwk }` pair when a multi-process
 * restart test needs two runner processes to verify tokens under one keypair.
 */
export function createSyntheticAccessIssuer(options = {}) {
  const teamDomain = options.teamDomain ?? ACCESS_TEAM_DOMAIN;
  const audience = options.audience ?? ACCESS_AUD;
  const operatorAudience = options.operatorAudience ?? ACCESS_OPERATOR_AUD;
  const kid = options.kid ?? 'oi-test-rs256-1';
  const issuer = `https://${teamDomain}`;

  const keys = options.keyPair
    ? {
        publicKey: crypto.createPublicKey({ key: options.keyPair.publicJwk, format: 'jwk' }),
        privateKey: crypto.createPrivateKey({ key: options.keyPair.privateJwk, format: 'jwk' }),
      }
    : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

  const publicJwk = { ...keys.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const jwks = Object.freeze({ keys: [Object.freeze(publicJwk)] });

  function mintAssertion(claims = {}, overrides = {}) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = {
      alg: overrides.alg ?? 'RS256',
      typ: 'JWT',
      kid: overrides.kid ?? kid,
    };
    const payload = {
      type: 'app',
      iat: overrides.iat ?? nowSeconds - 5,
      ...(overrides.exp === null ? {} : { exp: overrides.exp ?? nowSeconds + 3600 }),
      ...(overrides.aud === null ? {} : { aud: overrides.aud ?? audience }),
      ...(overrides.iss === null ? {} : { iss: overrides.iss ?? issuer }),
      ...(overrides.nbf === undefined ? {} : { nbf: overrides.nbf }),
      ...claims,
    };
    const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = crypto.sign('sha256', Buffer.from(signingInput), keys.privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
  }

  return {
    teamDomain,
    audience,
    operatorAudience,
    certsUrl: `https://${teamDomain}/cdn-cgi/access/certs`,
    kid,
    jwks,
    exportKeyPair() {
      return {
        publicJwk: keys.publicKey.export({ format: 'jwk' }),
        privateJwk: keys.privateKey.export({ format: 'jwk' }),
      };
    },
    mintAssertion,
    mintPersonAssertion(email = OWNER_EMAIL, overrides = {}) {
      return mintAssertion({ email, sub: `person-${email.toLowerCase()}` }, overrides);
    },
    mintServiceAssertion(commonName = 'oi-test-operator.access', overrides = {}) {
      return mintAssertion({ common_name: commonName, sub: '' }, { aud: operatorAudience, ...overrides });
    },
  };
}
