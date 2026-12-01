import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  ACCESS_AUD_ENV,
  ACCESS_TEAM_DOMAIN_ENV,
  accessAuthFailureResponse,
  verifyResearcherAccessAssertion,
  type AccessVerifyOptions,
} from '@/lib/accessAuth';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/auth';
import { currentWorkerInvocation } from '@/lib/runtime/workerInvocation';

// Researcher page prefixes protected at ingress. Participant paths (/p, /p/*)
// and public routes (/, /demo, /self-host) never enter this check.
const protectedRoutes = ['/dashboard', '/studies', '/projects', '/installation', '/settings', '/setup'];

function usesAccessPageProtection(env: Readonly<Record<string, unknown>>): boolean {
  if (env[ACCESS_TEAM_DOMAIN_ENV] !== undefined || env[ACCESS_AUD_ENV] !== undefined) {
    return true;
  }
  const sessionSecret = env.SESSION_SECRET;
  return typeof sessionSecret !== 'string' || sessionSecret.trim() === '';
}

export async function proxy(request: NextRequest, options?: AccessVerifyOptions) {
  const { pathname } = request.nextUrl;

  const isProtectedRoute = protectedRoutes.some(
    route => pathname === route || pathname.startsWith(`${route}/`)
  );

  if (!isProtectedRoute) {
    return NextResponse.next();
  }

  const invocation = currentWorkerInvocation();
  const env: Readonly<Record<string, unknown>> = invocation
    ? invocation.env
    : (process.env as Readonly<Record<string, unknown>>);

  if (usesAccessPageProtection(env)) {
    // Allow loopback `next dev` without edge Access headers; dynamically
    // imported only in development so production Workers never bundle dev JWKS.
    if (process.env.NODE_ENV === 'development' && invocation === null) {
      const { verifyLoopbackDevResearcherAssertion } = await import('@/lib/accessDevJwks');
      const devResult = await verifyLoopbackDevResearcherAssertion(request);
      if (devResult?.status === 'authenticated') {
        return NextResponse.next();
      }
    }
    const verified = await verifyResearcherAccessAssertion(request, env, options);
    if (verified.status !== 'authenticated') {
      return accessAuthFailureResponse(verified);
    }
    return NextResponse.next();
  }

  const authCookie = request.cookies.get(SESSION_COOKIE_NAME);

  if (!authCookie?.value) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname);
    return NextResponse.redirect(loginUrl);
  }

  const session = await verifySessionToken(authCookie.value);

  if (!session.valid) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('redirect', pathname);
    const response = NextResponse.redirect(loginUrl);
    response.cookies.delete(SESSION_COOKIE_NAME);
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!api|_next/static|_next/image|favicon.ico).*)',
  ],
};
