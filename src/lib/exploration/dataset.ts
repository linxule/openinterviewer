import type { StoredInterview } from '@/types';
import { MAX_EXPLORATION_CORPUS_BYTES, MAX_EXPLORATION_SELECTED_INTERVIEWS } from './types';
import { serializedBytes } from '../byteSize';
import { explorationCorpus } from './corpus';
import { sha256Hex } from '../digest';

/** Stable JSON for hashes: property insertion order and selection order do not change scope identity. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  throw new Error('invalid immutable dataset input');
}

export function datasetDigest(value: unknown): Promise<string> {
  return sha256Hex(canonicalJson(value));
}

/** Analysis retries, summaries and execution timestamps do not alter source identity. */
export async function immutableSourceContentHash(interview: StoredInterview): Promise<string> {
  return datasetDigest({
    interviewId: interview.id,
    studyId: interview.studyId,
    studyRevision: interview.studyRevision ?? null,
    transcript: interview.transcript,
    participantProfile: interview.participantProfile,
    collectionConfig: interview.collectionConfig ?? null,
  });
}

/** Counts the exact serialized provider records, including expanded unknown profile labels. */
export function explorationCorpusBytes(interviews: StoredInterview[]): number {
  return serializedBytes(explorationCorpus(interviews));
}

export function assertExplorationCorpus(interviews: StoredInterview[]):
  | { status: 'ok'; bytes: number }
  | { status: 'empty' }
  | { status: 'too-large'; reason: 'interviews' | 'bytes'; maximum: number; actual: number } {
  if (interviews.length === 0) return { status: 'empty' };
  if (interviews.length > MAX_EXPLORATION_SELECTED_INTERVIEWS) return {
    status: 'too-large', reason: 'interviews', maximum: MAX_EXPLORATION_SELECTED_INTERVIEWS, actual: interviews.length,
  };
  const bytes = explorationCorpusBytes(interviews);
  return bytes > MAX_EXPLORATION_CORPUS_BYTES
    ? { status: 'too-large', reason: 'bytes', maximum: MAX_EXPLORATION_CORPUS_BYTES, actual: bytes }
    : { status: 'ok', bytes };
}
