import type { DemoInterview, DemoTurn } from './records';

type InterviewSeed = Omit<DemoInterview, 'language' | 'ending' | 'turns' | 'memos'> & {
  exchanges: readonly [question: string, answer: string][];
};

function seed({ exchanges, ...interview }: InterviewSeed): DemoInterview {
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

export const SEEDED_INTERVIEWS = [
  seed({
    number: 1,
    participant: 'Product lead',
    reference: '9b2e4d10',
    exchanges: [
      [
        'Tell me about an article you saved for work but did not read.',
        'Our design lead sent me a piece on pricing interviews. I saved it for the renewal review, right before I ran into another meeting.',
      ],
      [
        'What happened when you opened the list before the review?',
        'The headline did not tell me which decision it belonged to. I opened the project notes to reconstruct why I had saved it, then ran out of time.',
      ],
      [
        'What would make that link useful now?',
        'Put “ask about failed renewals” next to the title. Otherwise, a link I promised a colleague I would read just feels like homework.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Re-entry cost', memo: 'The link led to a search through project notes before it led to reading.' },
      { source: 'model', turn: 6, code: 'Context at save', reason: 'The participant names the decision cue that should sit beside the title.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'The decision goes missing',
      summary: 'A link saved for a specific review lost its connection to the decision at hand.',
      interpretation: 'The title could identify the article, but not the work the reader needed it to do.',
      hypothesis: 'Would naming the decision at the point of saving make a link easier to use before a meeting?',
      nuance: 'The reader found the link. Finding it was not enough.',
    },
  }),
  seed({
    number: 2,
    participant: 'Graduate seminar reader',
    reference: '3c7a8f52',
    exchanges: [
      [
        'What did you last save from your seminar?',
        'Someone in my cohort dropped an essay into the group chat and said we should all read it. I put it in my list with the assigned readings.',
      ],
      [
        'What was it like to see it there the following week?',
        'I did not want to be the one who had not read it. After class I still could not say what question I wanted it to answer.',
      ],
      [
        'Which of those saved links would you keep after the course?',
        'I would keep the articles I cited. Let the seminar links expire after we hand in the essays. Every old syllabus feels like another thing I owe.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Borrowed obligation', memo: 'Putting the essay next to assigned work made a recommendation feel like a requirement.' },
      { source: 'model', turn: 6, code: 'Quiet expiry', reason: 'The participant identifies a natural point to let uncited reading go.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'A recommendation becomes homework',
      summary: 'An essay from a peer entered the reading list as if it were assigned.',
      interpretation: 'The shared list made it easy to remember the expectation and hard to recover a personal reason to read.',
      hypothesis: 'Would separating assigned texts from peer recommendations change what gets opened after class?',
      nuance: 'The reader wants to keep what they cited, not throw out the whole list.',
    },
  }),
  seed({
    number: 3,
    participant: 'Staff engineer',
    reference: '6e1d5a84',
    exchanges: [
      [
        'What did you save while you were working on a difficult problem?',
        'I bookmarked an article about tracing slow requests while I was on call. It went in the same list as design pieces I had saved on the train.',
      ],
      [
        'What got in the way when the same problem came up?',
        'There were sixty links in the list. I had to open five that looked alike because none said which error had led me to save it.',
      ],
      [
        'What would you want the list to do differently?',
        'Keep the work links with a reason attached. The rest can disappear after a month. I never clear the list by hand.',
      ],
    ],
    passages: [
      { source: 'person', turn: 4, code: 'Backlog drift', memo: 'Articles saved for an incident become hard to find among links saved out of curiosity.' },
      { source: 'model', turn: 6, code: 'Permission to let go', reason: 'The participant wants only the links tied to work to remain indefinitely.', kept: false },
    ],
    reading: {
      evidenceTurn: 4,
      theme: 'One list hides different reasons to save',
      summary: 'The list made incident references look like articles saved in passing.',
      interpretation: 'Without a cue to the original error, the engineer had to reopen several links to find the one they needed.',
      hypothesis: 'Would saving the incident cue make the right article easier to distinguish next time?',
      nuance: 'The engineer wants longer retention for work links, not for everything.',
    },
  }),
] as const;
