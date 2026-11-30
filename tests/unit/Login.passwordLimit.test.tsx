// The server caps the sign-in body (1 KiB, answered 413; the installer,
// operator CLI and readiness check refuse a longer ADMIN_PASSWORD), and the
// Login form shows that answer.
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routerMock = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => ({ get: vi.fn(() => null) }),
}));

import Login from '@/components/Login';

type AuthReply = { status: number; body: Record<string, unknown> };

function stubServer(auth: AuthReply) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input) === '/api/config/readiness') {
      return new Response(JSON.stringify({ aiTransport: 'direct', ready: true, errors: [] }));
    }
    if (String(input) === '/api/auth') return new Response(JSON.stringify(auth.body), { status: auth.status });
    throw new Error(`Unexpected fetch: ${String(input)}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function submit(password: string) {
  const input = await screen.findByPlaceholderText('Enter admin password');
  fireEvent.change(input, { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Login' }));
  return input;
}

beforeEach(() => {
  routerMock.push.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Login password field', () => {
  it('shows the server refusal (413) for a body over its bound', async () => {
    stubServer({ status: 413, body: { error: 'Request body is too large' } });
    render(<Login />);

    await submit('c'.repeat(1_010));

    expect(await screen.findByText('Request body is too large')).toBeInTheDocument();
    expect(routerMock.push).not.toHaveBeenCalled();
  });
});
