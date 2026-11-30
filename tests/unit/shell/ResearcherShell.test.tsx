import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { fixturePorts } from '@/app/dev/shell/fixtures';
import { navigation } from './navigation';
import { renderPage } from './render';

vi.mock('next/navigation', async () => (await import('./navigation')).navigationMock());

beforeEach(() => {
  navigation.pathname = '/studies';
  navigation.push.mockReset();
  localStorage.clear();
});

describe('the researcher shell', () => {
  it('is a bar across the top: the way to Studies, who is signed in, Sign out and Night, and no other destination', async () => {
    const { container } = renderPage(<p>the page</p>, fixturePorts('three'));
    const bar = screen.getByRole('banner');
    expect(await within(bar).findByText('Ana Silva')).toBeInTheDocument();
    expect(within(bar).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['OpenInterviewer', '/studies'],
    ]);
    expect(within(bar).getByRole('link', { name: 'OpenInterviewer' })).toHaveAttribute('aria-current', 'page');
    expect(within(bar).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getAllByRole('navigation')).toHaveLength(1);

    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#researcher-main');
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'researcher-main');
    expect(within(main).getByText('the page')).toBeInTheDocument();

    // Night reaches the researcher's page and nothing outside it.
    fireEvent.click(within(bar).getByRole('button', { name: 'Night' }));
    const scope = container.querySelector('[data-researcher-scope]') as HTMLElement;
    expect(scope).toHaveAttribute('data-theme', 'night');
    expect(scope).toContainElement(main);
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('shows Installation to an installation owner, and to nobody else', async () => {
    const { unmount } = renderPage(null, fixturePorts('one', 'owner'));
    expect(await screen.findByRole('link', { name: 'Installation' })).toHaveAttribute('href', '/installation');
    unmount();

    renderPage(null, fixturePorts('one', 'editor'));
    expect(await screen.findByText('Ana Silva')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Installation' })).not.toBeInTheDocument();
  });

  it('signs out and leaves for the sign-in page; a sign-out that did not go through says so and stays', async () => {
    const fetched = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetched);
    renderPage(null, fixturePorts('three'));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/login?redirect=%2Fstudies'));
    expect(fetched).toHaveBeenCalledWith('/api/auth', { method: 'DELETE' });

    navigation.push.mockReset();
    fetched.mockRejectedValue(new TypeError('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('Sign-out didn’t go through. You are still signed in.')).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
