import { fireEvent, render, screen } from '@testing-library/react';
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

describe('Login paper styling', () => {
  it('routes the password control through Field and enables Login only once filled', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: vi.fn().mockResolvedValue({
        aiTransport: 'direct',
        ready: true,
      }),
    }));

    render(<Login />);

    const input = await screen.findByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');
    const submit = screen.getByRole('button', { name: /login/i });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: 'secret' } });
    expect(submit).not.toBeDisabled();
  });

  it('carries no svg', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: vi.fn().mockResolvedValue({
        aiTransport: 'direct',
        ready: true,
      }),
    }));

    const { container } = render(<Login />);
    await screen.findByLabelText('Password');

    expect(container.querySelectorAll('svg')).toHaveLength(0);
  });

  it('carries no legacy classes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      json: vi.fn().mockResolvedValue({
        aiTransport: 'direct',
        ready: true,
      }),
    }));

    const { container } = render(<Login />);
    await screen.findByLabelText('Password');

    container.querySelectorAll('[class]').forEach((el) => {
      expect(el.className).not.toMatch(/stone-|red-500|red-400/);
    });
  });
});
