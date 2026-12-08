// pages leave the Worker marked no-transform, so the edge adds no script to
// them, and compressed by the Worker itself. Runs in workerd, whose Response
// the production entry uses. That the entry applies it to a real page is
// checked against the built bundle in tests/e2e-cloudflare/smoke.spec.ts.
import { describe, expect, it } from 'vitest';
import { untransformed } from '../../cloudflare/untransformed';

const PAGE = '<!DOCTYPE html><html><body><h1>Consent to take part</h1></body></html>';

function page(headers: Record<string, string> = {}) {
  const response = new Response(PAGE, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(PAGE.length), ...headers },
  });
  return untransformed(response);
}

describe('untransformed pages', () => {
  it('marks a page no-transform beside its own caching, gzips it, and keeps the words', async () => {
    const response = page({ 'Cache-Control': 'private, no-cache, no-store, max-age=0, must-revalidate' });

    expect(response.headers.get('cache-control')).toBe('private, no-cache, no-store, max-age=0, must-revalidate, no-transform');
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(response.headers.get('content-length')).toBeNull();
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(await response.text()).toBe(PAGE);
  });

  it('marks a page without its own caching no-transform alone', () => {
    expect(page().headers.get('cache-control')).toBe('no-transform');
  });

  it('leaves anything that is not a page as it was', () => {
    const json = new Response('{"ready":true}', { headers: { 'Content-Type': 'application/json' } });
    expect(untransformed(json)).toBe(json);
  });
});
