import { describe, expect, it } from 'vitest';
import { followupProtocol } from '@/lib/prompts/reading';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import { validateProtocol } from '@/lib/protocol/validate';

const parent = (voices: Pick<Protocol, 'voice' | 'interviewerVoice'>): Protocol => ({
  ...startingProtocol({
    name: 'Night shifts',
    researchQuestion: 'How do nurses hand over?',
    languages: ['en', 'fr'],
    model: { provider: 'claude', model: 'claude-haiku-5-5' },
    readingLanguage: 'en',
  }),
  ...voices,
});

const suggestion = { name: 'Handover follow-up', researchQuestion: 'What is left unsaid at handover?', coreQuestions: ['What did you leave out?'] };

describe('a follow-up study', () => {
  it('has the interviewer’s questions spoken as its parent does, with the participant’s voice setting', () => {
    for (const interviewerVoice of ['provider', 'device'] as const) {
      const next = followupProtocol(parent({ voice: 'provider', interviewerVoice }), 'study-parent', suggestion);
      expect(next).toMatchObject({ voice: 'provider', interviewerVoice, parentStudyId: 'study-parent' });
      expect(validateProtocol(next)).toMatchObject({ ok: true });
    }
  });

  it('leaves the setting out when its parent’s questions are text only', () => {
    expect(followupProtocol(parent({ voice: 'off' }), 'study-parent', suggestion)).not.toHaveProperty('interviewerVoice');
    expect(followupProtocol(parent({ voice: 'off', interviewerVoice: 'off' }), 'study-parent', suggestion)).not.toHaveProperty('interviewerVoice');
  });
});
