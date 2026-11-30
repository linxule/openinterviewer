import type { StoredInterview, StudyConfig } from '@/types';
import { projectStudyConfig } from './studyConfigFields';

/**
 * Interpretation uses the collection's original meanings; execution still
 * uses the currently authorized provider/model. Legacy records never borrow
 * newer labels or research questions that were not recorded at collection.
 */
export function interviewAnalysisConfig(interview: StoredInterview, current: StudyConfig): StudyConfig {
  // The snapshot is kept as saved and may carry fields this version no
  // longer has; the analysis input is a current configuration.
  const original: StudyConfig = interview.collectionConfig
    ? projectStudyConfig({ ...interview.collectionConfig }) as unknown as StudyConfig
    : {
      ...current,
      name: interview.studyName,
      description: '',
      researchQuestion: 'Original collection research question unavailable (legacy record).',
      coreQuestions: [],
      topicAreas: [],
      profileSchema: [],
      interviewerInstructions: interview.conductedWithInstructions,
    };
  return {
    ...original,
    aiProvider: current.aiProvider,
    aiModel: current.aiModel,
    enableReasoning: current.enableReasoning,
  };
}
