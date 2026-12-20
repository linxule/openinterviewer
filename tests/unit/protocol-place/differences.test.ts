import { describe, expect, it } from 'vitest';
import { protocolDifferences } from '@/components/protocol/versions/differences';
import type { Protocol } from '@/lib/protocol/types';
import { ANA, upgradedProtocol } from './fixtures';

const withPrototype = (observeInteractions?: true): Protocol => ({
  ...upgradedProtocol(),
  stimulus: {
    title: 'Triage prototype',
    task: '',
    source: { kind: 'html', stimulusId: 'stim-triage', sha256: 'a'.repeat(64), ...(observeInteractions ? { observeInteractions } : {}) },
  },
});

describe('what a saved version and an interview protocol draft say differently', () => {
  it('names a change to spoken interviewer questions, and none when off is only written differently', () => {
    const saved = upgradedProtocol();
    expect(protocolDifferences(saved, { ...saved, interviewerVoice: 'provider' })).toEqual([{
      section: 'Voice and unfinished interviews',
      voice: 'interface',
      lang: undefined,
      noun: undefined,
      saved: [{ position: null, text: 'Spoken interviewer questions: Off · Text only' }],
      draft: [{ position: null, text: 'Spoken interviewer questions: AI voice service · Questions spoken aloud' }],
    }]);
    expect(protocolDifferences(saved, { ...saved, interviewerVoice: 'off' })).toEqual([]);
  });

  it('names observing an HTML prototype’s interactions being turned on or off', () => {
    const difference = protocolDifferences(withPrototype(), withPrototype(true));
    expect(difference).toHaveLength(1);
    expect(difference[0]).toMatchObject({
      section: 'Prototype or stimulus',
      saved: [{ position: null, text: 'Observe prototype interactions: Off' }],
      draft: [{ position: null, text: 'Observe prototype interactions: On' }],
    });
    expect(protocolDifferences(withPrototype(true), withPrototype(true))).toEqual([]);
  });

  it('names official thinking level changes on models.interview', () => {
    const saved = upgradedProtocol();
    const highEffort: Protocol = {
      ...saved,
      models: {
        ...saved.models,
        interview: { ...saved.models.interview, effort: 'xhigh' },
      },
      conversationReasoning: 'xhigh',
    };
    expect(protocolDifferences(saved, highEffort)).toEqual([{
      section: 'Live AI interviewer',
      voice: 'interface',
      lang: undefined,
      noun: undefined,
      saved: [{ position: null, text: 'Interviewer thinking: Low' }],
      draft: [{ position: null, text: 'Interviewer thinking: XHigh' }],
    }]);
  });

  it('ignores non-interview slice differences (study framing and analysis protocol) that saveInterviewProtocol preserves', () => {
    const saved = upgradedProtocol();
    const withOrthogonalEdits: Protocol = {
      ...saved,
      name: 'Renamed on Overview',
      researchQuestion: 'Updated research question on Overview?',
      description: 'Updated study description.',
      topicAreas: ['Updated topic'],
      reading: {
        focus: 'Updated reading focus in Analysis protocol.',
        language: 'fr',
        codebook: [{ id: 'code-1', label: 'Peer verification', definition: 'Checking with colleagues', addedBy: ANA.id }],
      },
      models: {
        ...saved.models,
        reading: { provider: 'claude', model: 'claude-sonnet-5-5' },
        crossCase: { provider: 'claude', model: 'claude-sonnet-5-5' },
        explore: { provider: 'claude', model: 'claude-sonnet-5-5' },
      },
    };
    expect(protocolDifferences(saved, withOrthogonalEdits)).toEqual([]);
  });
});
