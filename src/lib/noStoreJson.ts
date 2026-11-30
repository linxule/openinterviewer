import { NextResponse } from 'next/server';

/** JSON that no browser or intermediary may cache. */
export function noStoreJson(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}
