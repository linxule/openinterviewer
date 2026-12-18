// Synthetic studies for the development-only Interviews page and for tests.
// Nobody here is real: the people, the school and every word said are invented.
// One study is shown on day 1 (no interview yet), day 10 (seven interviews,
// none read by a model) and day 60 (sixty, the first nine kept from 5.x).

import type { StudyFrameProps } from '@/components/ui';
import type { Turn } from '@/lib/conversation/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import type { StudyFound } from '@/components/interviews/port';
import type { Code, ModelChoice } from '@/lib/protocol/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Memo, Passage, ResearcherDecision, Span } from '@/lib/reading/types';
import type { InterviewListItem, Transcript } from '@/lib/storage/methods';
import type { StoredInterview, StudyConfig } from '@/types';
import type { MemoryReading, MemoryStudy } from './memoryPort';

const MINUTE = 60_000;
const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 11, 2, 15, 20);
// The same study as the Overview and Protocol fixtures, so it stands on the same colour.
export const STUDY_ID = 'study-classroom';

export const ANA: Person = { id: 'person-ana', email: 'ana.silva@uni.example', name: 'Ana Silva', installationOwner: true };
export const BEN: Person = { id: 'person-ben', email: 'ben.okafor@uni.example', name: 'Ben Okafor', installationOwner: false };
export const DANA: Person = { id: 'person-dana', email: 'dana.whitfield@uni.example', name: null, installationOwner: false };
/** Left the project in November; her name stays on what she wrote. */
const CARLA: Person = { id: 'person-carla', email: 'carla.mendes@uni.example', name: 'Carla Mendes', installationOwner: false };
export const PEOPLE = [ANA, BEN, DANA, CARLA];

export const ROLES = { owner: { me: ANA, role: 'owner' }, editor: { me: BEN, role: 'write' }, reader: { me: DANA, role: 'read' } } as const satisfies
  Record<string, { me: Person; role: ProjectRole }>;
export type As = keyof typeof ROLES;

const INTERVIEWER_MODEL = 'claude-haiku-5-5-20261001';

/** What the study's protocol names for readings: a reading asked for without another model is made by it. */
export const STUDY_MODEL: ModelChoice = { provider: 'claude', model: 'claude-haiku-5-5' };
const CLAUDE_READER: ModelChoice = { provider: 'claude', model: 'claude-sonnet-5-5' };
const GEMINI_READER: ModelChoice = { provider: 'gemini', model: 'gemini-4-neon' };

export const CODEBOOK: Code[] = [
  { id: 'code-origin', label: 'Origin of use', definition: 'How they first came to use AI in teaching', addedBy: ANA.id },
  { id: 'code-trust', label: 'Trust in colleagues', addedBy: BEN.id },
  { id: 'code-time', label: 'Time pressure', addedBy: ANA.id },
  { id: 'code-students', label: 'What students noticed', addedBy: CARLA.id },
];

/** A conversation as stored: the interviewer opens, then they take turns. */
function conversation(startAt: number, lines: readonly string[], model: string | null = INTERVIEWER_MODEL): Turn[] {
  return lines.map((text, index) => {
    const seq = index + 1;
    const at = startAt + index * 2.4 * MINUTE;
    return index % 2 === 0
      ? { seq, at, role: 'interviewer', text, covered: [], revisit: [], profile: [], concludes: index === lines.length - 2, execution: { release: '6.0.0+dev', model, routedProvider: null } }
      : { seq, at, role: 'participant', text, messageId: `message-${seq}` };
  });
}

const INTERVIEW_12 = [
  'Thank you for taking part. To begin, could you tell me a little about what you teach?',
  'I teach English at a secondary school, mostly the older years, fifteen to eighteen. I’ve been there eleven years. This year I also look after the two newly qualified teachers in the department.',
  'How did you first come to use an AI tool in a lesson?',
  'It was for marking essays, honestly. I hadn’t planned it at all. The head of department had asked us to cut our turnaround, and my colleague showed me on a Friday afternoon how she fed the rubric in first. By Monday I’d tried it on a set of thirty.',
  'What happened when you handed those essays back?',
  'Two students asked who had written the comments. I said I had, which was half true. I only kept going because my colleague read a few and said they were fair.',
  'You said “half true”. What did you mean by that?',
  'The first draft of each comment came from the tool. I changed maybe one in three. The ones I didn’t change I still read, but reading isn’t writing, is it. Time is the whole story, really. I mark on the train.',
  'Tell me about a lesson where it went differently from what you planned.',
  'We were doing unseen poetry. I asked it for three readings of the same poem so the class could argue with them. One of the readings was just wrong: it had the speaker as the mother when it’s clearly the daughter. I was not sure what to do. Then a student spotted it before I said anything, and the lesson turned into finding what else it had got wrong. I was not sure that counted as teaching poetry, but they read that poem harder than any other that term.',
  'Who do you talk to when you are deciding whether to use it?',
  'My colleague, mostly. The same one. And the head of department, but that’s a different kind of conversation; she wants to know it saves time. Nobody has asked me whether it’s good for the students.',
  'Is there anything else you want to add?',
  'Only that I’d like to be told what the school thinks. At the moment each of us decides alone.',
] as const;

const INTERVIEW_UNFINISHED = [
  'Thank you for taking part. To begin, could you tell me a little about what you teach?',
  'Chemistry, to eleven to sixteen year olds. Second year in the job, so I’m still working most things out.',
  'How did you first come to use an AI tool in a lesson?',
  'I didn’t choose to, really. My mentor uses it for practice questions and handed me a set she’d made. They were good. So the next week I made my own for the unit on rates of reaction, and half of them had the wrong units in the answers. I only found out because a student told me.',
  'What did you do when the student told you?',
  'I thanked her and we fixed them on the board together. It was a better ten minutes than the lesson I’d planned. I haven’t told my mentor.',
] as const;

const INTERVIEW_FRENCH = [
  'Merci de participer. Pour commencer, pouvez-vous me dire ce que vous enseignez ?',
  'J’enseigne l’histoire-géographie au lycée depuis neuf ans. Cette année j’ai surtout des classes de première.',
  'Comment avez-vous utilisé un outil d’IA pour la première fois en classe ?',
  'C’était pour préparer une étude de documents. Ma collègue m’a montré comment elle lui faisait rédiger des questions, et j’ai essayé le soir même. Les questions étaient correctes, mais toutes sur le même modèle.',
  'Y a-t-il autre chose que vous souhaitez ajouter ?',
  'Non, je crois que c’est tout. Merci.',
] as const;

const INTERVIEW_CHINESE = [
  '感谢您参加。首先，能请您介绍一下您教什么吗？',
  '我在一所中学教数学，已经教了六年。今年带初三两个班。',
  '您第一次在课堂上使用人工智能工具是什么情况？',
  '是我同事星期五下午给我演示的。她先把评分标准输进去，再让它批改作业。我周末自己试了一下，星期一就用在了三十份作业上。',
] as const;

/**
 * A recorded staffroom conversation, imported from a subtitle file: each turn
 * starts at its place in the recording, which runs past the hour.
 */
const MINUTE_MS = 60_000;
const INTERVIEW_TIMED: readonly { role: 'interviewer' | 'participant'; speaker: string; offsetMs: number; text: string }[] = [
  { role: 'interviewer', speaker: 'Priya', offsetMs: 12_000, text: 'Thanks for letting me record this. Could you start with how the department decides what goes on the shared drive?' },
  { role: 'participant', speaker: 'Teacher B', offsetMs: 31_000, text: 'Nobody decides, really. Someone puts a worksheet there and if it gets used twice it stays. Last term one of them had been written with an AI tool and nobody had said so.' },
  { role: 'interviewer', speaker: 'Priya', offsetMs: 14 * MINUTE_MS + 32_000, text: 'How did people find out?' },
  { role: 'participant', speaker: 'Teacher B', offsetMs: 14 * MINUTE_MS + 51_000, text: 'The date format was American, and the answers had a tidy summary at the bottom that none of us would write. I asked in the staffroom and she said yes, it was from the tool. She was not hiding it; it just had not occurred to her that it mattered.' },
  { role: 'interviewer', speaker: 'Priya', offsetMs: 31 * MINUTE_MS + 5_000, text: 'And how did that sit with you?' },
  { role: 'participant', speaker: 'Teacher B', offsetMs: 31 * MINUTE_MS + 49_000, text: 'A bit relieved, honestly. I had been doing the same thing for a year and not saying. After that we agreed, loosely, to put a line at the top of anything that came from a tool. I am still not sure whether we should be telling the students.' },
  { role: 'interviewer', speaker: 'Priya', offsetMs: 64 * MINUTE_MS + 32_000, text: 'Is there anything you would want the school to say?' },
  { role: 'participant', speaker: 'Teacher B', offsetMs: 64 * MINUTE_MS + 58_000, text: 'Something short. That it is allowed, that we should say when we use it, and that nobody will be marked down for asking.' },
];

/** Answers a generated interview is put together from, so sixty of them can be searched and opened. */
const QUESTIONS = [
  'How did you first come to use an AI tool in a lesson?',
  'Tell me about a lesson where it went differently from what you planned.',
  'Who do you talk to when you are deciding whether to use it?',
  'What do your students make of it?',
] as const;

const ANSWERS = [
  [
    'A colleague sent me a worksheet she had made with it. I used it as it was, and nobody noticed.',
    'The school ran a training afternoon. I tried the thing they showed us once and did not go back to it for a term.',
    'My own daughter showed me, at the kitchen table. She was using it for her coursework and I wanted to see what my classes were seeing.',
    'I was covering a lesson outside my subject with ten minutes’ notice. It wrote me a starter and I have not really stopped since.',
    'A student handed in something that was plainly not hers, and I wanted to understand how she had done it.',
    'The exam board put out sample materials made with it. If they were using it, I thought I should know what it did.',
    'I held out for a year. Then the reports were due and a friend in another school told me how she got through hers.',
  ],
  [
    'I asked it for a model answer and it gave the wrong date for the treaty. A student checked on her phone before I had finished reading it out.',
    'Nothing went wrong, which was the odd part. The class did the work and I could not tell what they had learned from it.',
    'It gave every group the same three ideas. By the end the room had one opinion and I had planned a debate.',
    'The translation it produced was too good. The class stopped trying, and I put the sheets away after twenty minutes.',
    'A quiet boy asked it a question he would never have asked me. I still think about that one.',
    'The network went down. I had nothing on paper, and that has not happened to me since my first year.',
  ],
  [
    'Nobody, honestly. There is a policy somewhere, but I decide on the bus on the way in.',
    'The teacher in the next room. We swap what worked on Fridays, and I trust her judgement more than the guidance.',
    'My head of department, because she will be the one answering to parents if it goes wrong.',
    'A group of us from different schools, in a chat. It is the only place anyone says what they actually do.',
    'The students, more and more. I ask them whether it helped and they are blunter than any adult.',
  ],
  [
    'They assume I use it for everything now. One asked whether the report I wrote about him was mine.',
    'The older ones are ahead of me. They told me which questions it gets wrong in my own subject.',
    'Mostly they do not mention it. It is furniture to them, the way the projector is.',
    'Some of them think it is cheating when I do it and revision when they do.',
  ],
] as const;

const SUBJECTS = [
  'Geography, to twelve to sixteen year olds.',
  'Maths, mostly the exam years.',
  'Modern languages, French and some Spanish.',
  'Science, and I run the year nine team.',
  'History. I am also the union rep, which matters for some of this.',
  'Music, part time, across two schools.',
  'Design and technology. Workshops, mostly.',
] as const;

function generated(number: number, startAt: number): Turn[] {
  const count = 2 + (number % 3);
  return conversation(startAt, [
    'Thank you for taking part. To begin, could you tell me a little about what you teach?',
    SUBJECTS[number % SUBJECTS.length],
    ...QUESTIONS.slice(0, count).flatMap((question, index) => [question, ANSWERS[index][(number * (index + 2) + index) % ANSWERS[index].length]]),
  ]);
}

/** A span by the words it covers: the `occurrence`-th time they appear in that turn. */
export function spanOf(turns: readonly { text: string }[], turn: number, words: string, occurrence = 1): Span {
  const text = turns[turn - 1].text;
  let start = -1;
  for (let found = 0; found < occurrence; found += 1) start = text.indexOf(words, start + 1);
  if (start === -1) throw new Error(`"${words}" is not in turn ${turn}`);
  return { turn, start, end: start + words.length };
}

const ENDINGS = ['concluded', 'concluded', 'finished', 'concluded', 'concluded', 'lapsed', 'concluded', 'concluded', 'finished', 'concluded', 'ended-by-researcher', 'concluded', 'link-revoked'] as const;

function interviewId(number: number): string {
  // Interviews 12 and 31 share their first eight characters, so one participant reference finds both.
  const head = number === 12 || number === 31 ? '3f9a2c1e' : (0x51c0ffee + number * 0x01f3a7b5).toString(16).slice(-8).padStart(8, '0');
  return `session-${head}-${String(4000 + number)}-4${String(number).padStart(3, '0')}-8000-${String(number).padStart(12, '0')}`;
}

const V5_CONFIG: StudyConfig = {
  id: STUDY_ID,
  createdAt: NOW - 62 * DAY,
  name: 'Classroom AI, spring',
  description: 'Secondary teachers talk about the first times they used AI tools with a class.',
  researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
  coreQuestions: ['How did you first come to use an AI tool in a lesson?', 'Who do you talk to when you are deciding whether to use it?'],
  topicAreas: ['First use', 'Colleagues'],
  profileSchema: [{ id: 'role', label: 'Current role', extractionHint: 'Their teaching role and subject', required: true }],
  aiBehavior: 'standard',
  aiProvider: 'gemini',
  aiModel: 'gemini-3.8-flash',
  consentText: 'This study asks secondary teachers how they decide to use AI tools in their lessons. It is run by the School of Education.',
};

function v5Record(number: number, completedAt: number): StoredInterview {
  const start = completedAt - 21 * MINUTE;
  const message = (index: number, role: 'user' | 'ai' | 'system', content: string) => ({ id: `m-${number}-${index}`, role, content, timestamp: start + index * 3 * MINUTE });
  return {
    id: interviewId(number),
    studyId: STUDY_ID,
    studyName: 'Classroom AI, spring',
    participantProfile: {
      id: `profile-${number}`,
      fields: [{ fieldId: 'role', value: 'Head of maths, secondary', status: 'extracted' }],
      rawContext: '',
      timestamp: completedAt,
    },
    transcript: [
      message(0, 'ai', 'Hello, and thank you for taking part. Could you start by telling me what you teach?'),
      message(1, 'user', 'I’m head of maths at a secondary school. Fourteen years in, the last five running the department.'),
      message(2, 'system', 'Moved to core questions.'),
      message(3, 'ai', 'How did you first come to use an AI tool in a lesson?'),
      message(4, 'user', 'A parent asked me at a parents’ evening whether we were using it, and I didn’t want to say no. So I tried it for starter questions the following week. It was fine. I kept waiting for it to be more than fine.'),
      message(5, 'ai', 'Who do you talk to when you are deciding whether to use it?'),
      message(6, 'user', 'My deputy. She is more careful than I am, which is why I ask her.'),
    ],
    synthesis: number === 3 ? {
      statedPreferences: ['Wants a department position on AI tools rather than individual decisions.'],
      revealedPreferences: ['Adopted the tool in response to a parent’s question, not a teaching need.'],
      themes: [{ theme: 'Adoption under outside expectation', frequency: 2 }],
      contradictions: [],
      keyInsights: ['First use followed a parent’s question at a parents’ evening.'],
      bottomLine: 'Tried AI for starter questions after a parent asked; relies on a more careful deputy when deciding.',
    } : null,
    behaviorData: { timePerTopic: {}, messagesPerTopic: {}, topicsExplored: [], contradictions: [] },
    createdAt: start,
    completedAt,
    status: 'completed',
    studyRevision: 2,
    collectionConfig: V5_CONFIG,
    consentHash: number === 3 ? '9b1c6f0e5d2a47c38e1f0a6b7c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d' : undefined,
    consentAcceptedAt: number === 3 ? start - 2 * MINUTE : undefined,
    conductedByProvider: number === 3 ? 'gemini' : undefined,
    conductedByModel: number === 3 ? 'gemini-3.8-flash' : undefined,
  };
}

interface Kept { item: InterviewListItem; transcript: Transcript }

function kept(number: number, endedAt: number, how: (typeof ENDINGS)[number], turns: Turn[], language: 'en' | 'fr' | 'zh' = 'en', revision = 7): Kept {
  const id = interviewId(number);
  return {
    item: { id, studyId: STUDY_ID, number, completedAt: endedAt, ended: { sessionDigest: `digest-${number}`, how, at: endedAt } },
    transcript: { kind: 'turns', revision, language, turns },
  };
}

function keptFromV5(number: number, completedAt: number): Kept {
  return {
    item: { id: interviewId(number), studyId: STUDY_ID, number, completedAt, ended: null },
    transcript: { kind: 'v5', record: v5Record(number, completedAt) },
  };
}

function keptImported(number: number, conductedAt: number): Kept {
  const importedAt = conductedAt + 3 * DAY;
  const sourceLabel = 'staffroom-recording.vtt';
  return {
    item: { id: interviewId(number), studyId: STUDY_ID, number, completedAt: conductedAt, ended: null, imported: { at: importedAt, by: BEN.id, conductedAt, sourceLabel } },
    transcript: {
      kind: 'imported', language: 'en', importedAt, importedBy: BEN.id, conductedAt, sourceLabel,
      turns: INTERVIEW_TIMED.map((turn, index) => ({ seq: index + 1, ...turn })),
    },
  };
}

function interviews(count: number): Kept[] {
  const first = NOW - 59 * DAY;
  const all: Kept[] = [];
  for (let number = 1; number <= count; number += 1) {
    // Interview 7 was deleted when its participant withdrew: its number is not given to another.
    if (number === 7 && count > 7) continue;
    const endedAt = Math.round(first + ((number - 1) / Math.max(1, count - 1)) * (59 * DAY - 3 * 3_600_000) + (number % 5) * 47 * MINUTE);
    if (count > 9 && number <= 9) all.push(keptFromV5(number, endedAt));
    else if (number === 12) all.push(kept(12, endedAt, 'concluded', conversation(endedAt - 34 * MINUTE, INTERVIEW_12), 'en', 5));
    else if (number === 40) all.push(kept(40, endedAt, 'concluded', conversation(endedAt - 14 * MINUTE, INTERVIEW_FRENCH), 'fr'));
    else if (number === 44) all.push(kept(44, endedAt, 'finished', conversation(endedAt - 9 * MINUTE, INTERVIEW_CHINESE), 'zh'));
    else if (number === 58) all.push(kept(58, endedAt, 'lapsed', conversation(endedAt - DAY - 12 * MINUTE, INTERVIEW_UNFINISHED, null)));
    else all.push(kept(number, endedAt, ENDINGS[number % ENDINGS.length], generated(number, endedAt - 16 * MINUTE)));
  }
  return all;
}

/** Interview 35's two readings, by two models: where their passages overlap they share words, and may not share a code. */
function timedReadings(at: number): { readings: MemoryReading[]; passages: Passage[] } {
  const id = interviewId(35);
  const turns = INTERVIEW_TIMED.map(({ text }) => ({ text }));
  const reading = (generation: number, model: ModelChoice, served: string, summary: string): MemoryReading => ({
    id: `reading-35-${generation}`, interviewId: id, runId: `run-35-${generation}`, summary, generation, specRevision: 7, state: 'complete', model,
    execution: { release: 'dev', model: served, routedProvider: null }, completedAt: at + (3 + generation) * DAY,
  });
  const passage = (passageId: string, readingId: string, turn: number, words: string, code: Extract<Passage, { source: 'reading' }>['code'], modelReason: string): Passage => ({
    id: passageId, interviewId: id, text: words, source: 'reading', readingId, span: spanOf(turns, turn, words), code, modelReason,
  });
  const telling = { proposed: 'Telling people' };
  return {
    readings: [
      reading(1, CLAUDE_READER, 'claude-sonnet-5-5-20261015', 'A teacher describes the department finding out, by the look of a worksheet, that a colleague had used an AI tool without saying so, and agreeing afterwards to mark anything that came from one.'),
      reading(2, GEMINI_READER, 'gemini-4-neon', 'The participant says use of AI tools in the department was unannounced until a worksheet gave it away. She had done the same herself for a year, felt relieved, and would like a short statement from the school.'),
    ],
    passages: [
      passage('passage-t1-1', 'reading-35-1', 4, 'the answers had a tidy summary at the bottom that none of us would write', telling, 'How the tool’s use showed.'),
      passage('passage-t1-2', 'reading-35-1', 6, 'we agreed, loosely, to put a line at the top of anything that came from a tool', telling, 'A department practice of saying when a tool was used.'),
      passage('passage-t1-3', 'reading-35-1', 8, 'that we should say when we use it', telling, 'Asks the school to endorse saying so.'),
      passage('passage-t2-1', 'reading-35-2', 4, 'none of us would write', telling, 'The tell was the tool’s own tidiness.'),
      passage('passage-t2-2', 'reading-35-2', 6, 'I had been doing the same thing for a year and not saying', { proposed: 'Hidden use' }, 'She used a tool unannounced herself.'),
      passage('passage-t2-3', 'reading-35-2', 8, 'it is allowed, that we should say when we use it', { proposed: 'School policy' }, 'Wants the school to state a position.'),
    ],
  };
}

function day60(): MemoryStudy {
  const all = interviews(60);
  // One 5.x record's stored text is not a record at all.
  all.find((entry) => entry.item.number === 2)!.transcript = { kind: 'unreadable' };
  // One interview was recorded and imported with its place in the recording; two models have read it.
  const timedAt = all.find((entry) => entry.item.number === 35)!.item.completedAt;
  all[all.findIndex((entry) => entry.item.number === 35)] = keptImported(35, timedAt);
  const timed = timedReadings(timedAt);
  const twelve = all.find((entry) => entry.item.number === 12)!;
  const id = twelve.item.id;
  const turns = INTERVIEW_12.map((text) => ({ text }));
  const at = twelve.item.completedAt;
  const reading = (generation: number, specRevision: number, summary: string, model: ModelChoice, served: string): MemoryReading => ({
    id: `reading-12-${generation}`, interviewId: id, runId: `run-12-${generation}`, summary, generation, specRevision, state: 'complete', model,
    execution: { release: 'dev', model: served, routedProvider: null }, completedAt: at + generation * 2 * DAY,
  });
  const model = (passageId: string, readingId: string, span: Span | null, text: string, code: Extract<Passage, { source: 'reading' }>['code'], modelReason: string): Passage => ({
    id: passageId, interviewId: id, text, source: 'reading', readingId, span, code, modelReason,
  });
  const person = (passageId: string, by: Person, turn: number, text: string, codeId: string | null, occurrence = 1): Passage => ({
    id: passageId, interviewId: id, text, source: 'person', by: by.id, span: spanOf(turns, turn, text, occurrence), code: codeId ? { codeId } : null,
  });
  const colleagueShowed = 'my colleague showed me on a Friday afternoon how she fed the rubric in first';
  const keptGoing = 'I only kept going because my colleague read a few and said they were fair';
  const passages: Passage[] = [
    person('passage-ana-1', ANA, 4, 'It was for marking essays, honestly. I hadn’t planned it at all.', 'code-origin'),
    person('passage-ben-1', BEN, 10, 'a student spotted it before I said anything', null),
    model('passage-m1-1', 'reading-12-1', spanOf(turns, 4, 'It was for marking essays'), 'It was for marking essays', { codeId: 'code-origin' }, 'States what the tool was first used for.'),
    model('passage-m2-1', 'reading-12-2', spanOf(turns, 4, colleagueShowed), colleagueShowed, { proposed: 'Collegial route' }, 'Names a colleague as the way in, not training.'),
    model('passage-m2-2', 'reading-12-2', spanOf(turns, 6, keptGoing), keptGoing, { codeId: 'code-trust' }, 'Checks the tool against a peer’s judgement before trusting it.'),
    model('passage-m2-3', 'reading-12-2', spanOf(turns, 8, 'I mark on the train.'), 'I mark on the train.', { codeId: 'code-time' }, 'Marking happens in time taken from elsewhere.'),
    model('passage-m2-4', 'reading-12-2', spanOf(turns, 12, 'she wants to know it saves time'), 'she wants to know it saves time', { codeId: 'code-time' }, 'The head of department frames the tool as a saving.'),
    model('passage-m2-5', 'reading-12-2', null, 'I never have time to mark properly', { codeId: 'code-time' }, 'Says outright that marking time is short.'),
  ];
  const decisions: ResearcherDecision[] = [
    { version: 1, by: BEN.id, at: at + 2 * DAY, target: { kind: 'passage', passageId: 'passage-m2-2' }, change: { kind: 'set-code', code: { codeId: 'code-trust' } } },
    { version: 1, by: ANA.id, at: at + 3 * DAY, target: { kind: 'passage', passageId: 'passage-m2-4' }, change: { kind: 'exclude' } },
  ];
  const memo = (memoId: string, by: Person, target: Memo['target'], text: string, daysAfter: number, edited = false): Memo => ({
    id: memoId, studyId: STUDY_ID, target, by: by.id, at: at + daysAfter * DAY, editedAt: edited ? at + (daysAfter + 1) * DAY : null, text,
  });
  return {
    studyId: STUDY_ID,
    people: PEOPLE,
    revision: 7,
    readingModel: STUDY_MODEL,
    codebook: structuredClone(CODEBOOK),
    interviews: all,
    readings: [
      reading(1, 4, 'The participant, an English teacher of eleven years, began using an AI tool to mark essays after a colleague showed her how.', GEMINI_READER, 'gemini-4-neon'),
      reading(2, 7, 'An English teacher of eleven years describes starting to use an AI tool for marking under pressure to return work faster, on a colleague’s demonstration. She presents the colleague as both the way in and the check on whether the comments were fair, and says nobody has asked whether the tool is good for students.', CLAUDE_READER, 'claude-sonnet-5-5-20261015'),
      ...timed.readings,
    ],
    passages: [...passages, ...timed.passages],
    decisions,
    memos: [
      memo('memo-ana-passage', ANA, { kind: 'passage', passageId: 'passage-ana-1' }, 'She names the head of department twice; compare with interview 19.', 1),
      memo('memo-ben-passage', BEN, { kind: 'passage', passageId: 'passage-ben-1' }, 'Students catching the tool out. Worth a code of its own?', 4),
      memo('memo-carla-interview', CARLA, { kind: 'interview', interviewId: id }, 'First of the interviews from the second school.', 1),
      memo('memo-ben-interview', BEN, { kind: 'interview', interviewId: id }, 'Read 4 and 6 together: the colleague is both the route in and the check.', 5, true),
    ],
    nextReading: {
      summary: 'A third reading, made with the codebook as it stands now.',
      passages: [],
    },
  };
}

function day10(): MemoryStudy {
  const all = interviews(7);
  const last = all[all.length - 1];
  // The seventh ran out of time and was kept as unfinished: nobody has asked a model to read it.
  all[all.length - 1] = kept(7, last.item.completedAt, 'lapsed', conversation(last.item.completedAt - DAY - 12 * MINUTE, INTERVIEW_UNFINISHED), 'en', 5);
  return {
    studyId: STUDY_ID, people: PEOPLE, revision: 5, readingModel: STUDY_MODEL, codebook: structuredClone(CODEBOOK.slice(0, 2)), interviews: all, readings: [], passages: [], decisions: [], memos: [],
    nextReading: {
      summary: 'A chemistry teacher in her second year describes being handed AI-made practice questions by her mentor, then making her own and finding errors only when a student pointed them out.',
      passages: [{
        source: 'reading', span: spanOf(INTERVIEW_UNFINISHED.map((text) => ({ text })), 4, 'I only found out because a student told me'),
        text: 'I only found out because a student told me', code: { proposed: 'Students as the check' }, modelReason: 'The error surfaced through a student, not through the teacher’s own review.',
      }],
    },
  };
}

function day1(): MemoryStudy {
  return { studyId: STUDY_ID, people: PEOPLE, revision: 1, readingModel: STUDY_MODEL, codebook: [], interviews: [], readings: [], passages: [], decisions: [], memos: [] };
}

export const STUDIES = { day1, day10, day60 } as const;
export type StudyName = keyof typeof STUDIES;

/** The named screens of `?fixture=`: a study and, for an interview page, its number. */
export const FIXTURES = {
  empty: { study: 'day1', number: null },
  early: { study: 'day10', number: null },
  list: { study: 'day60', number: null },
  'no-reading': { study: 'day10', number: 7 },
  marked: { study: 'day60', number: 12 },
  timed: { study: 'day60', number: 35 },
  v5: { study: 'day60', number: 3 },
  unreadable: { study: 'day60', number: 2 },
} as const satisfies Record<string, { study: StudyName; number: number | null }>;
export type Fixture = keyof typeof FIXTURES;

/**
 * What the shell hands the place: the study's frame with the heading its
 * address decides, who is looking, and the study's current version.
 */
export function shellFor(study: MemoryStudy, as: As, number: number | null): { frame: Omit<StudyFrameProps, 'actions' | 'children'>; person: Person; found: StudyFound } {
  const start = startingProtocol({
    name: 'Classroom AI, spring',
    researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
    languages: ['en', 'fr', 'zh'],
    model: STUDY_MODEL,
    readingLanguage: 'en',
  });
  return {
    frame: {
      studyId: study.studyId,
      studyName: 'Classroom AI, spring',
      project: { name: 'Teachers and AI', href: '/dev/interviews' },
      place: 'interviews',
      heading: number === null ? 'Interviews' : `Interview ${number}`,
      role: ROLES[as].role,
      state: 'Taking participants',
    },
    person: ROLES[as].me,
    found: {
      status: 'found',
      study: { id: study.studyId, projectId: 'project-dev-teachers', revision: study.revision, collecting: 'open', createdAt: NOW - 60 * DAY, updatedAt: NOW - 20 * DAY },
      current: {
        studyId: study.studyId,
        revision: study.revision,
        createdAt: NOW - 20 * DAY,
        createdBy: { by: ANA.id },
        protocol: {
          ...start,
          guide: [...start.guide, { id: 'role', kind: 'profile', field: { label: 'Current role', extractionHint: 'Their teaching role and subject', required: true } }],
          // A copy: the place sees a new code in the study only when the shell reads the study again.
          reading: { ...start.reading, codebook: [...study.codebook] },
        },
      },
      people: [ANA],
    },
  };
}
