import type { AIProviderType, InterviewerVoiceMode, ProfileField, VoiceInputMode } from '@/types';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { ReasoningEffort } from '@/lib/providers/effort';
import type { Ground } from './ground';

/** Words for each study language. Keys are exactly the revision's `languages`, each non-empty. */
export type LocalizedText = Partial<Record<InterviewLanguage, string>>;

/** The model calls a study makes; each takes its model from `Protocol.models`. */
export const JOBS = ['interview', 'reading', 'crossCase', 'explore'] as const;
export type Job = (typeof JOBS)[number];

export interface ModelChoice {
  provider: AIProviderType;
  /** A concrete model id, sent as is. */
  model: string;
  /** Thinking effort for this job; defaults to 'low' for interview and 'medium' for analysis jobs. */
  effort?: ReasoningEffort;
}

/** One immutable version of a study. Every turn, the consent page, readings and the export read the revision a session ran under. */
export interface StudyRevision {
  studyId: string;
  revision: number;
  createdAt: number;
  /**
   * The person who saved it (a person id), or the conversion of a study saved
   * before revisions existed. The versions list shows "saved by" with the
   * person's current name.
   */
  createdBy: { by: string } | 'upgrade';
  protocol: Protocol;
}

export const UNFINISHED_RETENTION = ['discard', 'keep'] as const;

/** Largest HTML prototype document a study can attach (1 MiB UTF-8). */
export const MAX_STIMULUS_HTML_BYTES = 1_048_576;

export type ProtocolStimulusSource =
  | { kind: 'url'; url: string }
  | { kind: 'html'; stimulusId: string; sha256: string; observeInteractions?: boolean };

export interface ProtocolStimulus {
  title: string;
  task: string;
  source: ProtocolStimulusSource;
}

export interface Protocol {
  /** The consent page heading and the researcher's study list. */
  name: string;
  /**
   * The study's colour, chosen or handed out when the study was made; changing
   * it is a new version, like a new name. Absent on a study from 5.x: read it
   * through `studyGround` (`./ground`), never on its own.
   */
  ground?: Ground;
  /** Given to the interviewer. */
  description: string;
  /** Given to the interviewer and to readings. */
  researchQuestion: string;
  /** Given to the interviewer. */
  topicAreas: string[];
  /** The languages a participant may choose; the first is the default. */
  languages: [InterviewLanguage, ...InterviewLanguage[]];
  /** The page a participant reads and accepts before the first turn. */
  consent: {
    /** The page's label, e.g. "Research consent". */
    label: LocalizedText;
    /** In display order; the researcher's own text is one of them. */
    blocks: { text: LocalizedText }[];
    /** The accept button. */
    acceptLabel: LocalizedText;
  };
  /** What to ask, in the researcher's order. Given to the interviewer with each item's id and status. */
  guide: GuideItem[];
  /** How to ask, in the researcher's words and order. The stable prefix of the interviewer's prompt. */
  instructions: { title: string; text: string }[];
  /** The ending screen. */
  thankYou: LocalizedText;
  /** Shown on the ending screen when set. */
  researcherContact?: string;
  /** The participant's microphone; the consent page names its processor. */
  voice: VoiceInputMode;
  /** Spoken interviewer questions; absent or 'off' means silent text only. */
  interviewerVoice?: InterviewerVoiceMode;
  /** Whether an interview that ends incomplete is kept. Sessions follow their own revision's setting. */
  unfinished: (typeof UNFINISHED_RETENTION)[number];
  models: Record<Job, ModelChoice>;
  /** Reasoning effort of interviewer turns. */
  conversationReasoning: ReasoningEffort;
  /** What a reading of one interview is asked to do. Read by reading and cross-case runs. */
  reading: {
    /** The instruction for a reading. */
    focus: string;
    /** The codes a reading may assign; may be empty. */
    codebook: Code[];
    /** The language readings are written in; quotations stay in the participant's language. */
    language: InterviewLanguage;
  };
  /** Optional interactive prototype or artifact shown alongside the conversation. */
  stimulus?: ProtocolStimulus | null;
  /** The study this one follows up. */
  parentStudyId?: string;
}

export const GUIDE_PROMPT_KINDS = ['opening', 'question', 'aspect', 'closing'] as const;

/**
 * One item of the guide. `id` is unique within the guide: the interviewer
 * reports coverage by it, and for a profile item it is the `fieldId` of the
 * interviewer's profile updates.
 */
export type GuideItem =
  | { id: string; kind: (typeof GUIDE_PROMPT_KINDS)[number]; text: string; probes: string[] }
  | { id: string; kind: 'profile'; field: Omit<ProfileField, 'id'> };

export interface Code {
  /** What a passage and a decision name. */
  id: string;
  label: string;
  definition?: string;
  /** The person id of whoever added it; the codes list shows "added by" with their current name. */
  addedBy: string;
}

export type { AnalysisProtocolSlice, InterviewProtocolSlice, StudyFraming } from './slices';
