import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const routerMock = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => ({ get: vi.fn(() => null) }),
}));

import Login from '@/components/Login';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function expectNoSignIn() {
  expect(screen.getByText('Sign-in is unavailable because this server is not configured.')).toBeInTheDocument();
  expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /login/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
}

describe('Login readiness', () => {
  it('offers no password form while the configuration cannot be resolved', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: vi.fn().mockResolvedValue({
        aiTransport: null,
        ready: false,
        errors: ['invalid_ai_transport'],
      }),
    }));

    render(<Login />);

    await screen.findByRole('heading', { name: 'Researcher Login' });
    expectNoSignIn();
  });

  it('offers the password form when the configuration resolves but the workspace is held', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: vi.fn().mockResolvedValue({
        aiTransport: 'cloudflare-gateway',
        ready: false,
        errors: ['workspace_maintenance'],
      }),
    }));

    render(<Login />);

    expect(await screen.findByLabelText('Password')).toBeInTheDocument();
  });

  it('offers no password form when readiness cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    render(<Login />);

    await screen.findByRole('heading', { name: 'Researcher Login' });
    expectNoSignIn();
  });
});
