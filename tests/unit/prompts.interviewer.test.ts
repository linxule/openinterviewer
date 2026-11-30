// @vitest-environment node

// What the 6.0 interviewer is told. The snapshot file is the whole prompt a
// provider receives for one fixture protocol, for a person to read.

import { describe, expect, it } from 'vitest';
import type { Turn } from '@/lib/conversation/types';
import {
  buildInterviewerPrompt,
  CLOSE_AT_SHARE,
  CLOSE_STATE,
  foldGuideState,
  MODEL_INPUT_CHARS,
} from '@/lib/prompts/interview';
import { makeProtocol } from '../fixtures/protocol';

const EXECUTION = { release: 'test', model: 'served', routedProvider: null };

function interviewer(seq: number, text: string, fields: Partial<Extract<Turn, { role: 'interviewer' }>> = {}): Turn {
  return { seq, at: seq * 60_000, role: 'interviewer', text, covered: [], revisit: [], profile: [], concludes: false, execution: EXECUTION, ...fields };
}

function participant(seq: number, text: string): Turn {
  return { seq, at: seq * 60_000, role: 'participant', text, messageId: `m${seq}` };
}

const conversation: Turn[] = [
  interviewer(1, 'To start, could you tell me about your work and your team?'),
  participant(2, 'I teach maths, in a team of four. Since the merger it has been a lot.'),
  interviewer(3, 'You said "since the merger". What changed?', {
    covered: ['opening', 'not-in-the-guide'],
    profile: [{ fieldId: 'role', value: 'Maths teacher, team of four', status: 'extracted' }],
    revisit: [2, 3, 40],
  }),
  participant(4, 'Twice the classes. I stopped marking homework in detail.'),
];

describe('the interviewer prompt', () => {
  it('is the snapshot for the opening and for a later turn', async () => {
    const protocol = makeProtocol();
    const opening = buildInterviewerPrompt({ protocol, language: 'fr', turns: [], minutesSinceConsent: 0 });
    const later = buildInterviewerPrompt({ protocol, language: 'fr', turns: conversation, minutesSinceConsent: 12.7 });

    expect(later.system).toBe(opening.system);
    await expect([
      '=== system (every turn) ===', opening.system,
      '=== input (the opening) ===', opening.input,
      '=== input (after four turns) ===', later.input,
    ].join('\n\n')).toMatchFileSnapshot('./__snapshots__/interviewer-prompt.txt');
  });

  it("starts with the researcher's instructions, word for word and in their order", () => {
    const protocol = makeProtocol();
    const { system } = buildInterviewerPrompt({ protocol, language: 'en', turns: [], minutesSinceConsent: 0 });

    const [first, second] = protocol.instructions;
    expect(system.startsWith(`${first.title}\n${first.text}\n\n${second.text}\n\n`)).toBe(true);
  });

  it('tells the interviewer to close once the conversation nears the model input limit', () => {
    const protocol = makeProtocol();
    const long = 'word '.repeat(MODEL_INPUT_CHARS * CLOSE_AT_SHARE / 5);
    const short = buildInterviewerPrompt({ protocol, language: 'en', turns: conversation, minutesSinceConsent: 5 });
    const near = buildInterviewerPrompt({ protocol, language: 'en', turns: [...conversation, interviewer(5, 'Go on.'), participant(6, long)], minutesSinceConsent: 5 });

    expect(short.input).not.toContain(CLOSE_STATE);
    expect(near.input).toContain(CLOSE_STATE);
    expect(near.input).toContain(long);
  });

  it('closes at the same share of a smaller input limit when one is given', () => {
    const protocol = makeProtocol();
    const limit = 2_000;
    const answer = 'word '.repeat(limit * CLOSE_AT_SHARE / 5);

    expect(buildInterviewerPrompt({ protocol, language: 'en', turns: conversation, minutesSinceConsent: 5, inputLimit: limit }).input).not.toContain(CLOSE_STATE);
    expect(buildInterviewerPrompt({ protocol, language: 'en', turns: [...conversation, participant(5, answer)], minutesSinceConsent: 5, inputLimit: limit }).input).toContain(CLOSE_STATE);
  });
});

describe('foldGuideState', () => {
  it('keeps what the guide and transcript hold: covered ids, the latest profile update, and the latest revisit list', () => {
    const turns = [
      ...conversation,
      interviewer(5, 'Which homework?', {
        covered: ['set-aside'],
        profile: [{ fieldId: 'role', value: null, status: 'refused' }, { fieldId: 'set-aside', value: 'x', status: 'extracted' }],
        revisit: [4],
      }),
    ];

    const state = foldGuideState(makeProtocol().guide, turns);

    expect([...state.covered]).toEqual([['opening', 3], ['set-aside', 5]]);
    expect([...state.profile.values()]).toEqual([{ fieldId: 'role', value: null, status: 'refused' }]);
    expect(state.revisit).toEqual([4]);
  });
});
