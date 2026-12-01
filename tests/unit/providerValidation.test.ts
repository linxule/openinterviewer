// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  validateFollowupStudy,
  validateInterviewerReply,
  validatePracticeTurns,
} from '@/lib/providerValidation';

const validReply = {
  next: 'continue',
  text: 'Tell me about your current role.',
  asks: 'role',
  covered: ['opening'],
  revisit: [2],
  profile: [{ fieldId: 'role', value: 'Engineer', status: 'extracted' }],
};

const validFollowupStudy = {
  name: 'Follow-up: Speed vs thoroughness',
  researchQuestion: 'When does speed beat thoroughness?',
  coreQuestions: ['When is speed most important?', 'What breaks when you rush?'],
};

// Mutation fixtures are intentionally untyped (malformed inputs).
const clone = <T>(value: T): any => JSON.parse(JSON.stringify(value));

describe('validateInterviewerReply', () => {
  it('accepts a valid reply and normalizes bracketed guide ids', () => {
    expect(validateInterviewerReply(validReply)).toEqual({
      ends: false,
      text: 'Tell me about your current role.',
      asks: 'role',
      covered: ['opening'],
      revisit: [2],
      profile: [{ fieldId: 'role', value: 'Engineer', status: 'extracted' }],
    });

    const bracketed = clone(validReply);
    bracketed.next = 'end';
    bracketed.asks = ' [closing-1] ';
    bracketed.covered = ['[q1]'];
    bracketed.profile[0].fieldId = '[role]';
    bracketed.profile[0].value = null;
    bracketed.profile[0].status = 'vague';
    expect(validateInterviewerReply(bracketed)).toEqual({
      ends: true,
      text: 'Tell me about your current role.',
      asks: 'closing-1',
      covered: ['q1'],
      revisit: [2],
      profile: [{ fieldId: 'role', value: null, status: 'vague' }],
    });
  });

  it('rejects non-object roots, unknown next values, and blank text', () => {
    for (const bad of [null, 'text', 42, ['text']]) {
      expect(() => validateInterviewerReply(bad)).toThrow();
    }
    for (const bad of [undefined, 'stop', true]) {
      const input = clone(validReply);
      input.next = bad;
      expect(() => validateInterviewerReply(input)).toThrow(/next/);
    }
    for (const bad of [undefined, '', '   ', 'x'.repeat(20_001)]) {
      const input = clone(validReply);
      input.text = bad;
      expect(() => validateInterviewerReply(input)).toThrow(/text/);
    }
  });

  it('rejects malformed asks, covered, revisit, and profile entries', () => {
    const badAsks = clone(validReply);
    badAsks.asks = 42;
    expect(() => validateInterviewerReply(badAsks)).toThrow(/asks/);

    const badRevisit = clone(validReply);
    badRevisit.revisit = [0];
    expect(() => validateInterviewerReply(badRevisit)).toThrow(/revisit/);

    const missingValue = clone(validReply);
    missingValue.profile = [{ fieldId: 'role', status: 'vague' }];
    expect(() => validateInterviewerReply(missingValue)).toThrow(/profile\[0\]\.value/);

    const oversizedProfile = clone(validReply);
    oversizedProfile.profile = Array.from({ length: 51 }, () => ({
      fieldId: 'role', value: 'Engineer', status: 'extracted',
    }));
    expect(() => validateInterviewerReply(oversizedProfile)).toThrow(/profile/);
  });
});

describe('validatePracticeTurns', () => {
  it('assigns 1-based seqs to valid interviewer and participant turns and rejects malformed turns', () => {
    const turns = validatePracticeTurns([
      { role: 'interviewer', text: 'Welcome.', covered: ['opening'], revisit: [], profile: [] },
      { role: 'participant', text: 'Hello.' },
    ]);
    expect(turns).toEqual([
      { seq: 1, role: 'interviewer', text: 'Welcome.', covered: ['opening'], revisit: [], profile: [] },
      { seq: 2, role: 'participant', text: 'Hello.' },
    ]);
    expect(() => validatePracticeTurns([{ role: 'system', text: 'Hi' }])).toThrow(/role/);
    expect(() => validatePracticeTurns([{ role: 'interviewer', text: 'Hi' }])).toThrow(/covered/);
  });
});

describe('validateFollowupStudy', () => {
  it('accepts a valid follow-up study and returns it unchanged', () => {
    expect(validateFollowupStudy(validFollowupStudy)).toEqual(validFollowupStudy);
  });

  it('rejects missing or empty name instead of substituting the parent name', () => {
    for (const bad of [undefined, '', '   ']) {
      const input = clone(validFollowupStudy);
      input.name = bad;
      expect(() => validateFollowupStudy(input)).toThrow(/name/);
    }
  });

  it('rejects missing or empty researchQuestion instead of substituting a finding', () => {
    for (const bad of [undefined, '']) {
      const input = clone(validFollowupStudy);
      input.researchQuestion = bad;
      expect(() => validateFollowupStudy(input)).toThrow(/researchQuestion/);
    }
  });

  it('rejects missing, empty, or malformed coreQuestions', () => {
    for (const bad of [undefined, [], ['ok', 42]]) {
      const input = clone(validFollowupStudy);
      input.coreQuestions = bad;
      expect(() => validateFollowupStudy(input)).toThrow(/coreQuestions/);
    }
  });
});
