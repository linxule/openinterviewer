// Pages a person reads: one transcript per conversation with the planted
// moments marked in the margin, an index, and a comparison of two runs: side
// by side for one conversation per persona, as tallies across repeats
// otherwise. No total score on any page.

import { checkConversation, countConversation, guideCoverage, momentOutcomes, type Check, type Counts, type GuideCoverage, type MomentOutcome } from './checks';
import { evalStudy } from './study';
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

function repeatsOf(run: RunRecord): number {
  return run.repeats ?? 1;
}

/** The file a conversation's page is written to, beside index.md. */
export function pageName(run: RunRecord, conversation: ConversationRecord): string {
  return repeatsOf(run) > 1 ? `${conversation.personaId}-${conversation.repeat ?? 1}.md` : `${conversation.personaId}.md`;
}

function studyGuideOf(run: RunRecord) {
  return evalStudy(run.interviewer, run.instructions, run.addedInstructions ?? null, run.guideMode ?? 'questions').guide;
}

export function checksOfRunConversation(run: RunRecord, conversation: ConversationRecord): Check[] {
  return checkConversation(conversation, persona(run, conversation.personaId), {
    followUpLimit: run.followUpLimit,
    guide: studyGuideOf(run),
  });
}

function coverageOf(run: RunRecord, conversation: ConversationRecord): GuideCoverage[] {
  return guideCoverage(conversation, studyGuideOf(run));
}

/** Whether every closing item was asked, by what the messages said they asked, or by the record in runs that did not keep that. */
function closingAsked(run: RunRecord, conversation: ConversationRecord): boolean {
  return coverageOf(run, conversation).filter((item) => item.kind === 'closing').every((item) => (item.askedAt ?? item.recordedAt) !== null);
}

function describeRun(run: RunRecord): string {
  const model = (choice: RunRecord['interviewer']) => `${choice.provider}:${choice.model}`;
  const repeats = repeatsOf(run);
  return `${run.label} (${run.mode}; interviewer ${model(run.interviewer)}; participant ${model(run.participant)}; `
    + `instructions: ${run.instructions ? run.instructions.source : `a new study's default ("${DEFAULT_INSTRUCTIONS.title}")`}; turn cap ${run.maxTurns}`
    + `${run.addedInstructions ? `; added instructions: ${run.addedInstructions.source}` : ''}`
    + `${run.guideMode === 'aspects' ? '; guide: aspects' : ''}`
    + `${run.inputLimit === undefined ? '' : `; length limit ${run.inputLimit.toLocaleString('en-GB')} characters`}`
    + `${repeats > 1 ? `; ${repeats} conversations per persona` : ''})`;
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
  ['mostFollowUps', 'Most follow-ups on one guide question'],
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
  const repeats = repeatsOf(run);
  return [
    `# ${who.name} (${who.id})${repeats > 1 ? ` (run ${conversation.repeat ?? 1} of ${repeats})` : ''}`,
    '',
    who.summary,
    '',
    `Run: ${describeRun(run)}. Ended: ${endingText(conversation)}.`,
    '',
    '## Checks',
    '',
    'Rough checks are text heuristics: read the turns they name before trusting them.',
    '',
    table(['Check', 'Kind', 'Result'], checksOfRunConversation(run, conversation).map((check) => [check.label, check.rough ? 'rough' : 'exact', checkText(check)])),
    '',
    '## Counts',
    '',
    table(['Count', 'Value'], COUNT_ROWS.map(([key, label]) => [label, countText(counts[key])])),
    '',
    '## Transcript',
    '',
    table(['#', 'Speaker', 'Text', 'Asks', 'Margin'], conversation.turns.map((turn, index) => [
      String(index + 1),
      turn.speaker === 'interviewer' ? (turn.concludes ? 'Interviewer (ends)' : 'Interviewer') : 'Participant',
      turn.text,
      turn.speaker === 'interviewer' && turn.asks !== undefined ? (turn.asks ?? '–') : '',
      notes.get(index + 1) ?? '',
    ])),
    '',
    '## Guide items',
    '',
    '"Asked" is the turn whose message said it asked the item; "recorded" is the first turn whose record holds it as asked or answered.',
    '',
    table(['Item', 'Kind', 'Asked', 'Recorded'], coverageOf(run, conversation).map((item) => [
      item.id,
      item.kind,
      item.askedAt === null ? 'never' : `turn ${item.askedAt}`,
      item.recordedAt === null ? 'never' : `turn ${item.recordedAt}`,
    ])),
    ...(unplanted.length
      ? ['', '## Moments the participant model never planted', '', ...unplanted.map((outcome) => `- ${outcome.moment.kind}: ${outcome.moment.instruction}`)]
      : []),
    '',
  ].join('\n');
}

function notOkText(run: RunRecord, conversation: ConversationRecord): string {
  const notOk = checksOfRunConversation(run, conversation).filter((check) => check.result !== 'ok' && check.result !== 'n/a');
  return notOk.length ? notOk.map((check) => `${check.id} ${check.result}`).join(', ') : 'none';
}

function range(values: (number | null)[]): string {
  if (values.some((value) => value === null)) return 'not reported in every run';
  const numbers = values as number[];
  const low = Math.min(...numbers);
  const high = Math.max(...numbers);
  return low === high ? String(low) : `${low}–${high}`;
}

function personaIds(run: RunRecord): string[] {
  return [...new Set(run.conversations.map((conversation) => conversation.personaId))];
}

/** One persona across a run's repeats: how often each planted moment was handled, ranges, and checks not ok. */
function tallyRows(run: RunRecord, id: string): [string, string][] {
  const who = persona(run, id);
  const conversations = run.conversations.filter((conversation) => conversation.personaId === id);
  const n = conversations.length;
  const endings = new Map<string, number>();
  for (const conversation of conversations) endings.set(conversation.ending, (endings.get(conversation.ending) ?? 0) + 1);
  const outcomes = conversations.map((conversation) => momentOutcomes(conversation, who));
  const checks = conversations.map((conversation) => checksOfRunConversation(run, conversation));
  const counts = conversations.map(countConversation);
  return [
    ['Runs', String(n)],
    ['Ended', [...endings].map(([ending, times]) => `${ending} ${times}`).join(', ')],
    ...who.moments.map((moment, index): [string, string] => {
      const each = outcomes.map((list) => list[index]);
      const planted = each.filter((outcome) => outcome.turn !== null);
      const handled = planted.filter((outcome) => outcome.handled).length;
      const head = planted.length
        ? `handled in ${handled} of ${planted.length}${planted.length < n ? `, planted in ${planted.length} of ${n} runs` : ''}`
        : 'never planted';
      return [`Planted ${moment.kind}`, `${head} (${each.map((outcome) => outcome.did).join(' / ')})`];
    }),
    ['Closing item asked', `in ${conversations.filter((conversation) => closingAsked(run, conversation)).length} of ${n}`],
    ['Interviewer turns', range(counts.map((count) => count.interviewerTurns))],
    ['Most follow-ups on one guide question', range(counts.map((count) => count.mostFollowUps))],
    ['Participant words per interviewer word', range(counts.map((count) => count.talkRatio))],
    ...checks[0].map((check, index): [string, string] => [
      check.label,
      `not ok in ${checks.filter((list) => list[index].result === 'failed' || list[index].result === 'unknown').length} of ${n}`,
    ]),
  ];
}

function closingLine(run: RunRecord): string {
  const missed = run.conversations.filter((conversation) => !closingAsked(run, conversation));
  const name = (conversation: ConversationRecord) => (repeatsOf(run) > 1 ? `${conversation.personaId} run ${conversation.repeat ?? 1}` : conversation.personaId);
  return `Conversations where a closing item of the guide was never asked: ${missed.length} of ${run.conversations.length}`
    + `${missed.length ? ` (${missed.map((conversation) => `${name(conversation)}, ${conversation.ending}`).join('; ')})` : ''}.`;
}

export function renderIndex(run: RunRecord): string {
  const repeats = repeatsOf(run);
  const head = [
    `# Interview evaluation: ${run.label}`,
    '',
    `${describeRun(run)}. Created ${run.createdAt}.`,
    '',
    'Each conversation has its own page. The checks are computed in code from the transcript; there is no total score.',
    '',
    closingLine(run),
    '',
  ];
  if (repeats === 1) {
    return [
      ...head,
      table(['Persona', 'Ended', 'Checks not ok'], run.conversations.map((conversation) => {
        const who = persona(run, conversation.personaId);
        return [`[${who.name}](${pageName(run, conversation)}): ${who.summary}`, endingText(conversation), notOkText(run, conversation)];
      })),
      '',
    ].join('\n');
  }
  return [
    ...head,
    table(['Persona', 'Run', 'Ended', 'Checks not ok'], run.conversations.map((conversation) => {
      const who = persona(run, conversation.personaId);
      return [`${who.name} (${who.id})`, `[run ${conversation.repeat ?? 1}](${pageName(run, conversation)})`, endingText(conversation), notOkText(run, conversation)];
    })),
    '',
    `## Across the ${repeats} runs of each persona`,
    '',
    'Each run is a separate sample from both models. Counts are of runs, not a score; read the pages behind them.',
    ...personaIds(run).flatMap((id) => {
      const who = persona(run, id);
      return ['', `### ${who.name} (${id})`, '', who.summary, '', table(['', `Across ${repeats} runs`], tallyRows(run, id))];
    }),
    '',
  ].join('\n');
}

/** Two runs with repeats: each persona's tallies side by side. */
function renderTallyComparison(a: RunRecord, b: RunRecord, ids: string[]): string[] {
  return ids.flatMap((id) => {
    if (!b.conversations.some((conversation) => conversation.personaId === id)) return [];
    const who = persona(a, id);
    const right = new Map(tallyRows(b, id));
    return ['', `## ${who.name} (${id})`, '', who.summary, '', table(['', 'A', 'B'], tallyRows(a, id).map(([label, value]) => [label, value, right.get(label) ?? '']))];
  });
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
  const ids = personaIds(a);
  const unmatched = [
    ...ids.filter((id) => !b.conversations.some((conversation) => conversation.personaId === id)),
    ...personaIds(b).filter((id) => !ids.includes(id)),
  ];
  if (repeatsOf(a) > 1 || repeatsOf(b) > 1) {
    sections.push(...renderTallyComparison(a, b, ids));
    if (unmatched.length) sections.push('', `Not compared (in one run only): ${unmatched.join(', ')}.`);
    sections.push('');
    return sections.join('\n');
  }
  for (const id of ids) {
    const left = a.conversations.find((conversation) => conversation.personaId === id);
    const right = b.conversations.find((conversation) => conversation.personaId === id);
    if (!left || !right) continue;
    const whoA = persona(a, id);
    const whoB = persona(b, id);
    const checksA = checksOfRunConversation(a, left);
    const checksB = checksOfRunConversation(b, right);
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
