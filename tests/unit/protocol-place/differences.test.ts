import { describe, expect, it } from 'vitest';
import { protocolDifferences } from '@/components/protocol/versions/differences';
import type { Protocol } from '@/lib/protocol/types';
import { upgradedProtocol } from './fixtures';

const withPrototype = (observeInteractions?: true): Protocol => ({
  ...upgradedProtocol(),
  stimulus: {
    title: 'Triage prototype',
    task: '',
    source: { kind: 'html', stimulusId: 'stim-triage', sha256: 'a'.repeat(64), ...(observeInteractions ? { observeInteractions } : {}) },
  },
});

describe('what a saved version and a draft say differently', () => {
  it('names a change to spoken interviewer questions, and none when off is only written differently', () => {
    const saved = upgradedProtocol();
    expect(protocolDifferences(saved, { ...saved, interviewerVoice: 'provider' })).toEqual([{
      section: 'Settings',
      voice: 'interface',
      lang: undefined,
      noun: undefined,
      saved: [{ position: null, text: 'Spoken interviewer questions: Off · Text only' }],
      draft: [{ position: null, text: 'Spoken interviewer questions: AI voice service · Spoken aloud by the study’s AI provider' }],
    }]);
    expect(protocolDifferences(saved, { ...saved, interviewerVoice: 'off' })).toEqual([]);
  });

  it('names observing an HTML prototype’s interactions being turned on or off', () => {
    const difference = protocolDifferences(withPrototype(), withPrototype(true));
    expect(difference).toHaveLength(1);
    expect(difference[0]).toMatchObject({
      section: 'Prototype or artifact',
      saved: [{ position: null, text: 'Observe prototype interactions: Off' }],
      draft: [{ position: null, text: 'Observe prototype interactions: On' }],
    });
    expect(protocolDifferences(withPrototype(true), withPrototype(true))).toEqual([]);
  });
});
