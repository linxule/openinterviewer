// Pages leave the Worker exactly as the app wrote them. Cloudflare can rewrite
// HTML at the edge for the zone an installation's domain sits on (a Web
// Analytics beacon, a script bridging in-page agents to same-origin /mcp with
// the visitor's session). `no-transform` refuses every such rewrite, whatever
// the zone is set to, so participant and researcher pages carry no script the
// installation did not ship. The edge then also leaves compression alone, so
// the Worker asks the runtime to gzip the page itself (Workers compress a body
// according to its Content-Encoding; the Worker always sees a request that
// accepts gzip, and under no-transform the edge serves the gzip it is given).
// The runtime's gzip holds a streamed page until enough of it is written, so a
// page that streams its shell before slow parts arrives whole. Kept apart from
// cloudflare/worker.ts, which imports the generated OpenNext bundle, so tests
// can load it unbuilt.

const NO_BODY = new Set([101, 204, 205, 304]);

/** An HTML response marked `no-transform` and gzipped by the Worker; any other response unchanged. */
export function untransformed(response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return response;

  const headers = new Headers(response.headers);
  const cacheControl = headers.get('cache-control');
  if (!/(?:^|,)\s*no-transform\s*(?:,|$)/i.test(cacheControl ?? '')) {
    headers.set('cache-control', cacheControl ? `${cacheControl}, no-transform` : 'no-transform');
  }
  if (response.body && !NO_BODY.has(response.status) && !headers.has('content-encoding')) {
    headers.set('content-encoding', 'gzip');
    headers.delete('content-length');
    headers.append('vary', 'Accept-Encoding');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
