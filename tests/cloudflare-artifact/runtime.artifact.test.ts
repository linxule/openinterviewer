import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, startArtifact, SYNTHETIC_SECRETS, type ArtifactHarness } from './harness';

let app: ArtifactHarness;

beforeAll(async () => {
  app = await startArtifact();
});

afterAll(async () => {
  await app?.close();
});

const get = (path: string, init?: RequestInit) => fetch(new URL(path, app.url), { redirect: 'manual', ...init });

describe('production artifact runtime', () => {
  it('serves public pages and static assets from the built artifact', async () => {
    for (const path of ['/', '/demo', '/self-host', '/login']) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      await response.arrayBuffer();
    }
  });

  it('proxy protects researcher pages and clears an invalid session cookie', async () => {
    const anonymous = await get('/dashboard');
    expect(anonymous.status).toBe(307);
    expect(anonymous.headers.get('location')).toContain('/login?redirect=%2Fdashboard');
    const invalid = await get('/studies', { headers: { cookie: 'research-auth=forged' } });
    expect(invalid.status).toBe(307);
    expect(invalid.headers.getSetCookie().some((value) => value.startsWith('research-auth=;'))).toBe(true);
  });

  it('signs and verifies the researcher session inside workerd', async () => {
    const login = await get('/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: SYNTHETIC_SECRETS.ADMIN_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = cookieFrom(login, 'research-auth');
    expect(cookie).toBeTruthy();
    expect(login.headers.getSetCookie().join(';')).toMatch(/HttpOnly/i);
    const dashboard = await get('/dashboard', { headers: { cookie: cookie! } });
    expect(dashboard.status).toBe(200);
    await dashboard.arrayBuffer();
    const wrong = await get('/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'not-the-password-0000' }),
    });
    expect(wrong.status).toBe(401);
  });

  it('made no outbound request beyond registered fixtures', () => {
    expect(app.refused).toEqual([]);
  });
});
