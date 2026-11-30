// @vitest-environment node

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GeminiProvider } from '@/lib/providers/gemini';
import { makeStudyConfig } from '../fixtures/models';

// The real SDK against a local server: what matters is the request that leaves the process.
let server: http.Server;
let requests: Array<{ url: string; keyHeader: string | undefined }>;

beforeEach(async () => {
  requests = [];
  server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? '', keyHeader: req.headers['x-goog-api-key'] as string | undefined });
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end('{"error":{"code":400,"message":"refused by the test server","status":"INVALID_ARGUMENT"}}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function baseURL(): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/account/gateway/google-ai-studio`;
}

describe('Gemini provider key on each route', () => {
  it('sends the key in the query string through Cloudflare AI Gateway, which does not read the key header', async () => {
    const provider = new GeminiProvider('gemini-3.8-flash', 'synthetic-key', {
      transport: 'cloudflare-gateway',
      baseURL: baseURL(),
      headers: { 'cf-aig-collect-log': 'false' },
    });
    await expect(provider.getInterviewGreeting(makeStudyConfig())).rejects.toThrow();

    expect(requests).toHaveLength(1);
    expect(new URL(requests[0].url, 'http://local').searchParams.get('key')).toBe('synthetic-key');
  });

  it('keeps the key out of the URL on the direct route', async () => {
    const provider = new GeminiProvider('gemini-3.8-flash', 'synthetic-key', {
      transport: 'direct',
      baseURL: baseURL(),
      headers: {},
    });
    await expect(provider.getInterviewGreeting(makeStudyConfig())).rejects.toThrow();

    expect(requests).toHaveLength(1);
    expect(requests[0].url).not.toContain('key=');
    expect(requests[0].keyHeader).toBe('synthetic-key');
  });
});
