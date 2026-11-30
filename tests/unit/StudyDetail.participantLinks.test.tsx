import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';
import StudyDetail from '@/components/StudyDetail';
// StudyDetail wires useSetTrailingCrumb, which requires a BreadcrumbProvider ancestor.
import { BreadcrumbProvider } from '@/components/shell/breadcrumb';

const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const storageMock = vi.hoisted(() => ({
  readStudy: vi.fn(),
  readStudyInterviews: vi.fn(),
}));
vi.mock('@/services/storageService', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@/services/storageService');
  return {
    ...actual,
    readStudy: storageMock.readStudy,
    readStudyInterviews: storageMock.readStudyInterviews,
  };
});

const ok = <T,>(value: T) => ({ status: 'ok' as const, value });

function renderStudyDetail(studyId: string) {
  return render(
    <BreadcrumbProvider>
      <StudyDetail studyId={studyId} />
    </BreadcrumbProvider>
  );
}

const linkId = 'a'.repeat(64);
const createdAt = new Date('2026-08-14T12:00:00Z').getTime();

beforeEach(() => {
  vi.clearAllMocks();
  const config = makeStudyConfig({ id: 'study-a', name: 'Managed Links Study' });
  storageMock.readStudy.mockResolvedValue(ok(makeStoredStudy({
    id: 'study-a', config, revision: 2,
  })));
  storageMock.readStudyInterviews.mockResolvedValue(ok([]));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(window, 'alert').mockImplementation(() => {});
});

describe('StudyDetail participant-link management', () => {
  it('lists metadata and revokes an individual link without redisplaying its URL', async () => {
    let listCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/studies/study-a/participant-links') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({
          link: { id: linkId, revoked: true, revokedAt: createdAt + 1_000 },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/studies/study-a/participant-links')) {
        listCalls += 1;
        return new Response(JSON.stringify({
          links: [{
            id: linkId,
            studyRevision: 2,
            createdAt,
            expiresAt: null,
            revokedAt: listCalls > 1 ? createdAt + 1_000 : null,
          }],
          truncated: false,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/studies/study-a/aggregate')) {
        return new Response(JSON.stringify({ aggregate: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderStudyDetail('study-a');
    const settingsLabel = await screen.findByText('Study settings');
    fireEvent.click(settingsLabel.closest('button') as HTMLButtonElement);

    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Participant access' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/link urls cannot be viewed again/i)).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/\/p\//)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /revoke participant link created/i }));

    await waitFor(() => expect(screen.getByText('Revoked')).toBeInTheDocument());
    expect(window.confirm).toHaveBeenCalled();
    const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(deleteCall?.[1]?.body).toBe(JSON.stringify({ linkId }));
  });

  it('shows an expired link as expired and keeps revocation available for sessions it already admitted', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/studies/study-a/participant-links')) {
        return new Response(JSON.stringify({
          links: [{ id: linkId, createdAt, expiresAt: createdAt + 1_000, revokedAt: null }],
          truncated: false,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/studies/study-a/aggregate')) {
        return new Response(JSON.stringify({ aggregate: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    renderStudyDetail('study-a');
    fireEvent.click((await screen.findByText('Study settings')).closest('button') as HTMLButtonElement);

    expect(await screen.findByText('Expired')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /revoke participant link created/i })).toBeEnabled();
  });

  it('Generate New Link posts only the saved study id, never the study configuration', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/generate-link') && init?.method === 'POST') {
        return new Response(JSON.stringify({ url: 'https://example.com/p/synthetic-token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/studies/study-a/participant-links')) {
        return new Response(JSON.stringify({ links: [], truncated: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/studies/study-a/aggregate')) {
        return new Response(JSON.stringify({ aggregate: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    renderStudyDetail('study-a');
    await screen.findByRole('heading', { name: 'Managed Links Study' });
    fireEvent.click(screen.getByRole('tab', { name: 'Study settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate New Link' }));

    expect(await screen.findByDisplayValue('https://example.com/p/synthetic-token')).toBeInTheDocument();
    const posts = fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/api/generate-link')
      && init?.method === 'POST');
    expect(posts).toHaveLength(1);
    // The route reads only the id; a whole config would also press against the
    // request body cap for a realistic study.
    expect(posts[0][1]?.body).toBe(JSON.stringify({ studyConfig: { id: 'study-a' } }));
  });

  it('keeps the study workspace compact on mobile and names interview controls', async () => {
    storageMock.readStudyInterviews.mockResolvedValue(ok([
      makeStoredInterview({ id: 'interview-a', studyId: 'study-a' }),
    ]));
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/studies/study-a/participant-links')) {
        return new Response(JSON.stringify({ links: [], truncated: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (String(input).endsWith('/api/studies/study-a/aggregate')) {
        return new Response(JSON.stringify({ aggregate: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }));

    renderStudyDetail('study-a');

    const heading = await screen.findByRole('heading', { name: 'Managed Links Study' });
    expect(heading.closest('.min-h-screen')).toBeNull();
    expect(heading.closest('.min-h-dvh')).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Study sections' })).toHaveClass('grid-cols-2', 'sm:grid-cols-4');
    expect(screen.getByRole('group', { name: 'Study summary' })).toHaveClass('grid-cols-1', 'sm:grid-cols-3');

    fireEvent.click(screen.getByRole('tab', { name: 'Interviews' }));
    expect(await screen.findByRole('button', { name: 'View interview 1' })).toBeInTheDocument();
  });
});
