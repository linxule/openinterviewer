import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { verifyResearcherAccessAssertion, type AccessVerifyOptions } from './lib/accessAuth';
import { verifyLoopbackDevResearcherAssertion } from './lib/accessDevJwks';
import { currentWorkerInvocation } from './lib/runtime/workerInvocation';

const protectedRoutes = ['/studies', '/projects', '/installation'];

function unauthenticatedResponse(reason: 'missing' | 'wrong-kind'): NextResponse {
  return new NextResponse(
    reason === 'wrong-kind' ? 'A personal sign-in is required.' : 'Sign-in is required.',
    {
      status: reason === 'wrong-kind' ? 403 : 401,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );
}

function notConfiguredResponse(): NextResponse {
  return new NextResponse('Sign-in is not configured on this installation.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function proxy(request: NextRequest, options?: AccessVerifyOptions) {
  const { pathname } = request.nextUrl;
  const isProtected = protectedRoutes.some((route) => pathname === route || pathname.startsWith(`${route}/`));
  if (!isProtected) return NextResponse.next();

  const invocation = currentWorkerInvocation();
  const env = invocation?.env ?? (process.env as Record<string, unknown>);
  const verified = await verifyResearcherAccessAssertion(request, env, options);
  if (verified.status === 'authenticated') return NextResponse.next();
  if (verified.status === 'service-token') return unauthenticatedResponse('wrong-kind');

  if (verified.status === 'sign-in-not-configured') {
    const devAuth = await verifyLoopbackDevResearcherAssertion(request);
    if (devAuth?.status === 'authenticated') return NextResponse.next();
    if (devAuth?.status === 'service-token') return unauthenticatedResponse('wrong-kind');
    if (devAuth) return unauthenticatedResponse('missing');
    return notConfiguredResponse();
  }

  return unauthenticatedResponse('missing');
}

export const config = {
  matcher: [
    '/studies',
    '/studies/:path*',
    '/projects',
    '/projects/:path*',
    '/installation',
    '/installation/:path*',
  ],
};
