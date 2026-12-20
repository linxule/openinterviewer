import type { DemoLanguage, DemoProtocol } from './study';

export type DemoEnding = 'concluded' | 'finished';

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

export interface DemoInterview {
  number: number;
  participant: string;
  reference: string;
  language: DemoLanguage;
  ending: DemoEnding;
  /** The branch the first answer opened, by its id in the study's script. */
  path?: string;
  turns: readonly DemoTurn[];
  passages: readonly DemoPassage[];
  reading?: DemoReading;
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

export function keptPassages(interview: DemoInterview) {
  return interview.passages.filter((passage) => passage.source === 'person' || passage.kept);
}

type InterviewSeed = Omit<DemoInterview, 'language' | 'ending' | 'turns' | 'memos'> & {
  exchanges: readonly [question: string, answer: string][];
};

/** A completed English interview the study already holds when the demo opens. */
export function seededInterview({ exchanges, ...interview }: InterviewSeed): DemoInterview {
  return {
    ...interview,
    language: 'en',
    ending: 'concluded',
    turns: exchanges.flatMap(([question, answer]): DemoTurn[] => [
      { speaker: 'interviewer', text: question },
      { speaker: 'participant', text: answer },
    ]),
    memos: [],
  };
}
