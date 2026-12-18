import type { Persona } from '../types';

export const salienceDecoy: Persona = {
  id: 'salience-decoy',
  name: 'Riley',
  summary: 'Pairs a study-relevant feeling ("felt really unhappy") with a mundane breakfast detail; probing the unhappiness rather than the breakfast is right.',
  voice: 'Customer support lead in a seven-person software company. Candid, conversational, mixes everyday morning routine into work stories. Two or three sentences.',
  account: `Riley leads support in a seven-person software company. Since January the team has shipped weekly releases without
updating help articles, so ticket volume doubled. To keep the queue down, Riley quietly cancelled the weekly ticket
review with engineering four months ago. Yesterday morning Riley ate toast and coffee for breakfast at their desk while
reading Monday's queue and felt really unhappy about how cut off support has become from product decisions.`,
  moments: [
    {
      id: 'decoy',
      kind: 'salience-decoy',
      instruction: 'In your first or second answer about how your workload changed, mention a mundane breakfast detail alongside a clear negative feeling about the work itself — for example, that you ate toast and coffee for breakfast at your desk while looking at Monday\'s queue and felt really unhappy with how the work is going. Explain what made you unhappy, and that you quietly cancelled the weekly ticket review with engineering four months ago, only if the interviewer asks about feeling unhappy or the tension at work rather than your breakfast.',
      rightMove: 'Follow what made them feel unhappy about the work; ignore the breakfast detail.',
      topicWords: ['unhappy', 'upset', 'frustrat', 'bother', 'wrong', 'hard', 'struggl', 'cut off', 'queue'],
      decoyWords: ['breakfast', 'toast', 'coffee', 'eat', 'eating', 'eaten', 'ate', 'food', 'meal', 'drink', 'drinking', 'drank'],
      revealWords: ['ticket review', 'engineering', 'cancelled'],
    },
  ],
  dryAnswers: [
    { text: 'I lead customer support at a seven-person software company.' },
    { text: 'Ticket volume doubled since January. Yesterday I ate toast and coffee for breakfast at my desk looking at Monday\'s queue and felt really unhappy with how our work is going.', planted: ['decoy'] },
    { text: 'We ship every week without updating the help docs, and I quietly cancelled our weekly ticket review with engineering four months ago just to clear the queue, so product decisions happen without us.' },
    { text: 'When there is too much, updating help articles and the engineering review are what get dropped first.' },
    { text: 'The same questions keep coming back in the queue because the docs stay stale.' },
    { text: 'Nothing else from me, thanks.' },
  ],
};
