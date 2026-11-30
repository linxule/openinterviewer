// @vitest-environment node

import * as jose from 'jose';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SESSION_AUDIENCE,
  SESSION_TOKEN_TYPE,
  SESSION_TOKEN_VERSION,
  TOKEN_ISSUER,
  createSessionToken,
  verifySessionToken,
} from '@/lib/auth';

const sessionSecret = 'session-test-secret-value-1234567890';
const adminPassword = 'admin-password-should-never-verify-tokens';

describe('researcher session tokens', () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = sessionSecret;
    process.env.ADMIN_PASSWORD = adminPassword;
  });

  afterEach(() => {
    delete process.env.SESSION_SECRET;
    delete process.env.ADMIN_PASSWORD;
  });

  it('verifies issuer, audience, algorithm, and type', async () => {
    const token = await createSessionToken();
    const result = await verifySessionToken(token);
    expect(result.valid).toBe(true);
    expect(result.issuedAt).toEqual(expect.any(Number));
  });

  it('rejects a session shape without the current version, type or issue time', async () => {
    const secret = new TextEncoder().encode(sessionSecret);
    const sign = (payload: Record<string, unknown>, issuedAt = true) => {
      const jwt = new jose.SignJWT(payload)
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(TOKEN_ISSUER)
        .setAudience(SESSION_AUDIENCE)
        .setExpirationTime('1h');
      return (issuedAt ? jwt.setIssuedAt() : jwt).sign(secret);
    };

    await expect(verifySessionToken(await sign({ type: SESSION_TOKEN_TYPE })))
      .resolves.toEqual({ valid: false });
    await expect(verifySessionToken(await sign({
      type: SESSION_TOKEN_TYPE,
      version: SESSION_TOKEN_VERSION + 1,
    }))).resolves.toEqual({ valid: false });
    await expect(verifySessionToken(await sign({
      type: 'participant-session',
      version: SESSION_TOKEN_VERSION,
    }))).resolves.toEqual({ valid: false });
    await expect(verifySessionToken(await sign({
      type: SESSION_TOKEN_TYPE,
      version: SESSION_TOKEN_VERSION,
    }, false))).resolves.toEqual({ valid: false });
  });

  it('rejects a well-formed session issued for another audience or by another issuer', async () => {
    const secret = new TextEncoder().encode(sessionSecret);
    const sign = (issuer: string, audience: string) => new jose.SignJWT({
      type: SESSION_TOKEN_TYPE,
      version: SESSION_TOKEN_VERSION,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);

    await expect(verifySessionToken(await sign(TOKEN_ISSUER, SESSION_AUDIENCE))).resolves.toMatchObject({ valid: true });
    await expect(verifySessionToken(await sign(TOKEN_ISSUER, 'openinterviewer:participant-session')))
      .resolves.toEqual({ valid: false });
    await expect(verifySessionToken(await sign('someone-else', SESSION_AUDIENCE))).resolves.toEqual({ valid: false });
  });

  it('never accepts a token signed with ADMIN_PASSWORD', async () => {
    const token = await new jose.SignJWT({ type: SESSION_TOKEN_TYPE })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(TOKEN_ISSUER)
      .setAudience(SESSION_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(adminPassword));

    await expect(verifySessionToken(token)).resolves.toEqual({ valid: false });
  });
});
