// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { ALL_ASKED, buildInterviewerPrompt, CLOSE_STATE, type InterviewerInput, type PromptTurn } from '@/lib/prompts/interview';
import { makeProtocol } from '../fixtures/protocol';

const protocol = makeProtocol();
const twoClosings = makeProtocol({
  guide: [...protocol.guide, { id: 'feedback', kind: 'closing', text: 'How was the interview for you?', probes: [] }],
});

function asked(seq: number, covered: string[]): Extract<PromptTurn, { role: 'interviewer' }> {
  return { seq, role: 'interviewer', text: 'Tell me more.', covered, profile: [], revisit: [] };
}

function answer(seq: number, text: string): PromptTurn {
  return { seq, role: 'participant', text };
}

function input(turns: PromptTurn[], options: Partial<InterviewerInput> = {}): string {
  return buildInterviewerPrompt({ protocol, language: 'en', turns, ...options }).input;
}

describe('the live state at the end of an interviewer turn', () => {
  it('starts with the whole transcript, then lists what remains in guide order', () => {
    const turns: PromptTurn[] = [
      asked(1, ['opening']),
      answer(2, 'I do a bit of everything.'),
      { ...asked(3, ['unknown']), revisit: [2, 3], profile: [{ fieldId: 'role', value: 'a bit of everything', status: 'vague' }] },
      answer(4, 'Last week I did the rota.\nBoth night shifts.'),
    ];
    const [transcript, now] = input(turns, { protocol: twoClosings, minutesSinceConsent: 7.9 }).split('\n\nNOW\n');
    expect(transcript).toBe(`THE CONVERSATION SO FAR
[1] INTERVIEWER: Tell me more.

[2] PARTICIPANT: I do a bit of everything.

[3] INTERVIEWER: Tell me more.

[4] PARTICIPANT: Last week I did the rota.
Both night shifts.`);
    expect(now.split('\n')).toEqual([
      'Already asked or covered: opening',
      'Main questions not yet asked: set-aside',
      'Closing questions not yet asked: closing, feedback',
      'Required profile items still pending: role',
      'You meant to come back to: 2',
      'Elapsed: 7 min since consent. Participant answers so far: 2.',
    ]);
  });

  it('counts no answers at the opening and does not invent an elapsed time', () => {
    const opening = input([]);
    expect(opening).toContain('Already asked or covered: none');
    expect(opening).toContain('Main questions not yet asked: opening, set-aside');
    expect(opening).toContain('Required profile items still pending: role');
    expect(opening).toContain('You meant to come back to: none');
    expect(opening).toContain('Participant answers so far: 0.');
    expect(opening).not.toMatch(/\d+ min since consent|NaN/);
  });

  it.each(['extracted', 'refused'] as const)('does not press for a required detail once it is %s', (status) => {
    const prompt = input([
      asked(1, ['opening']),
      answer(2, status === 'refused' ? 'I would rather skip that.' : 'Nurse'),
      { ...asked(3, ['set-aside']), profile: [{ fieldId: 'role', value: status === 'refused' ? null : 'Nurse', status }] },
    ]);
    expect(prompt).toContain('Required profile items still pending: none');
  });

  it('moves from the last main item to the closings, then makes the farewell the default even with a pending profile', () => {
    const turns = [asked(1, ['set-aside', 'opening']), answer(2, 'We changed the rota.')];
    const transition = input(turns);
    expect(transition).toContain('All main guide questions are covered.');
    expect(transition).toMatch(/at most one essential follow-up.*next closing question/i);
    expect(transition).not.toContain(ALL_ASKED);
    const followedUp = [...turns, asked(3, []), answer(4, 'I swapped Tuesdays.')];
    expect(input(followedUp)).toMatch(/ask the next closing question now.*closing/i);
    expect(input(followedUp)).not.toContain('essential follow-up');
    const done = input([...followedUp, asked(5, ['closing']), answer(6, 'That was the last change.')]);
    expect(done).toContain('Closing questions not yet asked: none');
    expect(done).toContain('Required profile items still pending: role');
    expect(done).toContain('Every guide item, including closing, has been asked: write a brief, natural farewell and set next to "end"');
    expect(done).toContain('unless the participant just asked a direct question or opened an unfinished thought in reply to your closing question');
  });
});

describe('reserving space for the closing and the farewell', () => {
  const turns = [asked(1, ['opening']), answer(2, 'Our team grew.')];

  it('counts participant answers, not messages, and reserves CLOSE_STATE until at most one question remains', () => {
    expect(input(turns, { protocol: twoClosings, turnBudget: 5 })).not.toContain(CLOSE_STATE);
    const close = input(turns, { protocol: twoClosings, turnBudget: 4 });
    expect(close).not.toContain(CLOSE_STATE);
    expect(close).toContain('Your remaining turn budget leaves room only for the remaining closing questions and your farewell.');
    expect(close).toMatch(/ask the next closing question now.*closing.*"continue"/i);
    const next = input([...turns, asked(3, ['closing']), answer(4, 'We hired Lee.')], { protocol: twoClosings, turnBudget: 4 });
    expect(next).toContain(CLOSE_STATE);
    expect(next).toMatch(/ask the next closing question now.*feedback.*"continue"/i);
  });

  it.each([2, 1])('with a budget of %i and one answer already given, does not ask an unanswerable closing', (turnBudget) => {
    const close = input(turns, { turnBudget });
    expect(close).toContain(CLOSE_STATE);
    expect(close).toMatch(/farewell now and set next to "end"/i);
    expect(close).not.toMatch(/ask the next closing question now/i);
  });

  it('paces an uncapped conversation at the character threshold and asks at most one closing before farewell even when two closings exist', () => {
    const close = input(turns, { protocol: twoClosings, inputLimit: 60 });
    expect(close).toContain(CLOSE_STATE);
    expect(close).toMatch(/ask the next closing question now.*closing/i);
    const done = input([...turns, asked(3, ['closing']), answer(4, 'No more.')], { protocol: twoClosings, inputLimit: 60, turnBudget: 20 });
    expect(done).toContain(CLOSE_STATE);
    expect(done).toMatch(/farewell now and set next to "end"/i);
    expect(done).not.toMatch(/ask the next closing question now/i);
  });
});
