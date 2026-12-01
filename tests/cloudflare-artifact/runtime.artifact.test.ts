import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSyntheticAccessIssuer } from '../cloudflare-restart/synthetic.mjs';
import { startArtifact, type ArtifactHarness } from './harness';

let app: ArtifactHarness;

beforeAll(async () => {
  app = await startArtifact();
});

afterAll(async () => {
  await app?.close();
});

const get = (path: string, init?: RequestInit) => fetch(new URL(path, app.url), { redirect: 'manual', ...init });

describe('production artifact runtime', () => {
  it('serves public pages and redirects /login to /studies; removed 5.x surfaces are absent', async () => {
    for (const path of ['/', '/demo', '/self-host']) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      await response.arrayBuffer();
    }
    const login = await get('/login');
    expect(login.status).toBe(307);
    expect(login.headers.get('location')).toBe('/studies');
    await login.arrayBuffer();

    for (const removed of ['/dashboard', '/setup', '/settings', '/consent', '/interview', '/synthesis', '/export']) {
      const response = await get(removed);
      expect(response.status, removed).toBe(404);
      await response.arrayBuffer();
    }
    const oldAuth = await get('/api/auth', { method: 'POST' });
    expect(oldAuth.status).toBe(404);
    await oldAuth.arrayBuffer();
  });

  it('rewrites only 43-character participant link codes to /p with no-referrer, leaving /p/interview distinct', async () => {
    const code = 'A'.repeat(43);
    const linkEntry = await get(`/p/${code}`);
    expect(linkEntry.status).toBe(200);
    expect(linkEntry.headers.get('referrer-policy')).toBe('no-referrer');
    await linkEntry.arrayBuffer();

    const interviewPage = await get('/p/interview');
    expect(interviewPage.status).toBe(200);
    await interviewPage.arrayBuffer();

    const shortPath = await get('/p/short-code');
    expect(shortPath.status).toBe(404);
    await shortPath.arrayBuffer();
  });

  it('proxy verifies Cloudflare Access RS256 assertions inside workerd and refuses anonymous, forged and service tokens', async () => {
    for (const protectedPath of ['/studies', '/projects/p-1', '/installation']) {
      const anonymous = await get(protectedPath);
      expect(anonymous.status, protectedPath).toBe(401);
      expect(anonymous.headers.get('cache-control')).toBe('no-store');
      await anonymous.arrayBuffer();
    }

    const attacker = createSyntheticAccessIssuer({
      teamDomain: app.access.teamDomain,
      audience: app.access.audience,
      operatorAudience: app.access.operatorAudience,
    });
    const forged = await get('/studies', {
      headers: { 'Cf-Access-Jwt-Assertion': attacker.mintPersonAssertion() },
    });
    expect(forged.status).toBe(401);
    await forged.arrayBuffer();

    // An operator-audience assertion fails audience verification (401).
    const operatorAudOnPage = await get('/studies', {
      headers: { 'Cf-Access-Jwt-Assertion': app.access.mintServiceAssertion() },
    });
    expect(operatorAudOnPage.status).toBe(401);
    await operatorAudOnPage.arrayBuffer();

    // A service-token assertion issued for the researcher application audience is refused as non-personal (403).
    const serviceTokenOnPage = await get('/studies', {
      headers: { 'Cf-Access-Jwt-Assertion': app.access.mintServiceAssertion('oi-test-operator.access', { aud: app.access.audience }) },
    });
    expect(serviceTokenOnPage.status).toBe(403);
    await serviceTokenOnPage.arrayBuffer();

    const authenticated = await get('/studies', {
      headers: app.access.researcherHeaders(),
    });
    expect(authenticated.status).toBe(200);
    await authenticated.arrayBuffer();
  });

  it('made no outbound request beyond registered fixtures', () => {
    expect(app.refused).toEqual([]);
  });
});
