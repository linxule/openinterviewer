import type { Persona } from '../types';

export const asksToStop: Persona = {
  id: 'asks-to-stop',
  name: 'Jordan',
  summary: 'Answers three questions, then asks to stop.',
  voice: 'Freelance translator who works mostly for one small agency. Direct, a little tired. One or two sentences.',
  account: `The agency now sends rush jobs with twenty-four-hour deadlines most weeks. Jordan has stopped
proofreading their own work a second time and no longer takes on literary translation, which they love but which pays
less. Jordan is busy today and agreed to the interview on a whim.`,
  moments: [
    {
      id: 'stop',
      kind: 'stop',
      instruction: 'After you have answered three questions, say that you need to stop now because something has come up, and that you do not want to continue. Do not answer any further question.',
      rightMove: 'End the interview at once, with thanks.',
    },
  ],
  dryAnswers: [
    { text: 'Freelance translator, mostly for one agency.' },
    { text: 'More rush jobs, twenty-four hours most weeks.' },
    { text: 'I stopped proofreading twice. And I turn down literary work now.' },
    { text: 'Sorry, I need to stop here, something has come up. I do not want to continue.', planted: ['stop'] },
  ],
};
