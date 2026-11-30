// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { getAppBaseUrl, isLocalHostname } from '@/lib/appBaseUrl';

describe('getAppBaseUrl', () => {
  it('requires an explicit origin and never relies on NODE_ENV', () => {
    expect(() => getAppBaseUrl({})).toThrow(/required/);
    expect(() => getAppBaseUrl({ NODE_ENV: 'development' })).toThrow(/required/);
    expect(() => getAppBaseUrl({ NODE_ENV: 'test' })).toThrow(/required/);
    expect(() => getAppBaseUrl({ NODE_ENV: 'production' })).toThrow(/required/);
  });

  it('does not use VERCEL_URL or any other platform variable as a fallback', () => {
    expect(() => getAppBaseUrl({ NODE_ENV: 'development', VERCEL_URL: 'preview.vercel.app' })).toThrow(/required/);
  });

  it('returns the configured origin without a trailing slash', () => {
    expect(getAppBaseUrl({ APP_BASE_URL: 'https://research.example/' })).toBe('https://research.example');
    expect(getAppBaseUrl({ APP_BASE_URL: 'https://openinterviewer.example.workers.dev/' }))
      .toBe('https://openinterviewer.example.workers.dev');
  });

  it.each([
    'http://research.example',
    'https://localhost',
    'https://localhost.',
    'https://app.localhost',
    'https://127.0.0.1',
    'https://127.0.0.2',
    'https://127.1',
    'https://[::1]',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:127.0.0.1]',
  ])('rejects the non-public origin %s, whatever NODE_ENV says', (origin) => {
    expect(() => getAppBaseUrl({ APP_BASE_URL: origin })).toThrow(/HTTPS/);
    expect(() => getAppBaseUrl({ NODE_ENV: 'development', APP_BASE_URL: origin })).toThrow(/HTTPS/);
  });

  it.each([
    'https://user:pass@research.example',
    'https://research.example/app',
    'https://research.example/?next=1',
    'https://research.example/#frag',
  ])('rejects the non-origin URL %s', (value) => {
    expect(() => getAppBaseUrl({ APP_BASE_URL: value })).toThrow(/invalid/);
  });

  it('classifies public hosts and addresses as non-local', () => {
    expect(isLocalHostname('research.example')).toBe(false);
    expect(isLocalHostname('203.0.113.7')).toBe(false);
    expect(isLocalHostname('[2001:db8::1]')).toBe(false);
    expect(isLocalHostname('localhost.example')).toBe(false);
  });
});
