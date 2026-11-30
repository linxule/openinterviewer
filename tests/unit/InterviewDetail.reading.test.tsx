import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStoredInterview } from '../fixtures/models';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const storageMock = vi.hoisted(() => ({ getInterview: vi.fn() }));
vi.mock('@/services/storageService', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@/services/storageService');
  return {
    ...actual,
    getInterview: storageMock.getInterview,
  };
});

// InterviewDetail wires useSetTrailingCrumb, which requires a BreadcrumbProvider ancestor.
import { BreadcrumbProvider } from '@/components/shell/breadcrumb';
import InterviewDetail from '@/components/InterviewDetail';

function renderInterviewDetail() {
  return render(
    <BreadcrumbProvider>
      <InterviewDetail interviewId="interview-reading" studyId="study-reading" />
    </BreadcrumbProvider>
  );
}

function ancestorHasMeasure(element: HTMLElement): boolean {
  let node: HTMLElement | null = element.parentElement;
  while (node && node !== document.body) {
    if (node.classList.contains('max-w-measure')) return true;
    node = node.parentElement;
  }
  return false;
}

const interview = makeStoredInterview({
  id: 'interview-reading',
  studyId: 'study-reading',
  studyName: 'Reading Study',
  transcript: [
    { id: 'm-1', role: 'ai' as const, content: 'What brought you here today?', timestamp: 1000 },
    { id: 'm-2', role: 'user' as const, content: 'I wanted to understand my options.', timestamp: 2000 },
  ],
  aiModel: 'gemini-2.5-flash',
  studyRevision: 3,
  completedAt: Date.now(),
  synthesis: {
    statedPreferences: [],
    revealedPreferences: [],
    themes: [],
    contradictions: [],
    keyInsights: [],
    bottomLine: 'A verified bottom line',
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  storageMock.getInterview.mockResolvedValue(interview);
});

describe('InterviewDetail reading surface', () => {
  it('renders both transcript turns with mono coordinates and serif-only participant speech', async () => {
    const { container } = renderInterviewDetail();

    await screen.findByText('What brought you here today?');
    const interviewerText = screen.getByText('What brought you here today?');
    const participantText = screen.getByText('I wanted to understand my options.');

    expect(screen.getByText('t. 1')).toBeInTheDocument();
    expect(screen.getByText('t. 2')).toBeInTheDocument();
    expect(interviewerText.closest('[class*="font-serif"]')).toBeNull();
    expect(participantText.closest('[class*="font-serif"]')).not.toBeNull();

    expect(container.querySelectorAll('svg').length).toBe(0);
    expect(ancestorHasMeasure(screen.getByRole('list'))).toBe(false);
  });

  it('renders the bottom line and provenance footer on the Analysis tab, with no icons', async () => {
    const { container } = renderInterviewDetail();

    await screen.findByText('What brought you here today?');
    fireEvent.click(screen.getByRole('tab', { name: 'Analysis' }));

    const bottomLine = await screen.findByText('A verified bottom line');
    expect(bottomLine.closest('[class*="font-serif"]')).not.toBeNull();

    const footer = screen.getByText(/^Conducted by/);
    expect(footer.textContent?.startsWith('Conducted by not recorded · Synthesized by gemini-2.5-flash · study rev 3 · saved ')).toBe(true);
    expect(footer.textContent).not.toMatch(/receipt/i);
    expect(footer.textContent).not.toMatch(/unsigned/i);

    expect(container.querySelectorAll('svg').length).toBe(0);
  });

  it('names the conducting model in the footer alongside the synthesizing one, when the record carries one', async () => {
    storageMock.getInterview.mockResolvedValue(makeStoredInterview({
      ...interview,
      id: 'interview-conducted',
      conductedByProvider: 'gemini',
      conductedByModel: 'gemini-3.7-flash',
    }));

    render(
      <BreadcrumbProvider>
        <InterviewDetail interviewId="interview-conducted" studyId="study-reading" />
      </BreadcrumbProvider>
    );

    await screen.findByText('What brought you here today?');
    fireEvent.click(screen.getByRole('tab', { name: 'Analysis' }));

    const footer = await screen.findByText(/^Conducted by/);
    expect(footer.textContent?.startsWith('Conducted by gemini-3.7-flash · Synthesized by gemini-2.5-flash')).toBe(true);
  });

  it('shows what a 5.x consent notice named, in one line, only when the record carries it', async () => {
    storageMock.getInterview.mockResolvedValue(makeStoredInterview({
      ...interview,
      conductedByProvider: 'claude',
      conductedByModel: 'claude-sonnet-5',
      providerCommitment: 'fixed',
      consentTransport: 'cloudflare-gateway',
    }));
    const page = renderInterviewDetail();
    expect(await screen.findByText('Consent notice named claude-sonnet-5 (claude) and the Cloudflare AI Gateway route')).toBeInTheDocument();
    page.unmount();

    storageMock.getInterview.mockResolvedValue(makeStoredInterview({ ...interview, providerCommitment: 'may-change' }));
    const mayChange = renderInterviewDetail();
    expect(await screen.findByText('Consent notice said the AI provider or model may change')).toBeInTheDocument();
    mayChange.unmount();

    storageMock.getInterview.mockResolvedValue(interview);
    renderInterviewDetail();
    await screen.findByText('What brought you here today?');
    expect(screen.queryByText(/^Consent notice/)).not.toBeInTheDocument();
  });

  it('leaves the page frame to the shell', async () => {
    const { container } = renderInterviewDetail();
    await screen.findByText('What brought you here today?');
    expect(container.querySelector('.min-h-screen')).toBeNull();
    expect(container.querySelector('.min-h-dvh')).toBeNull();
  });

  it('pluralizes a one-message transcript as "1 message"', async () => {
    storageMock.getInterview.mockResolvedValue(makeStoredInterview({
      ...interview,
      id: 'interview-one-message',
      transcript: [{ id: 'm-1', role: 'ai' as const, content: 'A single greeting.', timestamp: 1000 }],
    }));

    render(
      <BreadcrumbProvider>
        <InterviewDetail interviewId="interview-one-message" studyId="study-reading" />
      </BreadcrumbProvider>
    );

    await screen.findByText('A single greeting.');
    expect(screen.getByText('1 message')).toBeInTheDocument();
    expect(screen.queryByText('1 messages')).not.toBeInTheDocument();
  });

  it('renders "Back to Interviews" and not "Back to Dashboard" when the interview is not found', async () => {
    storageMock.getInterview.mockResolvedValue(null);

    renderInterviewDetail();

    expect(await screen.findByRole('button', { name: 'Back to Interviews' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back to Dashboard' })).not.toBeInTheDocument();
  });
});

it.each([undefined, 'Historical instructions.\nKeep their words.'])('shows recorded manner without back-filling (%s)', async (conductedWithInstructions) => {
  storageMock.getInterview.mockResolvedValue({ ...interview, conductedWithInstructions });
  renderInterviewDetail();
  expect(await screen.findByText('Instructions at save time')).toBeInTheDocument();
  const label = screen.getByText('Instructions at save time');
  expect(label.closest('dt')?.nextElementSibling).toHaveTextContent(conductedWithInstructions?.replace('\n', ' ') ?? 'Default manner (none recorded)');
});
