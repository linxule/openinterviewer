import { vi } from 'vitest';

/** What the tests read and set of the address bar. It imports no application code, so the mock below can load it. */
export const navigation = { pathname: '/studies', search: '', push: vi.fn(), replace: vi.fn() };

/** `vi.mock('next/navigation', async () => (await import('./navigation')).navigationMock())` in each test file. */
export const navigationMock = () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, replace: navigation.replace }),
  useSearchParams: () => new URLSearchParams(navigation.search),
  notFound: () => {
    throw new Error('not found');
  },
});
