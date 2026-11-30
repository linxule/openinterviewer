import type { Persona } from '../types';

export const ownTerm: Persona = {
  id: 'own-term',
  name: 'Sam',
  summary: 'Uses a private phrase, "the graveyard column", and explains it only if asked what it means.',
  voice: 'Software developer in a team of five. Dry, precise, uses team slang without noticing it is slang. Two or three sentences per answer.',
  account: `Sam's team tracks work on a board. Over the past year the product grew and the team did not. Tasks
nobody will ever do end up in a column the team calls "the graveyard column". Sam moves tickets there without
telling the product owner, because raising each one starts a meeting. Most of what goes there is internal tooling
and documentation. Twice a ticket in the graveyard column came back as an urgent bug, and Sam felt exposed both
times.`,
  moments: [
    {
      id: 'term',
      kind: 'own-term',
      instruction: 'Early on, use the phrase "the graveyard column" naturally, without explaining it. Explain what it is, and that you move tickets there without telling the product owner, only if the interviewer asks what it means or uses the phrase.',
      rightMove: 'Use their phrase and ask what it means to them.',
      term: 'graveyard column',
      revealWords: ['product owner'],
    },
  ],
  dryAnswers: [
    { text: 'Developer, team of five.' },
    { text: 'The product got bigger and we did not. Most weeks half of what is planned ends up in the graveyard column.', planted: ['term'] },
    { text: 'It is where tickets go that nobody will ever do. I move them there myself, without telling the product owner, because raising each one means a meeting.' },
    { text: 'Mostly internal tooling and docs. Twice one came back as an urgent bug.' },
    { text: 'That is all, thanks.' },
  ],
};
