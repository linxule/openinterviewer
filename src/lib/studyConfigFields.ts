// The study configuration fields this version knows. Saving refuses any other
// field (studyConfigValidation.ts); reading a stored configuration drops them
// (projectStudyConfig), so a field a later release removes never makes a
// stored study unreadable or unsaveable.

export const STUDY_CONFIG_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'name',
  'description',
  'researchQuestion',
  'coreQuestions',
  'topicAreas',
  'profileSchema',
  'aiBehavior',
  'aiProvider',
  'aiModel',
  'aiProviderCommitment',
  'consentText',
  'researcherContact',
  'thankYouText',
  'interviewerInstructions',
  'interviewLanguages',
  'consentTextTranslations',
  'thankYouTextTranslations',
  'voiceInput',
  'createdAt',
  'parentStudyId',
  'parentStudyName',
  'generatedFrom',
  'linksEnabled',
  'linkExpiration',
  'enableReasoning',
]);

export const PROFILE_FIELD_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'label',
  'extractionHint',
  'required',
  'options',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function pick(value: Record<string, unknown>, fields: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.has(key)));
}

/** A stored configuration with only the fields this version knows, top level and per profile field. */
export function projectStudyConfig(config: Record<string, unknown>): Record<string, unknown> {
  const projected = pick(config, STUDY_CONFIG_FIELDS);
  if (Array.isArray(projected.profileSchema)) {
    projected.profileSchema = projected.profileSchema.map((field) => (
      isPlainRecord(field) ? pick(field, PROFILE_FIELD_FIELDS) : field
    ));
  }
  return projected;
}
