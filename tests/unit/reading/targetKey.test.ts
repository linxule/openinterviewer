// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { targetKey, type MemoTarget } from '@/lib/reading/types';
import { defaultLinkLabel } from '@/lib/storage/types';

describe('the one string form of a target', () => {
  it('gives two targets the same key exactly when they are the same target, whatever their ids contain', () => {
    const targets: MemoTarget[] = [
      { kind: 'study' },
      { kind: 'interview', interviewId: 'a' },
      { kind: 'passage', passageId: 'a' },
      { kind: 'code', codeId: 'a' },
      { kind: 'pattern', crossCaseId: 'a:b', patternId: 'c' },
      { kind: 'pattern', crossCaseId: 'a', patternId: 'b:c' },
      { kind: 'pattern', crossCaseId: 'a","b', patternId: 'c' },
    ];
    const keys = targets.map(targetKey);
    expect(new Set(keys).size).toBe(targets.length);
    expect(targetKey({ kind: 'pattern', crossCaseId: 'a:b', patternId: 'c' })).toBe(keys[4]);
  });
});

describe('a link\'s default label', () => {
  it('names the day the link was made, in UTC', () => {
    expect(defaultLinkLabel(Date.UTC(2026, 11, 2, 23, 59))).toBe('Link made 2 Dec 2026');
    expect(defaultLinkLabel(Date.UTC(2027, 0, 31))).toBe('Link made 31 Jan 2027');
  });
});
