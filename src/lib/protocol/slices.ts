import type { InterviewerVoiceMode, VoiceInputMode } from '@/types';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import { ANALYSIS_EFFORT, INTERVIEW_DEFAULT_EFFORT, type ReasoningEffort } from '@/lib/providers/effort';
import { renderConsentPage } from './consentPage';
import { isGround, type Ground } from './ground';
import { startingProtocol } from './startingTexts';
import type {
  Code,
  GuideItem,
  LocalizedText,
  ModelChoice,
  Protocol,
  ProtocolStimulus,
} from './types';

export type ReadableProtocol = Omit<Protocol, 'languages'> & {
  languages: Protocol['languages'] | readonly InterviewLanguage[];
};

export interface StudyFraming {
  name: string;
  ground?: Ground;
  researchQuestion: string;
  description: string;
  topicAreas: string[];
  parentStudyId?: string;
}

export interface InterviewProtocolSlice {
  guide: GuideItem[];
  stimulus?: ProtocolStimulus | null;
  instructions: { title: string; text: string }[];
  languages: [InterviewLanguage, ...InterviewLanguage[]];
  consent: Protocol['consent'];
  thankYou: LocalizedText;
  researcherContact?: string;
  voice: VoiceInputMode;
  interviewerVoice?: InterviewerVoiceMode;
  unfinished: Protocol['unfinished'];
  model: ModelChoice;
  conversationReasoning: ReasoningEffort;
}

export interface AnalysisProtocolSlice {
  reading: Protocol['reading'];
  models: {
    reading: ModelChoice;
    crossCase: ModelChoice;
    explore: ModelChoice;
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively normalizes plain values for deterministic structural comparison
 * and hashing: object keys are sorted lexicographically and `undefined` fields
 * are omitted.
 */
export function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => [key, canonicalValue(entry)] as const);
  return Object.fromEntries(entries);
}

function cloneGuideItem(item: GuideItem): GuideItem {
  if (item.kind === 'profile') {
    return {
      id: item.id,
      kind: 'profile',
      field: {
        label: item.field.label,
        extractionHint: item.field.extractionHint,
        required: item.field.required,
        ...(item.field.options !== undefined ? { options: [...item.field.options] } : {}),
      },
    };
  }
  return {
    id: item.id,
    kind: item.kind,
    text: item.text,
    probes: [...item.probes],
  };
}

function cloneStimulus(stimulus: ProtocolStimulus | null | undefined): ProtocolStimulus | undefined {
  if (!stimulus) return undefined;
  return {
    title: stimulus.title,
    task: stimulus.task,
    source:
      stimulus.source.kind === 'url'
        ? { kind: 'url', url: stimulus.source.url }
        : {
            kind: 'html',
            stimulusId: stimulus.source.stimulusId,
            sha256: stimulus.source.sha256,
            ...(stimulus.source.observeInteractions === true ? { observeInteractions: true } : {}),
          },
  };
}

function cloneCode(code: Code): Code {
  return {
    id: code.id,
    label: code.label,
    ...(code.definition !== undefined ? { definition: code.definition } : {}),
    addedBy: code.addedBy,
  };
}

export function extractStudyFraming(protocol: ReadableProtocol): StudyFraming {
  return {
    name: protocol.name,
    ...(isGround(protocol.ground) ? { ground: protocol.ground } : {}),
    researchQuestion: protocol.researchQuestion,
    description: protocol.description,
    topicAreas: [...protocol.topicAreas],
    ...(protocol.parentStudyId !== undefined ? { parentStudyId: protocol.parentStudyId } : {}),
  };
}

export function applyStudyFraming(protocol: Protocol, framing: StudyFraming): Protocol {
  const { ground: _ground, parentStudyId: _parentStudyId, ...rest } = protocol;
  return {
    ...rest,
    name: framing.name,
    ...(framing.ground !== undefined ? { ground: framing.ground } : {}),
    researchQuestion: framing.researchQuestion,
    description: framing.description,
    topicAreas: Array.isArray(framing.topicAreas) ? [...framing.topicAreas] : framing.topicAreas,
    ...(framing.parentStudyId !== undefined ? { parentStudyId: framing.parentStudyId } : {}),
  };
}

export function extractInterviewProtocol(protocol: ReadableProtocol): InterviewProtocolSlice {
  const stimulus = cloneStimulus(protocol.stimulus);
  const effort = protocol.models.interview.effort ?? protocol.conversationReasoning;
  return {
    guide: protocol.guide.map(cloneGuideItem),
    ...(stimulus !== undefined ? { stimulus } : {}),
    instructions: protocol.instructions.map((block) => ({ title: block.title, text: block.text })),
    languages: [...protocol.languages] as Protocol['languages'],
    consent: {
      label: { ...protocol.consent.label },
      blocks: protocol.consent.blocks.map((block) => ({ text: { ...block.text } })),
      acceptLabel: { ...protocol.consent.acceptLabel },
    },
    thankYou: { ...protocol.thankYou },
    ...(protocol.researcherContact !== undefined ? { researcherContact: protocol.researcherContact } : {}),
    voice: protocol.voice,
    ...(protocol.interviewerVoice !== undefined && protocol.interviewerVoice !== 'off'
      ? { interviewerVoice: protocol.interviewerVoice }
      : {}),
    unfinished: protocol.unfinished,
    model: { ...protocol.models.interview, effort },
    conversationReasoning: effort,
  };
}

export function applyInterviewProtocol(protocol: Protocol, interview: InterviewProtocolSlice): Protocol {
  const {
    researcherContact: _researcherContact,
    interviewerVoice: _interviewerVoice,
    stimulus: _stimulus,
    ...rest
  } = protocol;
  const effort =
    (isPlainRecord(interview.model) && typeof interview.model.effort === 'string'
      ? (interview.model.effort as ReasoningEffort)
      : undefined)
    ?? interview.conversationReasoning
    ?? INTERVIEW_DEFAULT_EFFORT;
  return {
    ...rest,
    languages: Array.isArray(interview.languages)
      ? ([...interview.languages] as Protocol['languages'])
      : interview.languages,
    consent: interview.consent,
    guide: interview.guide,
    instructions: interview.instructions,
    thankYou: interview.thankYou,
    ...(interview.researcherContact !== undefined ? { researcherContact: interview.researcherContact } : {}),
    voice: interview.voice,
    ...(interview.interviewerVoice !== undefined ? { interviewerVoice: interview.interviewerVoice } : {}),
    unfinished: interview.unfinished,
    models: {
      ...protocol.models,
      interview: isPlainRecord(interview.model)
        ? { ...interview.model, effort }
        : interview.model,
    },
    conversationReasoning: effort,
    ...(interview.stimulus !== undefined && interview.stimulus !== null ? { stimulus: interview.stimulus } : {}),
  };
}

export function extractAnalysisProtocol(protocol: ReadableProtocol): AnalysisProtocolSlice {
  return {
    reading: {
      focus: protocol.reading.focus,
      codebook: protocol.reading.codebook.map(cloneCode),
      language: protocol.reading.language,
    },
    models: {
      reading: { ...protocol.models.reading, effort: protocol.models.reading.effort ?? ANALYSIS_EFFORT },
      crossCase: { ...protocol.models.crossCase, effort: protocol.models.crossCase.effort ?? ANALYSIS_EFFORT },
      explore: { ...protocol.models.explore, effort: protocol.models.explore.effort ?? ANALYSIS_EFFORT },
    },
  };
}

export function applyAnalysisProtocol(protocol: Protocol, analysis: AnalysisProtocolSlice): Protocol {
  const withAnalysisEffort = (choice: unknown): ModelChoice => {
    if (!isPlainRecord(choice)) return undefined as unknown as ModelChoice;
    return {
      ...(choice as unknown as ModelChoice),
      effort: typeof choice.effort === 'string' ? (choice.effort as ReasoningEffort) : ANALYSIS_EFFORT,
    };
  };
  return {
    ...protocol,
    reading: analysis.reading,
    models: {
      interview: { ...protocol.models.interview },
      reading: isPlainRecord(analysis.models) ? withAnalysisEffort(analysis.models.reading) : (undefined as unknown as ModelChoice),
      crossCase: isPlainRecord(analysis.models) ? withAnalysisEffort(analysis.models.crossCase) : (undefined as unknown as ModelChoice),
      explore: isPlainRecord(analysis.models) ? withAnalysisEffort(analysis.models.explore) : (undefined as unknown as ModelChoice),
    },
  };
}

function normalizeStudyFraming(framing: unknown): unknown {
  if (!isPlainRecord(framing)) return null;
  if (
    typeof framing.name !== 'string'
    || typeof framing.researchQuestion !== 'string'
    || typeof framing.description !== 'string'
    || !Array.isArray(framing.topicAreas)
    || !framing.topicAreas.every((entry) => typeof entry === 'string')
  ) {
    return null;
  }
  if (framing.ground !== undefined && !isGround(framing.ground)) return null;
  if (framing.parentStudyId !== undefined && typeof framing.parentStudyId !== 'string') return null;
  return {
    name: framing.name,
    ...(isGround(framing.ground) ? { ground: framing.ground } : {}),
    researchQuestion: framing.researchQuestion,
    description: framing.description,
    topicAreas: framing.topicAreas,
    ...(framing.parentStudyId !== undefined ? { parentStudyId: framing.parentStudyId } : {}),
  };
}

function projectLocalizedForComparison(words: unknown, languages: readonly string[]): Record<string, unknown> | null {
  if (!isPlainRecord(words)) return null;
  const projected: Record<string, unknown> = {};
  for (const lang of languages) {
    if (words[lang] !== undefined) projected[lang] = words[lang];
  }
  return projected;
}

function normalizeStimulusForComparison(raw: unknown): unknown {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainRecord(raw) || typeof raw.title !== 'string' || typeof raw.task !== 'string' || !isPlainRecord(raw.source)) {
    return Symbol('invalid');
  }
  if (raw.source.kind === 'url') {
    if (typeof raw.source.url !== 'string') return Symbol('invalid');
    if (raw.source.observeInteractions !== undefined && raw.source.observeInteractions !== false) {
      return Symbol('invalid');
    }
    return {
      title: raw.title,
      task: raw.task,
      source: { kind: 'url', url: raw.source.url.trim() },
    };
  }
  if (raw.source.kind === 'html') {
    if (typeof raw.source.stimulusId !== 'string' || typeof raw.source.sha256 !== 'string') return Symbol('invalid');
    if (raw.source.observeInteractions !== undefined && typeof raw.source.observeInteractions !== 'boolean') {
      return Symbol('invalid');
    }
    return {
      title: raw.title,
      task: raw.task,
      source: {
        kind: 'html',
        stimulusId: raw.source.stimulusId,
        sha256: raw.source.sha256,
        ...(raw.source.observeInteractions === true ? { observeInteractions: true } : {}),
      },
    };
  }
  return Symbol('invalid');
}

function normalizeInterviewProtocol(slice: unknown): unknown {
  if (!isPlainRecord(slice)) return null;
  if (
    !Array.isArray(slice.languages)
    || slice.languages.length === 0
    || !slice.languages.every((entry): entry is string => typeof entry === 'string')
    || !Array.isArray(slice.guide)
    || !Array.isArray(slice.instructions)
    || !isPlainRecord(slice.consent)
    || !Array.isArray(slice.consent.blocks)
    || !isPlainRecord(slice.model)
    || typeof slice.model.provider !== 'string'
    || typeof slice.model.model !== 'string'
    || (slice.model.effort !== undefined && typeof slice.model.effort !== 'string')
    || typeof slice.voice !== 'string'
    || typeof slice.unfinished !== 'string'
    || (slice.conversationReasoning !== undefined && typeof slice.conversationReasoning !== 'string')
    || (slice.model.effort === undefined && typeof slice.conversationReasoning !== 'string')
  ) {
    return null;
  }
  if (slice.researcherContact !== undefined && typeof slice.researcherContact !== 'string') return null;
  if (
    slice.interviewerVoice !== undefined
    && slice.interviewerVoice !== 'off'
    && slice.interviewerVoice !== 'provider'
    && slice.interviewerVoice !== 'device'
  ) {
    return null;
  }

  const label = projectLocalizedForComparison(slice.consent.label, slice.languages);
  const acceptLabel = projectLocalizedForComparison(slice.consent.acceptLabel, slice.languages);
  const thankYou = projectLocalizedForComparison(slice.thankYou, slice.languages);
  if (!label || !acceptLabel || !thankYou) return null;

  const blocks: Array<{ text: Record<string, unknown> }> = [];
  for (const block of slice.consent.blocks) {
    if (!isPlainRecord(block)) return null;
    const text = projectLocalizedForComparison(block.text, slice.languages);
    if (!text) return null;
    blocks.push({ text });
  }

  const stimulus = normalizeStimulusForComparison(slice.stimulus);
  if (typeof stimulus === 'symbol') return null;

  const contact =
    typeof slice.researcherContact === 'string' && slice.researcherContact.trim() !== ''
      ? slice.researcherContact
      : undefined;
  const interviewerVoice =
    slice.interviewerVoice === 'provider' || slice.interviewerVoice === 'device'
      ? slice.interviewerVoice
      : undefined;

  const interviewEffort =
    typeof slice.model.effort === 'string'
      ? slice.model.effort
      : (slice.conversationReasoning as string);

  return {
    guide: slice.guide,
    ...(stimulus !== undefined ? { stimulus } : {}),
    instructions: slice.instructions,
    languages: slice.languages,
    consent: { label, blocks, acceptLabel },
    thankYou,
    ...(contact !== undefined ? { researcherContact: contact } : {}),
    voice: slice.voice,
    ...(interviewerVoice !== undefined ? { interviewerVoice } : {}),
    unfinished: slice.unfinished,
    model: { provider: slice.model.provider, model: slice.model.model, effort: interviewEffort },
    conversationReasoning: interviewEffort,
  };
}

function normalizeAnalysisProtocol(slice: unknown): unknown {
  if (!isPlainRecord(slice) || !isPlainRecord(slice.reading) || !isPlainRecord(slice.models)) return null;
  if (
    typeof slice.reading.focus !== 'string'
    || typeof slice.reading.language !== 'string'
    || !Array.isArray(slice.reading.codebook)
  ) {
    return null;
  }
  const codebook: Array<Record<string, unknown>> = [];
  for (const entry of slice.reading.codebook) {
    if (
      !isPlainRecord(entry)
      || typeof entry.id !== 'string'
      || typeof entry.label !== 'string'
      || typeof entry.addedBy !== 'string'
      || (entry.definition !== undefined && typeof entry.definition !== 'string')
    ) {
      return null;
    }
    codebook.push({
      id: entry.id,
      label: entry.label,
      ...(entry.definition !== undefined ? { definition: entry.definition } : {}),
      addedBy: entry.addedBy,
    });
  }
  const modelKeys = ['reading', 'crossCase', 'explore'] as const;
  const models: Record<string, { provider: string; model: string; effort: string }> = {};
  for (const key of modelKeys) {
    const choice = slice.models[key];
    if (
      !isPlainRecord(choice)
      || typeof choice.provider !== 'string'
      || typeof choice.model !== 'string'
      || (choice.effort !== undefined && typeof choice.effort !== 'string')
    ) {
      return null;
    }
    models[key] = {
      provider: choice.provider,
      model: choice.model,
      effort: choice.effort ?? ANALYSIS_EFFORT,
    };
  }
  return {
    reading: {
      focus: slice.reading.focus,
      language: slice.reading.language,
      codebook,
    },
    models,
  };
}

export function canonicalStudyFramingJson(framing: StudyFraming): string | null {
  const normalized = normalizeStudyFraming(framing);
  return normalized === null ? null : JSON.stringify(canonicalValue(normalized));
}

export function canonicalInterviewProtocolJson(interview: InterviewProtocolSlice): string | null {
  const normalized = normalizeInterviewProtocol(interview);
  return normalized === null ? null : JSON.stringify(canonicalValue(normalized));
}

export function canonicalAnalysisProtocolJson(analysis: AnalysisProtocolSlice): string | null {
  const normalized = normalizeAnalysisProtocol(analysis);
  return normalized === null ? null : JSON.stringify(canonicalValue(normalized));
}

/**
 * Pre-V9 canonical JSON for an interview slice carrying legacy `'low' | 'medium'`
 * reasoning (omitting `model.effort`), or `null` when the slice carries non-legacy V9 efforts.
 */
export function legacyCanonicalInterviewProtocolJson(interview: InterviewProtocolSlice): string | null {
  const normalized = normalizeInterviewProtocol(interview) as (Record<string, unknown> & {
    model: { provider: string; model: string; effort: string };
    conversationReasoning: string;
  }) | null;
  if (normalized === null) return null;
  if (normalized.conversationReasoning !== 'low' && normalized.conversationReasoning !== 'medium') {
    return null;
  }
  return JSON.stringify(
    canonicalValue({
      ...normalized,
      model: { provider: normalized.model.provider, model: normalized.model.model },
    }),
  );
}

/**
 * Pre-V9 canonical JSON for an analysis slice carrying legacy `'medium'` efforts
 * across all analysis jobs (omitting `models.*.effort`), or `null` when any job differs from `'medium'`.
 */
export function legacyCanonicalAnalysisProtocolJson(analysis: AnalysisProtocolSlice): string | null {
  const normalized = normalizeAnalysisProtocol(analysis) as (Record<string, unknown> & {
    models: Record<'reading' | 'crossCase' | 'explore', { provider: string; model: string; effort: string }>;
  }) | null;
  if (normalized === null) return null;
  const jobs = ['reading', 'crossCase', 'explore'] as const;
  if (jobs.some((job) => normalized.models[job].effort !== ANALYSIS_EFFORT)) {
    return null;
  }
  return JSON.stringify(
    canonicalValue({
      ...normalized,
      models: Object.fromEntries(
        jobs.map((job) => [
          job,
          { provider: normalized.models[job].provider, model: normalized.models[job].model },
        ]),
      ),
    }),
  );
}

export function sameStudyFraming(a: StudyFraming, b: StudyFraming): boolean {
  const left = canonicalStudyFramingJson(a);
  const right = canonicalStudyFramingJson(b);
  return left !== null && left === right;
}

export function sameInterviewProtocol(a: InterviewProtocolSlice, b: InterviewProtocolSlice): boolean {
  const left = canonicalInterviewProtocolJson(a);
  const right = canonicalInterviewProtocolJson(b);
  return left !== null && left === right;
}

export function sameAnalysisProtocol(a: AnalysisProtocolSlice, b: AnalysisProtocolSlice): boolean {
  const left = canonicalAnalysisProtocolJson(a);
  const right = canonicalAnalysisProtocolJson(b);
  return left !== null && left === right;
}

/**
 * Whether two protocols render identical participant consent pages across all
 * offered languages (including study heading, language order, blocks, and button).
 */
export function sameRenderedConsentPages(a: ReadableProtocol, b: ReadableProtocol): boolean {
  if (a.languages.length !== b.languages.length) return false;
  for (let i = 0; i < a.languages.length; i += 1) {
    if (a.languages[i] !== b.languages[i]) return false;
  }
  const pagesA = a.languages.map((lang) => renderConsentPage(a as Protocol, lang));
  const pagesB = b.languages.map((lang) => renderConsentPage(b as Protocol, lang));
  return JSON.stringify(canonicalValue(pagesA)) === JSON.stringify(canonicalValue(pagesB));
}

const STARTING_EN_WELCOME_PREFIX =
  'Thank you for participating in this research study. Your responses will be used to answer the following research question:\n\n';

/**
 * Whether a study has live AI interviewing configured or used, as opposed to
 * documenting a human-interview guide and/or analysis protocol for imported
 * transcripts only.
 */
export function isLiveInterviewConfigured(protocol: ReadableProtocol, hasLinksOrConducted = false): boolean {
  if (hasLinksOrConducted) return true;
  if (protocol.languages.length > 1 || protocol.languages[0] !== 'en') return true;
  if (protocol.voice !== 'off') return true;
  if (protocol.interviewerVoice !== undefined && protocol.interviewerVoice !== 'off') return true;
  if (protocol.unfinished !== 'discard') return true;
  if (protocol.researcherContact !== undefined && protocol.researcherContact.trim() !== '') return true;
  if (protocol.models.interview.model !== DEFAULT_MODEL_BY_PROVIDER[protocol.models.interview.provider]) {
    return true;
  }

  const defaults = startingProtocol({
    name: protocol.name,
    researchQuestion: protocol.researchQuestion,
    languages: ['en'],
    model: protocol.models.interview,
    readingLanguage: protocol.reading.language,
  });
  const emptyQuestionDefaults = startingProtocol({
    name: protocol.name,
    researchQuestion: '',
    languages: ['en'],
    model: protocol.models.interview,
    readingLanguage: protocol.reading.language,
  });

  if (
    protocol.conversationReasoning !== INTERVIEW_DEFAULT_EFFORT
    || (protocol.models.interview.effort ?? INTERVIEW_DEFAULT_EFFORT) !== INTERVIEW_DEFAULT_EFFORT
  ) {
    return true;
  }
  if (JSON.stringify(canonicalValue(protocol.instructions)) !== JSON.stringify(canonicalValue(defaults.instructions))) {
    return true;
  }
  if ((protocol.thankYou.en ?? '') !== (defaults.thankYou.en ?? '')) return true;
  if ((protocol.consent.label.en ?? '') !== (defaults.consent.label.en ?? '')) return true;
  if ((protocol.consent.acceptLabel.en ?? '') !== (defaults.consent.acceptLabel.en ?? '')) return true;
  if (protocol.consent.blocks.length !== defaults.consent.blocks.length) return true;

  for (let index = 0; index < defaults.consent.blocks.length; index += 1) {
    const actual = protocol.consent.blocks[index]?.text.en ?? '';
    const expected = defaults.consent.blocks[index]?.text.en ?? '';
    if (actual === expected) continue;
    if (index === 0) {
      const emptyExpected = emptyQuestionDefaults.consent.blocks[0]?.text.en ?? '';
      if (actual === emptyExpected) continue;
      if (
        actual.startsWith(STARTING_EN_WELCOME_PREFIX)
        && actual.slice(STARTING_EN_WELCOME_PREFIX.length).trim().length > 0
      ) {
        continue;
      }
    }
    return true;
  }

  return false;
}
