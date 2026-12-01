// Access API wire fixture. Store resource IDs and credential digests, never the one-time secret.
import { randomUUID } from 'node:crypto';
import { digest } from './fake-state.mjs';

export const ACCESS_ADMIN = 'fixture-access-only-admin-123456789';
const success = (result) => ({ status: 200, body: { success: true, result } });
const refused = (status) => ({ status, body: { success: false, result: null } });

export function accessApi(state, req, url, text, team) {
  const match = /^\/client\/v4\/accounts\/([^/]+)\/access\/(.+)$/.exec(url.pathname);
  const route = match[2];
  const method = req.method;
  const body = text ? JSON.parse(text) : null;
  (state.accessCalls ??= []).push({ method, route });
  if (req.headers.authorization !== 'Bearer ' + ACCESS_ADMIN || !state.accounts.some((a) => a.id === match[1])) return refused(403);
  const apps = state.accessApps ??= {};
  const tokens = state.serviceTokens ??= [];
  const [resource, id, sub, policyId] = route.split('/');
  if (route === 'organizations' && method === 'GET') return success({ auth_domain: team });
  if (resource === 'service_tokens') {
    const token = tokens.find((t) => t.id === id);
    if (method === 'GET') return success(id ? token : tokens);
    if (method === 'POST' && (!id || (token && sub === 'rotate'))) {
      const current = token ?? { id: randomUUID(), name: body.name, client_id: randomUUID() + '.access' };
      const secret = randomUUID();
      current.digest = digest(secret);
      if (!token) tokens.push(current);
      if (sub === 'rotate' && state.loseRotationReply) {
        delete state.loseRotationReply;
        return { status: 0 };
      }
      return success({ id: current.id, client_id: current.client_id, client_secret: secret });
    }
  }
  if (resource === 'apps') {
    if (!id && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? 1);
      const all = Object.values(apps);
      return { status: 200, body: { success: true, result: all.slice(page - 1, page), result_info: { page, total_pages: all.length } } };
    }
    if (!id && method === 'POST') {
      const app = { ...body, id: randomUUID(), aud: randomUUID().replaceAll('-', ''), policies: [] };
      apps[app.id] = app;
      return success(app);
    }
    const app = apps[id];
    if (!app) return refused(404);
    if (sub === 'policies') {
      if (method === 'GET') return success(app.policies);
      if (method === 'POST') {
        const policy = { ...body, id: randomUUID(), reusable: false };
        app.policies.push(policy);
        return success(policy);
      }
      if (method === 'PUT') {
        const policy = app.policies.find((p) => p.id === policyId);
        return policy ? success(Object.assign(policy, body)) : refused(404);
      }
    }
    if (!sub && method === 'PUT') {
      Object.assign(app, body);
      return success(app);
    }
  }
  return refused(404);
}
