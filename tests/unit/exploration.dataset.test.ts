// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { makeStoredInterview, makeStudyConfig } from '../fixtures/models';
import type { StoredInterview } from '@/types';
import { assertExplorationCorpus, explorationCorpusBytes, immutableSourceContentHash } from '@/lib/exploration/dataset';
import { buildExplorationPrompt } from '@/lib/prompts/exploration';
import { MAX_EXPLORATION_CORPUS_BYTES } from '@/lib/exploration/types';

const config = makeStudyConfig({ id: 'study-a', createdAt: 1, profileSchema: [
  { id: 'age', label: 'Age in years', extractionHint: 'Recorded age in years', required: false },
] });

function record(id: string, value: string | null, status: 'extracted' | 'vague' | 'refused' | 'pending' = 'extracted'): StoredInterview {
  return makeStoredInterview({ id, studyId: config.id, studyRevision: 1, collectionConfig: config,
    participantProfile: { id: `profile-${id}`, fields: [{ fieldId: 'age', value, status }], rawContext: '', timestamp: 1 },
    transcript: [{ id: 't-1', role: 'user', content: 'Synthetic overlooked concern about access.', timestamp: 1 }],
  });
}

describe('explicit exploration dataset', () => {
  it('uses deterministic source hashes unaffected by mutable analysis state, but bound to original profiles/config', async () => {
    const original = record('a', '29');
    const changedAnalysis = { ...original, analysis: { status: 'failed' as const, generation: 2,
      attempts: 2, lastAttemptAt: 50, failureKind: 'provider' as const }, aiModel: 'new-served-model' };
    expect(await immutableSourceContentHash(original)).toBe(await immutableSourceContentHash(changedAnalysis));
    expect(await immutableSourceContentHash(original)).not.toBe(await immutableSourceContentHash(record('a', '30')));
    expect(await immutableSourceContentHash(original)).not.toBe(await immutableSourceContentHash({ ...original,
      collectionConfig: { ...config, description: 'A different original protocol' } }));
  });

  it('binds a source hash to the saved-turn timestamp as stored, never a normalized one', async () => {
    for (const timestamp of [1.5, Number.MAX_VALUE]) {
      const historical = { ...record('historical', '29'),
        transcript: [{ id: 't-1', role: 'user' as const, content: 'A synthetic historical source.', timestamp }],
      };
      const normalized = { ...historical, transcript: [{ ...historical.transcript[0], timestamp: 1 }] };
      expect(await immutableSourceContentHash(historical)).not.toBe(await immutableSourceContentHash(normalized));
    }
  });

  it('refuses more interviews or bytes than one question carries, and an empty corpus', () => {
    const large = Array.from({ length: 101 }, (_, index) => record(`record-${index}`, '29'));
    expect(assertExplorationCorpus(large)).toMatchObject({ status: 'too-large', reason: 'interviews', actual: 101 });
    const long = { ...record('long', '29'), transcript: [{ id: 't-1', role: 'user' as const, content: '汉'.repeat(Math.floor(MAX_EXPLORATION_CORPUS_BYTES / 3) + 1), timestamp: 1 }] };
    expect(assertExplorationCorpus([long])).toMatchObject({ status: 'too-large', reason: 'bytes' });
    expect(assertExplorationCorpus([])).toEqual({ status: 'empty' });
  });

  it('admits a whole small study and counts the exact rendered UTF-8 corpus, not unused stored metadata', () => {
    const interviews = Array.from({ length: 20 }, (_, index) => ({ ...record(`interview-${index}`, '29'),
      collectionConfig: { ...config, consentText: 'Not supplied as evidence. '.repeat(4_000) },
      transcript: Array.from({ length: 20 }, (_, turn) => ({ id: `turn-${turn}`, role: 'user' as const,
        content: 'Synthetic recorded experience with its full context. '.repeat(6), timestamp: turn + 0.5 })),
    }));
    const rendered = JSON.parse(buildExplorationPrompt({ question: 'Compare these records', studyConfig: config, interviews }));
    const exactBytes = new TextEncoder().encode(JSON.stringify(rendered.interviewRecords)).byteLength;
    expect(exactBytes).toBeGreaterThan(64 * 1024);
    expect(exactBytes).toBeLessThan(MAX_EXPLORATION_CORPUS_BYTES);
    expect(explorationCorpusBytes(interviews)).toBe(exactBytes);
    expect(assertExplorationCorpus(interviews)).toEqual({ status: 'ok', bytes: exactBytes });
    expect(rendered.interviewRecords).toHaveLength(20);
    expect(rendered.interviewRecords[19].turns).toHaveLength(20);
  });

  it('includes unknown original profile-definition expansion and JSON escaping in byte admission', () => {
    const legacy = { ...record('legacy', '29'), collectionConfig: undefined,
      participantProfile: { ...record('legacy', '29').participantProfile,
        fields: Array.from({ length: 20 }, (_, index) => ({ fieldId: `old-${index}`, value: '汉\n"quoted"', status: 'extracted' as const })),
      },
    };
    const rendered = JSON.parse(buildExplorationPrompt({ question: 'Read historical data', studyConfig: config, interviews: [legacy] }));
    expect(explorationCorpusBytes([legacy])).toBe(new TextEncoder().encode(JSON.stringify(rendered.interviewRecords)).byteLength);
    expect(rendered.interviewRecords[0].recordedProfile[0].originalLabel).toBe('UNKNOWN ORIGINAL FIELD DEFINITION');
  });
});
