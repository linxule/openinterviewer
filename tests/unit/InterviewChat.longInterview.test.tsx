import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { makeStudyConfig } from '../fixtures/models';
import { useStore } from '@/store';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import InterviewChat from '@/components/InterviewChat';

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
const input = () => screen.getByPlaceholderText('Take as much space as you need.') as HTMLTextAreaElement;

beforeEach(() => {
  useStore.setState(useStore.getInitialState(), true);
  useStore.setState({
    studyConfig: makeStudyConfig({ id: 'study-long' }),
    questionProgress: { questionsAsked: [], total: 1, currentPhase: 'core-questions', isComplete: false },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a long interview', () => {
  it('with more than 10,000 characters of earlier answers the next reply is requested and succeeds', async () => {
    const turns: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/greeting') return json({ greeting: 'Welcome.' });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      turns.push(body);
      return json({ message: `Reply ${turns.length}.`, questionAddressed: null, phaseTransition: null, profileUpdates: [], shouldConclude: false });
    }));
    render(<InterviewChat />);
    await screen.findByText('Welcome.');

    for (let index = 1; index <= 11; index += 1) {
      await waitFor(() => expect(input()).toBeEnabled());
      fireEvent.change(input(), { target: { value: `${index}`.padEnd(1_000, ' answer') } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(await screen.findByText(`Reply ${index}.`)).toBeInTheDocument();
    }

    expect(turns).toHaveLength(11);
    // Earlier answers reach the interviewer once, in the transcript.
    const last = turns.at(-1)!;
    expect((last.history as { role: string }[]).filter(message => message.role === 'user')).toHaveLength(11);
    const sent = JSON.stringify(last);
    expect(sent.split('1'.padEnd(1_000, ' answer'))).toHaveLength(2);
  });
});
