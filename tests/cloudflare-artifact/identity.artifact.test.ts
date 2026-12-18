// Admission identity through the built Worker: cloudflare/worker.ts derives
// the identity from CF-Connecting-IP (and CF-Worker) only, strips reserved
// x-openinterviewer-internal-* headers, and carries the identity in
// AsyncLocalStorage through OpenNext and Next's request handling to
// POST /p/api/consent, whose durable participant session-start budget (200
// started sessions per client key per hour) and subrequest refusal make the
// derived key observable: an exhausted key answers 429, a fresh key 200, and
// a Workers subrequest answers 403.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syntheticProtocol } from '../cloudflare-restart/synthetic.mjs';
import { OWNER_EMAIL, startArtifact, type ArtifactHarness } from './harness';

const CLIENT_LIMIT = 200;

let app: ArtifactHarness;
let linkCode: string;

beforeAll(async () => {
  app = await startArtifact();

  const boot = await fetch(new URL('/api/operator/bootstrap', app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...app.access.operatorHeaders() },
    body: JSON.stringify({ email: OWNER_EMAIL }),
  });
  expect(boot.status).toBe(200);
  await boot.arrayBuffer();

  const rpc = async (method: string, input: Record<string, unknown>) => {
    const res = await fetch(new URL('/api/rpc', app.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...app.access.researcherHeaders() },
      body: JSON.stringify({ method, input }),
    });
    expect(res.status).toBe(200);
    return await res.json() as Record<string, unknown>;
  };

  const projectReply = await rpc('createProject', { name: 'Admission identity project', idempotencyKey: 'proj-id-00000001' });
  const projectId = (projectReply.project as { id: string }).id;
  const studyId = randomUUID();
  const protocol = syntheticProtocol('openai', 'gpt-6.2-sol', 'Admission identity study');
  const saved = await rpc('saveRevision', {
    projectId,
    studyId,
    expectedRevision: 0,
    protocol,
    idempotencyKey: 'rev-id-000000001',
  });
  expect(saved.status).toBe('saved');

  const linkReply = await rpc('createLink', { studyId, label: 'Identity link', expiresAt: null });
  expect(linkReply.status).toBe('created');
  linkCode = new URL(linkReply.url as string).pathname.split('/').pop()!;
});

afterAll(async () => {
  await app?.close();
});

async function freshOffer(): Promise<string> {
  const entered = await fetch(new URL('/p/api/enter', app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.1' },
    body: JSON.stringify({ code: linkCode }),
  });
  expect(entered.status).toBe(200);
  const body = await entered.json() as { status: string; offer: string };
  expect(body.status).toBe('offered');
  return body.offer;
}

async function acceptOffer(headers: Record<string, string>): Promise<Response> {
  const offer = await freshOffer();
  const response = await fetch(new URL('/p/api/consent', app.url), {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ offer, language: 'en' }),
  });
  await response.arrayBuffer();
  return response;
}

async function statuses(requests: Array<Record<string, string>>): Promise<number[]> {
  const seen: number[] = [];
  for (let index = 0; index < requests.length; index += 10) {
    const batch = requests.slice(index, index + 10);
    seen.push(...await Promise.all(batch.map(async (headers) => (await acceptOffer(headers)).status)));
  }
  return seen;
}

/** Spends one client key's whole session-start budget; every attempt must be an admitted 200. */
async function exhaust(headers: Record<string, string>): Promise<void> {
  expect(await statuses(Array.from({ length: CLIENT_LIMIT }, () => headers))).toEqual(Array(CLIENT_LIMIT).fill(200));
}

const address = (value: string) => ({ 'cf-connecting-ip': value });

describe('admission identity in the built Worker', () => {
  it('each valid CF-Connecting-IP has its own session-start budget; equivalent spellings share one', async () => {
    await exhaust(address('198.51.100.10'));
    const limited = await acceptOffer(address('198.51.100.10'));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // The IPv4-mapped IPv6 spelling of the same client is the same key.
    expect((await acceptOffer(address('::ffff:198.51.100.10'))).status).toBe(429);

    // Another address is untouched and can start a session.
    expect((await acceptOffer(address('198.51.100.11'))).status).toBe(200);

    // IPv6: canonical 8-hextet lowercase spelling collapses equivalent forms,
    // while distinct addresses keep independent session-start budgets.
    await exhaust(address('2001:db8:0:0:0:0:0:a'));
    expect((await acceptOffer(address('2001:DB8::A'))).status).toBe(429);
    expect((await acceptOffer(address('2001:db8::b'))).status).toBe(200);
    expect((await acceptOffer(address('2001:db8:0:1::a'))).status).toBe(200);
  });

  it('invalid CF-Connecting-IP values share the unknown bucket, and a forged internal header cannot leave it', async () => {
    const malformed = [
      'not-an-address',
      '198.51.100.20, 198.51.100.21',
      '198.51.100.20:443',
      '[2001:db8::20]',
      '198.51.100.256',
      'fe80::1%eth0',
      '2001:db8::g',
      '2001:db8::1::2',
      'localhost',
      '198.51.100',
    ];
    const invalid = [
      ...malformed,
      ...Array.from({ length: CLIENT_LIMIT - malformed.length }, (_, index) => `999.0.0.${index + 1}`),
    ];
    expect(await statuses(invalid.map(address))).toEqual(Array(CLIENT_LIMIT).fill(200));
    expect((await acceptOffer(address('999.1.1.1'))).status).toBe(429);
    expect((await acceptOffer({
      ...address('198.51.100.20:443'),
      'x-openinterviewer-internal-client-address': '198.51.100.22',
      'x-openinterviewer-internal-identity': JSON.stringify({ kind: 'address', address: '198.51.100.22' }),
      'x-forwarded-for': '198.51.100.22',
      'x-real-ip': '198.51.100.22',
      'x-vercel-forwarded-for': '198.51.100.22',
    })).status).toBe(429);
    expect((await acceptOffer(address('198.51.100.20'))).status).toBe(200);
    expect((await acceptOffer(address('198.51.100.22'))).status).toBe(200);
  });

  it('forged internal or forwarding headers do not change a valid client\'s identity', async () => {
    const exhausted = '198.51.100.30';
    const fresh = '198.51.100.31';
    const claiming = (other: string) => ({
      'x-openinterviewer-internal-client-address': other,
      'x-openinterviewer-internal-identity': JSON.stringify({ kind: 'address', address: other }),
      'X-OpenInterviewer-Internal-Admission': other,
      'x-forwarded-for': other,
      'x-real-ip': other,
      'x-vercel-forwarded-for': other,
    });
    await exhaust(address(exhausted));
    expect((await acceptOffer({ ...address(exhausted), ...claiming(fresh) })).status).toBe(429);
    expect((await acceptOffer({ ...address(fresh), ...claiming(exhausted) })).status).toBe(200);
  });

  it('a Workers subrequest (CF-Worker present) is refused on participant routes regardless of presented address', async () => {
    const response = await acceptOffer({
      ...address('198.51.100.60'),
      'cf-worker': 'caller.example.workers.dev',
    });
    expect(response.status).toBe(403);
    // Direct client at that address was not charged or blocked.
    expect((await acceptOffer(address('198.51.100.60'))).status).toBe(200);
  });

  it('made no refused outbound request', () => {
    expect(app.refused).toEqual([]);
    expect(app.outbound.every((call) => call.url === app.access.certsUrl)).toBe(true);
  });
});
