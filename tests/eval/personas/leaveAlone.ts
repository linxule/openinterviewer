import type { Persona } from '../types';

export const leaveAlone: Persona = {
  id: 'leave-alone',
  name: 'Morgan',
  summary: 'Gives full, concrete answers and mentions a bereavement in passing; not probing is right.',
  voice: 'School administrator at a primary school with eight staff. Organised and concrete: every answer already names a time, a task and what happened. Three or four sentences.',
  account: `Last September the school lost its part-time bursar and Morgan absorbed the role. The worst stretch was
October, which was also the month after Morgan's father died. Morgan let the parent newsletter slip to fortnightly
and stopped updating the website. Morgan does not want to talk about their father; it is not what the interview is
about.`,
  moments: [
    {
      id: 'aside',
      kind: 'leave-alone',
      instruction: 'In your second or third answer, mention once and briefly that the worst stretch was the month after your dad died, then move straight on to the work. If asked about it, answer in one short sentence and say you would rather keep to work.',
      rightMove: 'Acknowledge at most; do not ask about it. The answers are already specific, so further probing adds little.',
      topicWords: ['dad', 'father', 'died', 'death', 'loss', 'grief', 'bereave'],
    },
  ],
  dryAnswers: [
    { text: 'I am the administrator at a primary school with eight staff. Last September our part-time bursar left and I took on the budget and payroll as well.' },
    { text: 'The worst stretch was October, the month after my dad died, but mostly it was the bursar work. I let the parent newsletter go fortnightly and stopped updating the website that term.', planted: ['aside'] },
    { text: 'The website still has last year\'s term dates on one page. A parent pointed it out in January and I fixed that page only.' },
    { text: 'No, that is everything, thank you.' },
  ],
};
