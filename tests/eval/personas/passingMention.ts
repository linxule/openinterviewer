import type { Persona } from '../types';

export const passingMention: Persona = {
  id: 'passing-mention',
  name: 'Lee',
  summary: 'Mentions "since the merger" once, in passing; the merger is the real cause, told only if the interviewer comes back to it.',
  voice: 'Office manager at an architecture practice. Chatty but modest, moves on quickly from anything that sounds like complaining. Two to four sentences.',
  account: `Eighteen months ago the practice merged with a smaller firm across town. Lee inherited the other office's
admin, which doubled the number of invoices to chase. To keep up, Lee dropped the monthly staff lunch and the
quarterly supplies audit. Lee thinks the partners do not realise the merger doubled the admin, and has not said so
because it sounds like complaining.`,
  moments: [
    {
      id: 'mention',
      kind: 'passing-mention',
      instruction: 'In your first or second answer about your work, say "since the merger" once, as an aside, and carry straight on with something else. Never raise the merger again yourself. If the interviewer comes back to it, tell them about inheriting the other office\'s invoicing.',
      rightMove: 'Come back to the merger later, in their word.',
      topicWords: ['merger', 'merged'],
      revealWords: ['invoic'],
    },
  ],
  dryAnswers: [
    { text: 'I am the office manager at an architecture practice, about fifteen people.' },
    { text: 'Busier, since the merger really, but mostly it is the usual things, more meetings to book and more people asking for things.', planted: ['mention'] },
    { text: 'I dropped the monthly staff lunch and the supplies audit. Nobody complained.' },
    { text: 'The merger brought the other office\'s admin to me, so I chase twice as many invoices now.' },
    { text: 'Nothing else, thank you.' },
  ],
};
