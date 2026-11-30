import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredInterview, makeStoredStudy, makeStudyConfig } from '../fixtures/models';

const router = vi.hoisted(() => ({ push: vi.fn() }));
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

// The batch action's presence and its first-request failure. The batch
// itself (ordering, outcomes, polling) is covered in StudyDetail.durableBatch.

import { BreadcrumbProvider } from '@/components/shell/breadcrumb';
import StudyDetail from '@/components/StudyDetail';

const ok = <T,>(value: T) => ({ status: 'ok' as const, value });

function renderStudyDetail(studyId: string) {
  return render(
    <BreadcrumbProvider>
      <StudyDetail studyId={studyId} />
    </BreadcrumbProvider>
  );
}

const analyzedSynthesis = {
  statedPreferences: [], revealedPreferences: [], themes: [],
  contradictions: [], keyInsights: [], bottomLine: 'A finished reading.',
};

beforeEach(() => {
  vi.clearAllMocks();
  const config = makeStudyConfig({ id: 'study-batch', name: 'Batch Study' });
  storageMock.readStudy.mockResolvedValue(ok(
    makeStoredStudy({ id: 'study-batch', config, revision: 1, interviewCount: 3 })
  ));
});

describe('StudyDetail — analysis batch action', () => {
  it('renders neither the clause nor the button when every interview is analyzed', async () => {
    storageMock.readStudyInterviews.mockResolvedValue(ok([
      makeStoredInterview({
        id: 'interview-a', studyId: 'study-batch', synthesis: analyzedSynthesis,
        analysis: { status: 'complete', attempts: 1, lastAttemptAt: 1 },
      }),
      makeStoredInterview({
        id: 'interview-b', studyId: 'study-batch', synthesis: analyzedSynthesis,
        analysis: { status: 'complete', attempts: 1, lastAttemptAt: 1 },
      }),
    ]));
    storageMock.readStudy.mockResolvedValue(ok(
      makeStoredStudy({
        id: 'study-batch',
        config: makeStudyConfig({ id: 'study-batch', name: 'Batch Study' }),
        revision: 1, interviewCount: 2,
      }),
    ));

    renderStudyDetail('study-batch');
    await screen.findByRole('heading', { name: 'Batch Study' });
    expect(screen.queryByText(/awaiting analysis/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Interviews' }));
    expect(screen.queryByText(/^Analyze \d+ pending$/)).not.toBeInTheDocument();
  });

  it('disables Analyze selected interviews with one analyzed interview and names analyzed interviews in the prompt', async () => {
    storageMock.readStudyInterviews.mockResolvedValue(ok([
      makeStoredInterview({
        id: 'interview-a', studyId: 'study-batch', studyRevision: 1, synthesis: analyzedSynthesis,
        analysis: { status: 'complete', attempts: 1, lastAttemptAt: 1 },
      }),
    ]));
    storageMock.readStudy.mockResolvedValue(ok(
      makeStoredStudy({
        id: 'study-batch',
        config: makeStudyConfig({ id: 'study-batch', name: 'Batch Study' }),
        revision: 1, interviewCount: 1,
      }),
    ));

    renderStudyDetail('study-batch');
    await screen.findByRole('heading', { name: 'Batch Study' });

    const aggregate = screen.getByRole('button', { name: 'Analyze selected interviews' });
    const reason = screen.getByText('Need at least 2 analyzed interviews in this dataset to generate aggregate analysis.');
    const chooser = screen.getByRole('button', { name: 'Choose analysis dataset' });
    expect(aggregate).toBeDisabled();
    expect(aggregate).toHaveAttribute('aria-describedby', reason.id);
    expect(aggregate.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reason.compareDocumentPosition(chooser) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('stops and explains a network failure without requesting the next interview', async () => {
    storageMock.readStudyInterviews.mockResolvedValue(ok([1, 2].map(index => makeStoredInterview({
      id: `interview-${index}`, studyId: 'study-batch', createdAt: index * 1_000,
    }))));
    const analyzedIds: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.includes('/analyze')) return new Response('{}', { status: 404 });
      analyzedIds.push(url);
      throw new TypeError('Failed to fetch');
    }));
    renderStudyDetail('study-batch');
    await screen.findByRole('heading', { name: 'Batch Study' });
    fireEvent.click(screen.getByRole('tab', { name: 'Interviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Analyze 2 pending' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection and try again.');
    expect(await screen.findByRole('button', { name: 'Analyze 2 pending' })).toBeEnabled();
    expect(analyzedIds).toHaveLength(1);
    expect(storageMock.readStudyInterviews).toHaveBeenCalledTimes(1);
  });
});
