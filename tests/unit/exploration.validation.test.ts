// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ExplorationAnswer, ExplorationResponse } from '@/lib/exploration/types';
import { isCompleteExplorationInput, isDatasetManifest, isDatasetSelection, isExplorationAnswer,
  isExplorationReservation, isExplorationResponse, isFailExplorationInput, isProviderExecution } from '@/lib/exploration/validation';
import { normalizeComparisonGroups } from '@/lib/reading/types';
import { serializedBytes } from '@/lib/byteSize';

const digest = 'a'.repeat(64);
const response: ExplorationResponse = { answer: 'A provisional interpretation, not a prevalence estimate.',
  findings: [{ heading: 'Access', interpretation: 'Access may matter.', supporting: [{ interviewId: 'interview-a', turnIndex: 2,
    quote: 'I could not open it.' }], challenging: [], uncertain: [] }], limitations: ['One synthetic source.'] };
const execution = { provider: 'gemini' as const, requestedModel: 'fixture-requested', model: 'fixture-served' };
const answer: ExplorationAnswer = { id: 'answer-a', studyId: 'study-a', question: 'What challenged access?', createdAt: 1,
  updatedAt: 1, status: 'running', requestFingerprint: digest,
  scope: { studyId: 'study-a', selection: {}, sources: [{ interviewId: 'interview-a', studyRevision: 1, contentHash: digest }],
    totalSaved: 1, selectedCount: 1, excludedCount: 0, unknownProfileCount: 0, pendingAnalysisCount: 1, sourceFingerprint: digest },
};

describe('portable closed exploration validators', () => {
  it('rejects unbounded, duplicate, unknown or malformed selection inputs before any storage/provider work', () => {
    for (const value of [null, [], { all: true }, { interviewIds: ['a', 'a'] }, { interviewIds: ['../a'] },
      { revisions: [0] }, { revisions: [1, 1] }, { filters: [{ fieldId: 'age', operator: 'number-between', minimum: 30, maximum: 20 }] },
      { filters: [{ fieldId: 'age', operator: 'equals', value: '29', infer: true }] },
      { interviewIds: Array.from({ length: 101 }, (_, index) => `i-${index}`) }]) {
      expect(isDatasetSelection(value)).toBe(false);
    }
    expect(isDatasetSelection({ interviewIds: [], revisions: [], filters: [] })).toBe(true);
  });

  it('takes comparison groups only in their stored form, dividing exactly the interviews the selection names', () => {
    const groups = [
      { id: 'conducted', label: 'Conducted here', interviewIds: ['interview-a'] },
      { id: 'imported', label: 'Imported', interviewIds: ['interview-b', 'interview-c'] },
    ];
    const interviewIds = ['interview-a', 'interview-b', 'interview-c'];
    expect(isDatasetSelection({ interviewIds, groups })).toBe(true);
    // Asked of every interview: the groups stand alone, and the manifest holds them to what was read.
    expect(isDatasetSelection({ groups })).toBe(true);
    for (const bad of [
      'conducted',
      [groups[0]],
      [groups[0], { ...groups[1], interviewIds: ['interview-b'] }],
      [groups[0], { ...groups[1], interviewIds: ['interview-b', 'interview-c', 'interview-d'] }],
      [groups[0], { ...groups[1], interviewIds: ['interview-a', 'interview-b', 'interview-c'] }],
      [groups[0], { ...groups[1], id: 'conducted' }],
      [groups[0], { ...groups[1], label: 'Conducted here' }],
      [groups[0], { ...groups[1], label: ' Imported ' }],
      [groups[0], { ...groups[1], label: 'Imported\u0007' }],
      [groups[0], { ...groups[1], note: 'unchecked' }],
      [groups[0], { ...groups[1], interviewIds: [] }],
      Array.from({ length: 9 }, (_, index) => ({ id: `g-${index}`, label: `Group ${index}`, interviewIds: [`i-${index}`] })),
    ]) {
      expect(isDatasetSelection({ interviewIds, groups: bad })).toBe(false);
    }
    expect(isDatasetSelection({ groups: [groups[0], { ...groups[1], interviewIds: ['../b'] }] })).toBe(false);
    expect(normalizeComparisonGroups([
      { id: ' g1 ', label: ' Same Label ', interviewIds: ['interview-a'] },
      { id: ' g2 ', label: 'Same Label', interviewIds: ['interview-b'] },
    ])).toBeNull();

    const sources = interviewIds.map((interviewId) => ({ interviewId, studyRevision: 1, contentHash: digest }));
    const manifest = { ...answer.scope, selection: { groups }, sources, totalSaved: 3, selectedCount: 3, pendingAnalysisCount: 0 };
    expect(isDatasetManifest(manifest)).toBe(true);
    expect(isExplorationAnswer({ ...answer, scope: manifest })).toBe(true);
    // A group names an interview that was not read, or leaves one that was read in no group.
    expect(isDatasetManifest({ ...manifest, sources: sources.slice(0, 2), totalSaved: 2, selectedCount: 2 })).toBe(false);
    expect(isDatasetManifest({
      ...manifest, totalSaved: 4, selectedCount: 4,
      sources: [...sources, { interviewId: 'interview-d', studyRevision: 1, contentHash: digest }],
    })).toBe(false);
  });

  it('reads a stored answer that carries the retired promptVersion stamp as before', () => {
    expect(isExplorationAnswer(answer)).toBe(true);
    expect(isExplorationAnswer({ ...answer, promptVersion: 1 })).toBe(true);
  });

  it('checks attempt state and study/scope identity rather than merely accepting JSON', () => {
    expect(isExplorationReservation({ answer, keyDigest: digest, expectedStudyRevision: 1 })).toBe(true);
    expect(isExplorationAnswer({ ...answer, status: 'complete', result: response, execution })).toBe(true);
    expect(isExplorationAnswer({ ...answer, status: 'complete', result: response })).toBe(false);
    expect(isExplorationReservation({ answer: { ...answer, status: 'complete', result: response, execution },
      keyDigest: digest, expectedStudyRevision: 1 })).toBe(false);
    expect(isExplorationAnswer({ ...answer, scope: { ...answer.scope, studyId: 'other-study' } })).toBe(false);
    expect(isExplorationAnswer({ ...answer, scope: { ...answer.scope, selectedCount: 0, sources: [], excludedCount: 1 } })).toBe(false);
    expect(isExplorationAnswer({ ...answer, question: 'x'.repeat(2001) })).toBe(false);
    expect(isExplorationAnswer({ ...answer, status: 'recovery-required', failureKind: 'timeout' })).toBe(true);
    expect(isExplorationAnswer({ ...answer, status: 'failed' })).toBe(false);
  });

  it('refuses citations to records outside immutable scope but keeps unresolved claims honest', () => {
    const complete = { ...answer, status: 'complete', execution, result: response };
    expect(isExplorationAnswer(complete)).toBe(true);
    const unknownRef = { ...response, findings: [{ ...response.findings[0], supporting: [{ quote: 'Claimed quote', turnIndex: 2 }] }] };
    expect(isExplorationAnswer({ ...complete, result: unknownRef })).toBe(true);
    const foreignRef = { ...response, findings: [{ ...response.findings[0], supporting: [{ interviewId: 'other-record', quote: 'Claimed quote', turnIndex: 2 }] }] };
    expect(isExplorationAnswer({ ...complete, result: foreignRef })).toBe(false);
    expect(isExplorationAnswer({ ...complete, extra: 'unchecked' })).toBe(false);
  });

  it('validates exact provenance and closed completion/failure operation shapes', () => {
    expect(isProviderExecution(execution)).toBe(true);
    expect(isProviderExecution({ ...execution, aiTransport: 'cloudflare-gateway' })).toBe(true);
    expect(isProviderExecution({ ...execution, aiTransport: 'direct' })).toBe(false);
    expect(isProviderExecution({ ...execution, model: '' })).toBe(false);
    // The stored check is the provenance check, with its one 200-character bound.
    expect(isProviderExecution({ ...execution, model: 'm'.repeat(201) })).toBe(false);
    const complete = { studyId: 'study-a', answerId: 'answer-a', requestFingerprint: digest, result: response, execution, now: 2 };
    expect(isCompleteExplorationInput(complete)).toBe(true);
    expect(isCompleteExplorationInput({ ...complete, now: NaN })).toBe(false);
    expect(isCompleteExplorationInput({ ...complete, receipt: 'arbitrary-browser-authority' })).toBe(false);
    expect(isFailExplorationInput({ studyId: 'study-a', answerId: 'answer-a', requestFingerprint: digest,
      status: 'recovery-required', failureKind: 'network', now: 2 })).toBe(true);
  });

  it('enforces UTF-8 serialized result cap and bounded position claims without trusting model IDs', () => {
    expect(isExplorationResponse(response)).toBe(true);
    const oversized = { answer: 'A bounded narrative.', limitations: [], findings: Array.from({ length: 20 }, () => ({
      heading: 'Concern', interpretation: 'Recorded limitation.', supporting: Array.from({ length: 10 }, () => ({
        quote: '汉'.repeat(2000), turnIndex: 1, interviewId: 'interview-a',
      })), challenging: [], uncertain: [],
    })) };
    expect(serializedBytes(oversized)).toBeGreaterThan(128 * 1024);
    expect(isExplorationResponse(oversized)).toBe(false);
  });
});
