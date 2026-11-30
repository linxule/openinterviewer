import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => routerMock }));

import Settings from '@/components/Settings';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Settings', () => {
  it('states that the operator configures the installation, with no credential entry and no request', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<Settings />);

    expect(screen.getByRole('heading', { level: 1, name: 'Self-hosted settings' })).toBeInTheDocument();
    expect(screen.getByText(/cannot be viewed or changed in the browser/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(document.querySelectorAll('input')).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Open self-host guide' }));
    expect(routerMock.push).toHaveBeenCalledWith('/self-host');
  });

  it('marks external links and carries no other icons', () => {
    const { container } = render(<Settings />);

    expect(screen.getByRole('link', { name: /View readiness status/ })).toHaveAttribute('href', '/api/health/ready');
    const svgs = Array.from(container.querySelectorAll('svg'));
    expect(svgs.length).toBeGreaterThan(0);
    for (const svg of svgs) {
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg.closest('a, button')).not.toBeNull();
    }
    expect(svgs.length).toBe(container.querySelectorAll('a[target="_blank"]').length);

    container.querySelectorAll('*').forEach((el) => {
      const className = typeof el.className === 'string' ? el.className : '';
      expect(className).not.toMatch(/stone-|rounded-xl|rounded-full/);
    });
  });
});
