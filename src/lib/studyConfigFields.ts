// The study configuration fields this version knows. Saving refuses any other
// field (studyConfigValidation.ts); reading a stored configuration drops them
// (projectStudyConfig), so a field a later release removes never makes a
// stored study unreadable or unsaveable. The compiler ties each list to its type.
import type { ProfileField, StudyConfig } from '@/types';

const STUDY_CONFIG_KEYS = {
  id: true,
  name: true,
  description: true,
  researchQuestion: true,
  coreQuestions: true,
  topicAreas: true,
  profileSchema: true,
  aiBehavior: true,
  aiProvider: true,
  aiModel: true,
  consentText: true,
  researcherContact: true,
  thankYouText: true,
  interviewerInstructions: true,
  interviewLanguages: true,
  consentTextTranslations: true,
  thankYouTextTranslations: true,
  voiceInput: true,
  createdAt: true,
  parentStudyId: true,
  parentStudyName: true,
  generatedFrom: true,
  linksEnabled: true,
  linkExpiration: true,
  enableReasoning: true,
} as const satisfies Record<keyof StudyConfig, true>;

const PROFILE_FIELD_KEYS = {
  id: true,
  label: true,
  extractionHint: true,
  required: true,
  options: true,
} as const satisfies Record<keyof ProfileField, true>;

export const STUDY_CONFIG_FIELDS: ReadonlySet<string> = new Set(Object.keys(STUDY_CONFIG_KEYS));
export const PROFILE_FIELD_FIELDS: ReadonlySet<string> = new Set(Object.keys(PROFILE_FIELD_KEYS));

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pick(value: object, fields: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.has(key)));
}

/**
 * A stored configuration with only the fields this version knows, top level
 * and per profile field. Stored configurations were validated when written.
 */
export function projectStudyConfig(config: object): StudyConfig {
  const projected = pick(config, STUDY_CONFIG_FIELDS);
  if (Array.isArray(projected.profileSchema)) {
    projected.profileSchema = projected.profileSchema.map((field) => (
      isRecord(field) ? pick(field, PROFILE_FIELD_FIELDS) : field
    ));
  }
  return projected as unknown as StudyConfig;
}
