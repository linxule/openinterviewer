import type { StudyConfig } from '@/types';
import type { ModelChoice, RunRecord } from './types';

/** The one synthetic study every persona is interviewed for. */
export function evalStudy(interviewer: ModelChoice, instructions: RunRecord['instructions']): StudyConfig {
  return {
    id: 'eval-study',
    name: 'Keeping up with work',
    description: 'A synthetic study for the interview evaluation. No real participant takes part.',
    researchQuestion: 'How do people in small teams decide what to let go of when their work grows faster than their time?',
    coreQuestions: [
      'How has your workload changed over the past year?',
      'When there is more to do than time allows, how do you decide what to set aside?',
      'What happens to the things you set aside?',
    ],
    topicAreas: ['Workload change', 'Deciding what to set aside', 'What happens afterwards'],
    profileSchema: [
      { id: 'role', label: 'Role', extractionHint: 'Their job or role and the size of their team', required: true },
    ],
    aiBehavior: 'standard',
    aiProvider: interviewer.provider,
    aiModel: interviewer.model,
    ...(instructions ? { interviewerInstructions: instructions.text } : {}),
    consentText: 'Synthetic consent text.',
    createdAt: 1_700_000_000_000,
  };
}
