// Identity of a study-create request: the scoped digest of its
// Idempotency-Key, the fingerprint of the intent bound to that key, and the
// study minted for it. The workspace store keeps the digest and fingerprint,
// so their byte layout must not change while receipts are live.

import { createHash, randomUUID } from 'crypto';
import { isUuid } from './wire/types';
import type { StoredStudy, StudyConfig } from '@/types';

const NUL = Buffer.from([0]);
/** Fixed member of the digest input; every stored create receipt was hashed with it. */
const KEY_SCOPE = 'standalone';

export function parseIdempotencyKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  return isUuid(key) ? key : null;
}

export function hashCreateIdempotencyKey(rawKey: string): string {
  return createHash('sha256')
    .update('oi:create-idempotency:v1')
    .update(NUL)
    .update(KEY_SCOPE)
    .update(NUL)
    .update(rawKey)
    .digest('hex');
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    output[key] = sortKeys(input[key]);
  }
  return output;
}

/** The configuration without its server-assigned id and creation time, keys sorted. */
export function canonicalCreateJson(config: StudyConfig): string {
  const { id: _id, createdAt: _createdAt, ...rest } = config;
  return JSON.stringify(sortKeys(rest));
}

export function createFingerprint(config: StudyConfig): string {
  return createHash('sha256')
    .update('oi:create-fp:v1')
    .update(NUL)
    .update(canonicalCreateJson(config))
    .digest('hex');
}

export function mintCreateStudy(config: StudyConfig, now = Date.now(), studyId: string = randomUUID()): StoredStudy {
  const owned: StudyConfig = { ...config, id: studyId, createdAt: now };
  return {
    id: studyId,
    config: owned,
    createdAt: now,
    updatedAt: now,
    interviewCount: 0,
    isLocked: false,
    revision: 1,
  };
}
