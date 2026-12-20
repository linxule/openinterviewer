// The protocol fields this version knows. Reading a stored revision keeps only
// these (projectRevision), and a save builds its protocol from them
// (validateProtocol), so a field a later release adds or removes never makes a
// stored revision unreadable. The compiler ties each list to its type.
import type { ProfileField } from '@/types';
import { ANALYSIS_EFFORT, INTERVIEW_DEFAULT_EFFORT, isReasoningEffort } from '@/lib/providers/effort';
import { isGround } from './ground';
import {
  JOBS,
  type Code,
  type GuideItem,
  type ModelChoice,
  type Protocol,
  type ProtocolStimulus,
  type ProtocolStimulusSource,
  type StudyRevision,
} from './types';

const REVISION_KEYS = { studyId: true, revision: true, createdAt: true, createdBy: true, protocol: true } as const satisfies Record<keyof StudyRevision, true>;
const PROTOCOL_KEYS = {
  name: true,
  ground: true,
  description: true,
  researchQuestion: true,
  topicAreas: true,
  languages: true,
  consent: true,
  guide: true,
  instructions: true,
  thankYou: true,
  researcherContact: true,
  voice: true,
  interviewerVoice: true,
  unfinished: true,
  models: true,
  conversationReasoning: true,
  reading: true,
  stimulus: true,
  parentStudyId: true,
} as const satisfies Record<keyof Protocol, true>;
const CONSENT_KEYS = { label: true, blocks: true, acceptLabel: true } as const satisfies Record<keyof Protocol['consent'], true>;
const CONSENT_BLOCK_KEYS = { text: true } as const satisfies Record<keyof Protocol['consent']['blocks'][number], true>;
const PROMPT_ITEM_KEYS = { id: true, kind: true, text: true, probes: true } as const satisfies Record<keyof Exclude<GuideItem, { kind: 'profile' }>, true>;
const PROFILE_ITEM_KEYS = { id: true, kind: true, field: true } as const satisfies Record<keyof Extract<GuideItem, { kind: 'profile' }>, true>;
const PROFILE_FIELD_KEYS = { label: true, extractionHint: true, required: true, options: true } as const satisfies Record<keyof Omit<ProfileField, 'id'>, true>;
const INSTRUCTION_KEYS = { title: true, text: true } as const satisfies Record<keyof Protocol['instructions'][number], true>;
const MODEL_KEYS = { provider: true, model: true, effort: true } as const satisfies Record<keyof ModelChoice, true>;
const READING_KEYS = { focus: true, codebook: true, language: true } as const satisfies Record<keyof Protocol['reading'], true>;
const CODE_KEYS = { id: true, label: true, definition: true, addedBy: true } as const satisfies Record<keyof Code, true>;
const STIMULUS_KEYS = { title: true, task: true, source: true } as const satisfies Record<keyof ProtocolStimulus, true>;
const STIMULUS_URL_KEYS = { kind: true, url: true } as const satisfies Record<keyof Extract<ProtocolStimulusSource, { kind: 'url' }>, true>;
const STIMULUS_HTML_KEYS = { kind: true, stimulusId: true, sha256: true, observeInteractions: true } as const satisfies Record<keyof Extract<ProtocolStimulusSource, { kind: 'html' }>, true>;

type Stored = Record<string, unknown>;

function pick(value: unknown, keys: object): Stored {
  return Object.fromEntries(Object.entries(value as Stored).filter(([key]) => Object.hasOwn(keys, key)));
}

function projectGuideItem(item: unknown): Stored {
  const picked = pick(item, (item as Stored).kind === 'profile' ? PROFILE_ITEM_KEYS : PROMPT_ITEM_KEYS);
  if (picked.kind === 'profile') picked.field = pick(picked.field, PROFILE_FIELD_KEYS);
  return picked;
}

function projectStimulus(raw: unknown): Stored | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stim = pick(raw, STIMULUS_KEYS);
  const src = stim.source;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const kind = (src as Stored).kind;
  if (kind === 'url') {
    stim.source = pick(src, STIMULUS_URL_KEYS);
    return stim;
  }
  if (kind === 'html') {
    const htmlSource = pick(src, STIMULUS_HTML_KEYS);
    if (htmlSource.observeInteractions !== true) delete htmlSource.observeInteractions;
    stim.source = htmlSource;
    return stim;
  }
  return null;
}

/** Called only on a value with the protocol's shape: a stored revision's, or one validateProtocol has checked. */
export function projectProtocol(stored: object): Protocol {
  const protocol = pick(stored, PROTOCOL_KEYS);
  // A colour this release does not offer is read as none: the study takes the one its id gives it.
  if (!isGround(protocol.ground)) delete protocol.ground;
  // Absent or 'off' means silent text only; unknown values from another release are dropped.
  if (protocol.interviewerVoice !== 'provider' && protocol.interviewerVoice !== 'device') {
    delete protocol.interviewerVoice;
  }
  const consent = pick(protocol.consent, CONSENT_KEYS);
  consent.blocks = (consent.blocks as unknown[]).map((block) => pick(block, CONSENT_BLOCK_KEYS));
  protocol.consent = consent;
  protocol.guide = (protocol.guide as unknown[]).map(projectGuideItem);
  protocol.instructions = (protocol.instructions as unknown[]).map((block) => pick(block, INSTRUCTION_KEYS));
  const rawModels = (protocol.models ?? {}) as Stored;
  const rawInterview = pick(rawModels.interview ?? {}, MODEL_KEYS);
  const interviewEffort = isReasoningEffort(rawInterview.effort)
    ? rawInterview.effort
    : isReasoningEffort(protocol.conversationReasoning)
      ? protocol.conversationReasoning
      : INTERVIEW_DEFAULT_EFFORT;
  protocol.conversationReasoning = interviewEffort;
  protocol.models = Object.fromEntries(
    JOBS.map((job) => {
      const choice = pick(rawModels[job] ?? {}, MODEL_KEYS);
      choice.effort = job === 'interview'
        ? interviewEffort
        : isReasoningEffort(choice.effort)
          ? choice.effort
          : ANALYSIS_EFFORT;
      return [job, choice];
    }),
  );
  const reading = pick(protocol.reading, READING_KEYS);
  reading.codebook = (reading.codebook as unknown[]).map((code) => pick(code, CODE_KEYS));
  protocol.reading = reading;
  const projectedStimulus = projectStimulus(protocol.stimulus);
  if (projectedStimulus) protocol.stimulus = projectedStimulus;
  else delete protocol.stimulus;
  return protocol as unknown as Protocol;
}

/** A stored revision on the current shape. Stored revisions were validated when saved, so nothing is re-checked. */
export function projectRevision(stored: object): StudyRevision {
  const revision = pick(stored, REVISION_KEYS);
  if (revision.createdBy !== 'upgrade') revision.createdBy = { by: (revision.createdBy as Stored).by };
  revision.protocol = projectProtocol(revision.protocol as object);
  return revision as unknown as StudyRevision;
}
