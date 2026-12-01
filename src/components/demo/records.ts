import type { DemoLanguage, DemoProtocol } from './study';

export type DemoPath = 'project' | 'recommendation' | 'curiosity';
export type DemoEnding = 'concluded' | 'finished';

export interface DemoTurn {
  speaker: 'interviewer' | 'participant';
  text: string;
}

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
  path?: DemoPath;
  turns: readonly DemoTurn[];
  passages: readonly DemoPassage[];
  reading?: DemoReading;
  memos: readonly { text: string; at: number }[];
}

export interface DemoStudy {
  protocol: DemoProtocol;
  version: { number: number; at: number };
  collecting: boolean;
  links: { added: number; showingLatest: boolean };
  interviews: readonly DemoInterview[];
}

export function keptPassages(interview: DemoInterview) {
  return interview.passages.filter((passage) => passage.source === 'person' || passage.kept);
}
