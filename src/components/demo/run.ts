import {
  readingMetaFromModel,
  type DemoContrastingReading,
  type DemoEnding,
  type DemoInterview,
  type DemoTurn,
  type GuideSource,
} from './records';
import { QUESTION_COUNT, type DemoChoice, type DemoScript } from './script';
import type { DemoLanguage, DemoModelSetting, DemoProtocol } from './study';

/** A question as the interviewer asked it, with the guide question it came from (none for the closing message). */
interface Asked {
  text: string;
  guide?: GuideSource;
}

/** The visitor's interview while it is open: the answers so far and the question waiting for one. */
export interface DemoRun {
  path: string | null;
  language: DemoLanguage;
  exchanges: readonly { question: Asked; answer: string }[];
  next: Asked;
}

type Guide = DemoProtocol['topicGuide'];

/**
 * Question `index` (0-based) of the script's three: the researcher's edit of
 * that guide question when there is one, otherwise the script's own wording,
 * which adapts to the path. Questions past the third are never asked: the
 * closing message ends the interview whatever the guide's length.
 */
function ask(script: DemoScript, guide: Guide, index: number, scripted: string): Asked {
  if (index >= QUESTION_COUNT) return { text: script.closingMessage };
  const current = guide[index]?.trim() ? guide[index] : script.protocol.topicGuide[index];
  const edited = current !== script.protocol.topicGuide[index];
  return { text: edited ? current : scripted, guide: { number: index + 1, text: current } };
}

export function startRun(script: DemoScript, language: DemoLanguage, guide: Guide): DemoRun {
  return { path: null, language, exchanges: [], next: ask(script, guide, 0, script.protocol.topicGuide[0]) };
}

export function runChoices(script: DemoScript, run: DemoRun): readonly DemoChoice[] {
  if (!run.path) return script.firstChoices;
  const branch = script.branches[run.path];
  return run.exchanges.length === 1 ? branch.secondChoices : branch.thirdChoices;
}

export function answerRun(script: DemoScript, run: DemoRun, choice: DemoChoice, guide: Guide): DemoRun {
  const path = run.path ?? choice.path;
  if (!path) return run;

  const branch = script.branches[path];
  const exchanges = [...run.exchanges, { question: run.next, answer: choice.text }];
  const index = exchanges.length;
  const next = ask(script, guide, index, [branch.followUp, branch.deepProbe][index - 1]);
  return { ...run, path, exchanges, next };
}

export function runTurns(run: DemoRun): DemoTurn[] {
  return [
    ...run.exchanges.flatMap(({ question, answer }): DemoTurn[] => [
      { speaker: 'interviewer', ...question },
      { speaker: 'participant', text: answer },
    ]),
    { speaker: 'interviewer', ...run.next },
  ];
}

/** The answer the visitor wrote themselves for the last question, kept as they wrote it. */
export function ownAnswer(text: string): DemoChoice {
  return { id: 'own-words', text };
}

/** Whether the visitor's last answer is their own words rather than one of the script's lines: then nothing pre-written may claim to have read it. */
export function inOwnWords(script: DemoScript, { path, turns }: DemoInterview): boolean {
  const last = turns[5];
  if (!path || last?.speaker !== 'participant') return false;
  return !script.branches[path].thirdChoices.some((choice) => choice.text === last.text);
}

/**
 * The interview the study keeps from the visitor's run, with the researcher's
 * marks and the reading the script holds for its path. The script's reading
 * covers only answers the script wrote: when the interview ends early it says
 * so, and when the last answer is the visitor's own it rests on the first two.
 * The reading is recorded under `readingModel`, the saved version's reading model.
 */
export function keepRun(script: DemoScript, run: DemoRun, ending: DemoEnding, readingModel: DemoModelSetting): DemoInterview {
  const { name, number, reference } = script.participant;
  const interview: DemoInterview = {
    number,
    participant: name,
    reference,
    source: 'live',
    language: run.language,
    ending,
    path: run.path ?? undefined,
    turns: runTurns(run),
    passages: [],
    memos: [],
  };
  if (!run.path || run.exchanges.length < 2) return interview;

  const branch = script.branches[run.path];
  const own = inOwnWords(script, interview);
  const complete = ending === 'concluded' && !own;
  const summary = complete ? branch.summary
    : own ? branch.firstAnswersSummary
      : `The interview ended before ${name} answered the last question.`;
  return {
    ...interview,
    passages: [
      { source: 'person', turn: 4, code: branch.humanCode, memo: branch.memo },
      ...(complete ? [{
        source: 'model' as const, turn: 6, code: branch.proposedCode, reason: branch.modelReason, kept: false,
      }] : []),
    ],
    reading: {
      evidenceTurn: 4,
      theme: branch.theme,
      summary,
      interpretation: branch.interpretation,
      hypothesis: complete ? branch.hypothesis : undefined,
      nuance: complete ? branch.nuance : undefined,
    },
    readingMeta: readingMetaFromModel(readingModel),
  };
}

/**
 * The scripted contrasting reading available for an interview, or undefined when none applies
 * (for example before a primary reading exists, or on a visitor interview that ended early or used own words).
 */
export function contrastingReadingFor(
  script: DemoScript,
  interview: DemoInterview,
): DemoContrastingReading | undefined {
  if (!interview.reading) return undefined;
  if (interview.number === script.participant.number) {
    if (interview.ending !== 'concluded' || !interview.path || inOwnWords(script, interview)) {
      return undefined;
    }
    return script.branches[interview.path]?.contrastingReading;
  }
  if (interview.source === 'imported' && interview.number === script.sampleImport.number) {
    return script.sampleImport.contrastingReading;
  }
  return script.seededContrastingReadings[interview.number];
}

/** The visitor's interview completed with the script's sample answers, for a researcher who skips the participant side. */
export function sampleRun(script: DemoScript, language: DemoLanguage, guide: Guide, readingModel: DemoModelSetting): DemoInterview {
  const run = script.sample.reduce((current, id) => {
    const choice = runChoices(script, current).find((option) => option.id === id)!;
    return answerRun(script, current, choice, guide);
  }, startRun(script, language, guide));
  return keepRun(script, run, 'concluded', readingModel);
}

