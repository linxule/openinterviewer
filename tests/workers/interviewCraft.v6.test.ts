import { reset } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { MAX_ANSWER_CHARS } from '../../src/lib/conversation/types';
import { ALL_ASKED, CLOSE_STATE } from '../../src/lib/prompts/interview';
import { answer, installProvider, MINUTE, opened, saveStudy, state } from './conversationFixtures';
import { T0 } from './fixtures';
import { seedInstallation } from './peopleFixtures';

afterEach(() => { vi.restoreAllMocks(); });

it('sends the stored interview through the closing transition and the character limit, then keeps the answer to the closing and the farewell', async () => {
  await reset();
  await seedInstallation();
  const provider = installProvider();
  const sitting = await opened(provider, await saveStudy());

  // Four long answers still fit below the warning; the fifth crosses it.
  const longAnswer = 'We shared the late shift.'.padStart(MAX_ANSWER_CHARS, 'x');
  for (let n = 1; n <= 5; n++) {
    if (n === 3) provider.say('What work did you set aside?', { asks: 'set-aside' });
    else if (n === 5) provider.say('Is there anything else you want to add?', { asks: 'closing' });
    else provider.say('What happened the following week?');
    expect((await answer(sitting, longAnswer, `answer-${n}`, T0 + n * MINUTE)).status).toBe('recorded');
  }
  const transition = provider.requests[4].body.input;
  expect(transition).toContain('We shared the late shift.\n\nNOW\n');
  expect(transition).toContain('All main guide questions are covered.');
  expect(transition).not.toContain(CLOSE_STATE);
  const near = provider.requests[5].body.input;
  expect(near).toContain('Elapsed: 5 min since consent. Participant answers so far: 5.');
  expect(near).toContain(CLOSE_STATE);
  expect(near).toMatch(/ask the next closing question now.*closing/i);

  provider.farewell('Thank you for taking the time.');
  const final = await answer(sitting, 'We kept the new rota.', 'last-answer', T0 + 7 * MINUTE);
  expect(provider.requests).toHaveLength(7);
  expect(provider.requests[6].body.input).toContain(ALL_ASKED);
  expect(final).toMatchObject({
    status: 'recorded', ended: { how: 'concluded' },
    turns: [{ role: 'participant', text: 'We kept the new rota.' }, { role: 'interviewer', text: 'Thank you for taking the time.', concludes: true }],
  });
  expect(await state(sitting, T0 + 8 * MINUTE)).toMatchObject({ status: 'ended', how: 'concluded', closing: 'Thank you for taking the time.' });
});
