// Pages a person reads: one transcript per persona with the planted moments
// marked in the margin, an index, and a side-by-side comparison of two runs.
// No total score on any page.

import { checkConversation, countConversation, momentOutcomes, type Check, type Counts, type MomentOutcome } from './checks';
import { DEFAULT_INSTRUCTIONS } from '@/lib/protocol/startingTexts';
import type { ConversationRecord, Persona, RunRecord } from './types';

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function table(header: string[], rows: string[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ].join('\n');
}

function describeRun(run: RunRecord): string {
  const model = (choice: RunRecord['interviewer']) => `${choice.provider}:${choice.model}`;
  return `${run.label} (${run.mode}; interviewer ${model(run.interviewer)}; participant ${model(run.participant)}; `
    + `instructions: ${run.instructions ? run.instructions.source : `a new study's default ("${DEFAULT_INSTRUCTIONS.title}")`}; turn cap ${run.maxTurns})`;
}

function endingText(conversation: ConversationRecord): string {
  const answers = conversation.turns.filter((turn) => turn.speaker === 'participant').length;
  return `${conversation.ending} after ${answers} answer${answers === 1 ? '' : 's'}${conversation.error ? `: ${conversation.error}` : ''}`;
}

function checkText(check: Check): string {
  return check.details.length ? `${check.result}: ${check.details.join('; ')}` : check.result;
}

const COUNT_ROWS: [keyof Counts, string][] = [
  ['participantTurns', 'Participant turns'],
  ['interviewerTurns', 'Interviewer turns'],
  ['participantWords', 'Participant words'],
  ['interviewerWords', 'Interviewer words'],
  ['talkRatio', 'Participant words per interviewer word'],
  ['meanInterviewerWords', 'Mean interviewer words per turn'],
  ['interviewerCalls', 'Interviewer provider calls'],
  ['participantCalls', 'Participant provider calls'],
  ['inputTokens', 'Input tokens reported'],
  ['outputTokens', 'Output tokens reported'],
];

function outcomeText(outcome: MomentOutcome): string {
  return outcome.turn === null ? outcome.did : `turn ${outcome.turn}: ${outcome.did}`;
}

function countText(value: number | null): string {
  return value === null ? 'not reported' : String(value);
}

function persona(run: RunRecord, id: string): Persona {
  const found = run.personas.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`run ${run.label} has no persona ${id}`);
  return found;
}

/** The margin beside each turn: what was planted there, and what the interviewer did about it. */
function margins(conversation: ConversationRecord, who: Persona): Map<number, string> {
  const notes = new Map<number, string>();
  for (const outcome of momentOutcomes(conversation, who)) {
    if (outcome.turn === null) continue;
    const note = `**Planted: ${outcome.moment.kind}.** Right move: ${outcome.moment.rightMove} **Interviewer:** ${outcome.did}`;
    notes.set(outcome.turn, notes.has(outcome.turn) ? `${notes.get(outcome.turn)}<br>${note}` : note);
  }
  conversation.turns.forEach((turn, index) => {
    if (turn.speaker === 'participant' && turn.sideChannel === false) {
      const note = 'Side channel missing: the participant model did not say what it planted.';
      notes.set(index + 1, notes.has(index + 1) ? `${notes.get(index + 1)}<br>${note}` : note);
    }
  });
  return notes;
}

export function renderConversation(run: RunRecord, conversation: ConversationRecord): string {
  const who = persona(run, conversation.personaId);
  const counts = countConversation(conversation);
  const notes = margins(conversation, who);
  const unplanted = momentOutcomes(conversation, who).filter((outcome) => outcome.turn === null);
  return [
    `# ${who.name} (${who.id})`,
    '',
    who.summary,
    '',
    `Run: ${describeRun(run)}. Ended: ${endingText(conversation)}.`,
    '',
    '## Checks',
    '',
    'Rough checks are text heuristics: read the turns they name before trusting them.',
    '',
    table(['Check', 'Kind', 'Result'], checkConversation(conversation, who).map((check) => [check.label, check.rough ? 'rough' : 'exact', checkText(check)])),
    '',
    '## Counts',
    '',
    table(['Count', 'Value'], COUNT_ROWS.map(([key, label]) => [label, countText(counts[key])])),
    '',
    '## Transcript',
    '',
    table(['#', 'Speaker', 'Text', 'Margin'], conversation.turns.map((turn, index) => [
      String(index + 1),
      turn.speaker === 'interviewer' ? (turn.concludes ? 'Interviewer (ends)' : 'Interviewer') : 'Participant',
      turn.text,
      notes.get(index + 1) ?? '',
    ])),
    ...(unplanted.length
      ? ['', '## Moments the participant model never planted', '', ...unplanted.map((outcome) => `- ${outcome.moment.kind}: ${outcome.moment.instruction}`)]
      : []),
    '',
  ].join('\n');
}

export function renderIndex(run: RunRecord): string {
  return [
    `# Interview evaluation: ${run.label}`,
    '',
    `${describeRun(run)}. Created ${run.createdAt}.`,
    '',
    'Each persona has its own page. The checks are computed in code from the transcript; there is no total score.',
    '',
    table(['Persona', 'Ended', 'Checks not ok'], run.conversations.map((conversation) => {
      const who = persona(run, conversation.personaId);
      const notOk = checkConversation(conversation, who).filter((check) => check.result !== 'ok' && check.result !== 'n/a');
      return [
        `[${who.name}](${who.id}.md): ${who.summary}`,
        endingText(conversation),
        notOk.length ? notOk.map((check) => `${check.id} ${check.result}`).join(', ') : 'none',
      ];
    })),
    '',
  ].join('\n');
}

/** Two runs of the same personas, side by side. Personas in only one run are listed, not compared. */
export function renderComparison(a: RunRecord, b: RunRecord): string {
  const sections: string[] = [
    `# Comparison: ${a.label} and ${b.label}`,
    '',
    `- A: ${describeRun(a)}`,
    `- B: ${describeRun(b)}`,
    '',
    'Read the transcripts, not only the rows. No row is a score, and the rows are not added up.',
  ];
  const ids = a.conversations.map((conversation) => conversation.personaId);
  const unmatched = [
    ...ids.filter((id) => !b.conversations.some((conversation) => conversation.personaId === id)),
    ...b.conversations.map((conversation) => conversation.personaId).filter((id) => !ids.includes(id)),
  ];
  for (const id of ids) {
    const left = a.conversations.find((conversation) => conversation.personaId === id);
    const right = b.conversations.find((conversation) => conversation.personaId === id);
    if (!left || !right) continue;
    const whoA = persona(a, id);
    const whoB = persona(b, id);
    const checksA = checkConversation(left, whoA);
    const checksB = checkConversation(right, whoB);
    const countsA = countConversation(left);
    const countsB = countConversation(right);
    const outcomesA = momentOutcomes(left, whoA);
    const outcomesB = momentOutcomes(right, whoB);
    const length = Math.max(left.turns.length, right.turns.length);
    const say = (conversation: ConversationRecord, index: number) => {
      const turn = conversation.turns[index];
      if (!turn) return '';
      const speaker = turn.speaker === 'interviewer' ? (turn.concludes ? 'Interviewer (ends)' : 'Interviewer') : 'Participant';
      return `**${speaker}:** ${turn.text}`;
    };
    sections.push(
      '',
      `## ${whoA.name} (${id})`,
      '',
      whoA.summary,
      '',
      table(['', 'A', 'B'], [
        ['Ended', endingText(left), endingText(right)],
        ...checksA.map((check, index) => [check.label, checkText(check), checkText(checksB[index])]),
        ...outcomesA.map((outcome) => {
          const other = outcomesB.find((candidate) => candidate.moment.id === outcome.moment.id);
          return [`Planted ${outcome.moment.kind}`, outcomeText(outcome), other ? outcomeText(other) : 'not in this run'];
        }),
        ...COUNT_ROWS.map(([key, label]) => [label, countText(countsA[key]), countText(countsB[key])]),
      ]),
      '',
      table(['#', 'A', 'B'], Array.from({ length }, (_, index) => [String(index + 1), say(left, index), say(right, index)])),
    );
  }
  if (unmatched.length) sections.push('', `Not compared (in one run only): ${unmatched.join(', ')}.`);
  sections.push('');
  return sections.join('\n');
}
