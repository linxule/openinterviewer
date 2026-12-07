import { describe, expect, it } from 'vitest';
import { analysisStatus } from '@/lib/analysisState';
import { makeStoredInterview } from '../fixtures/models';

describe('analysisState', () => {
  it('returns the stored analysis status when the record carries one', () => {
    const interview = makeStoredInterview({
      analysis: { status: 'running', attempts: 1, lastAttemptAt: 1 },
    });
    expect(analysisStatus(interview)).toBe('running');
  });

  it('derives complete for a legacy record (no analysis member) that carries a synthesis', () => {
    const interview = makeStoredInterview({
      synthesis: {
        statedPreferences: [], revealedPreferences: [], themes: [],
        contradictions: [], keyInsights: [], bottomLine: 'Bottom line',
      },
    });
    expect(analysisStatus(interview)).toBe('complete');
  });

  it('derives pending for a legacy record with synthesis: null', () => {
    const interview = makeStoredInterview({ synthesis: null });
    expect(analysisStatus(interview)).toBe('pending');
  });

  it('trusts the stored analysis status even when a synthesis is also present', () => {
    const interview = makeStoredInterview({
      analysis: { status: 'failed', attempts: 2, lastAttemptAt: 1, failureKind: 'provider' },
      synthesis: null,
    });
    expect(analysisStatus(interview)).toBe('failed');
  });
});
