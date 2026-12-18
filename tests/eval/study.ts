import { DEFAULT_INSTRUCTIONS } from '@/lib/protocol/startingTexts';
import type { Protocol } from '@/lib/protocol/types';
import type { EvalGuideMode, ModelChoice, RunRecord } from './types';

/**
 * The one synthetic study every persona is interviewed for. The run's
 * instructions are its one instruction block; with none, it has a new study's
 * default block. An added block (a pace, for example) follows it.
 */
export function evalStudy(
  interviewer: ModelChoice,
  instructions: RunRecord['instructions'],
  added: RunRecord['addedInstructions'] = null,
  guideMode: EvalGuideMode = 'questions',
): Protocol {
  const mainKind = guideMode === 'aspects' ? 'aspect' : 'question';
  return {
    name: 'Keeping up with work',
    description: 'A synthetic study for the interview evaluation. No real participant takes part.',
    researchQuestion: 'How do people in small teams decide what to let go of when their work grows faster than their time?',
    topicAreas: ['Workload change', 'Deciding what to set aside', 'What happens afterwards'],
    languages: ['en'],
    consent: { label: { en: 'Consent' }, blocks: [{ text: { en: 'Synthetic consent text.' } }], acceptLabel: { en: 'I agree' } },
    guide: [
      { id: 'opening', kind: 'opening', text: 'Invite them to describe their own situation', probes: [] },
      { id: 'role', kind: 'profile', field: { label: 'Role', extractionHint: 'Their job or role and the size of their team', required: true } },
      { id: 'workload', kind: mainKind, text: 'How has your workload changed over the past year?', probes: [] },
      { id: 'set-aside', kind: mainKind, text: 'When there is more to do than time allows, how do you decide what to set aside?', probes: [] },
      { id: 'afterwards', kind: mainKind, text: 'What happens to the things you set aside?', probes: [] },
      { id: 'closing', kind: 'closing', text: 'Ask whether there is anything else they want to add', probes: [] },
    ],
    instructions: [
      ...(instructions ? [{ title: '', text: instructions.text }] : [{ ...DEFAULT_INSTRUCTIONS }]),
      ...(added ? [{ title: added.title, text: added.text }] : []),
    ],
    thankYou: { en: 'Thank you.' },
    voice: 'off',
    unfinished: 'discard',
    models: { interview: interviewer, reading: interviewer, crossCase: interviewer, explore: interviewer },
    conversationReasoning: 'low',
    reading: { focus: 'Synthetic.', codebook: [], language: 'en' },
  };
}
