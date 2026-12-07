// Pages leave the Worker exactly as the app wrote them. Cloudflare can rewrite
// HTML at the edge for the zone an installation's domain sits on (a Web
// Analytics beacon, a script bridging in-page agents to same-origin /mcp with
// the visitor's session). `no-transform` refuses every such rewrite, whatever
// the zone is set to, so participant and researcher pages carry no script the
// installation did not ship. The edge then also leaves compression alone, so
// the Worker asks the runtime to gzip the page itself (Workers compress a body
// according to its Content-Encoding). Kept apart from cloudflare/worker.ts,
// which imports the generated OpenNext bundle, so tests can load it unbuilt.

const NO_BODY = new Set([101, 204, 205, 304]);

function acceptsGzip(request: Request): boolean {
  return (request.headers.get('accept-encoding') ?? '')
    .split(',')
    .some((coding) => {
      const [name, ...params] = coding.trim().toLowerCase().split(';');
      return name.trim() === 'gzip' && !params.some((param) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(param));
    });
}

/** An HTML response marked `no-transform`, compressed by the Worker when the browser accepts gzip; any other response unchanged. */
export function untransformed(request: Request, response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return response;

  const headers = new Headers(response.headers);
  const cacheControl = headers.get('cache-control');
  if (!/(?:^|,)\s*no-transform\s*(?:,|$)/i.test(cacheControl ?? '')) {
    headers.set('cache-control', cacheControl ? `${cacheControl}, no-transform` : 'no-transform');
  }
  if (response.body && !NO_BODY.has(response.status) && !headers.has('content-encoding') && acceptsGzip(request)) {
    headers.set('content-encoding', 'gzip');
    headers.delete('content-length');
    headers.append('vary', 'Accept-Encoding');
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
