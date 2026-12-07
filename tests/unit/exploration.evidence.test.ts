// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { makeStoredInterview } from '../fixtures/models';
import { resolveExplorationPayload } from '@/lib/exploration/evidence';

const interviews = [makeStoredInterview({ id: 'interview-a', studyId: 'study-a', transcript: [
  { id: 'a-1', role: 'ai', content: 'I cannot use this tool.', timestamp: 1 },
  { id: 'a-2', role: 'user', content: 'I can’t open the dashboard, but export works well.', timestamp: 1 },
] })];

describe('exploration evidence is an inspectable claim', () => {
  it('maps model positions to server identities and keeps every claim as the model wrote it', () => {
    const response = resolveExplorationPayload({ answer: 'A qualified finding.', limitations: ['One source.'], findings: [{
      heading: 'Access', interpretation: 'Evidence cuts both ways.',
      supporting: [{ interviewIndex: 1, turnIndex: 2, quote: "I can't open the dashboard" }],
      challenging: [{ interviewIndex: 1, turnIndex: 1, quote: 'I cannot use this tool.' }],
      uncertain: [{ interviewIndex: 1, turnIndex: 2, quote: 'It deleted all my work.' },
        { interviewIndex: 2, turnIndex: 2, quote: 'Another supposed participant.' }],
    }] }, interviews);
    expect(response.findings[0].supporting[0]).toEqual({ quote: "I can't open the dashboard", turnIndex: 2, interviewId: 'interview-a' });
    expect(response.findings[0].uncertain[1].interviewId).toBeUndefined();
    expect(response.findings[0].uncertain[0].quote).toBe('It deleted all my work.');
  });
});
