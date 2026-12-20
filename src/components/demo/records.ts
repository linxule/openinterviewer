import type { AIProviderType } from '@/types';
import type { ReasoningEffort } from '@/lib/providers/effort';
import { DEMO_MODELS, type DemoLanguage, type DemoModelSetting, type DemoProtocol } from './study';

export type DemoEnding = 'concluded' | 'finished';
export type DemoInterviewSource = 'live' | 'imported';

/** The guide question an interviewer turn came from, as the guide read when the question was asked. */
export interface GuideSource {
  number: number;
  text: string;
}

export type DemoTurn =
  | { speaker: 'interviewer'; text: string; guide?: GuideSource }
  | { speaker: 'participant'; text: string };

export type DemoPassage = { turn: number; code: string } & (
  | { source: 'person'; memo: string }
  | { source: 'model'; reason: string; kept: boolean }
);

export interface DemoReading {
  evidenceTurn: number;
  theme: string;
  summary: string;
  interpretation: string;
  hypothesis?: string;
  nuance?: string;
}

export interface DemoReadingMeta {
  provider: AIProviderType;
  model: string;
  effort: ReasoningEffort;
}

export function readingMetaFromModel({ provider, name, reasoning }: DemoModelSetting): DemoReadingMeta {
  return { provider, model: name, effort: reasoning };
}

export const DEFAULT_READING_META: DemoReadingMeta = readingMetaFromModel(DEMO_MODELS.reading);

export interface DemoContrastingReading {
  provider: AIProviderType;
  model: string;
  effort: ReasoningEffort;
  evidenceTurn: number;
  theme: string;
  summary: string;
  interpretation: string;
  markedTurn: number;
  markedCode: string;
  markedReason: string;
}

export interface DemoInterview {
  number: number;
  participant: string;
  reference: string;
  source?: DemoInterviewSource;
  sourceFile?: string;
  language: DemoLanguage;
  ending: DemoEnding;
  /** The branch the first answer opened, by its id in the study's script. */
  path?: string;
  turns: readonly DemoTurn[];
  passages: readonly DemoPassage[];
  reading?: DemoReading;
  readingMeta?: DemoReadingMeta;
  contrastingReading?: DemoContrastingReading;
  memos: readonly { text: string; at: number }[];
}

export interface DemoStudy {
  protocol: DemoProtocol;
  savedProtocol: DemoProtocol;
  version: { number: number; at: number };
  collecting: boolean;
  links: { added: number; showingLatest: boolean };
  interviews: readonly DemoInterview[];
}

/** An imported transcript waiting for its reading: the one kind of interview the demo can still read. */
export function awaitsReading(interview: DemoInterview): boolean {
  return interview.source === 'imported' && !interview.reading;
}

export function keptPassages(interview: DemoInterview) {
  return interview.passages.filter((passage) => passage.source === 'person' || passage.kept);
}

type Exchanges = readonly [question: string, answer: string][];

function turnsFromExchanges(exchanges: Exchanges): DemoTurn[] {
  return exchanges.flatMap(([question, answer]): DemoTurn[] => [
    { speaker: 'interviewer', text: question },
    { speaker: 'participant', text: answer },
  ]);
}

type InterviewSeed = Omit<
  DemoInterview,
  'source' | 'sourceFile' | 'language' | 'ending' | 'turns' | 'reading' | 'readingMeta' | 'contrastingReading' | 'memos'
> & {
  exchanges: Exchanges;
  reading: DemoReading;
};

/** A completed English interview the study already holds when the demo opens. */
export function seededInterview({ exchanges, ...interview }: InterviewSeed): DemoInterview {
  return {
    ...interview,
    source: 'live',
    language: 'en',
    ending: 'concluded',
    turns: turnsFromExchanges(exchanges),
    readingMeta: DEFAULT_READING_META,
    memos: [],
  };
}

interface ImportedInterviewInput {
  number: number;
  participant: string;
  sourceFile: string;
  reference: string;
  exchanges: Exchanges;
}

/** An imported transcript held in memory without a reading until the researcher asks for one. */
export function importedInterview({
  number,
  participant,
  sourceFile,
  reference,
  exchanges,
}: ImportedInterviewInput): DemoInterview {
  return {
    number,
    participant,
    sourceFile,
    reference,
    source: 'imported',
    language: 'en',
    ending: 'concluded',
    turns: turnsFromExchanges(exchanges),
    passages: [],
    memos: [],
  };
}
