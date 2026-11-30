// The one projection of a kept interview's stored words, and the positions
// spans and model quotes number in it.
import { beforeEach, describe, expect, it } from 'vitest';
import { positionsOf, transcriptOf } from '../../cloudflare/workspace/transcript';
import { inObject, seedInterview, seedV5Interview, seedWorkspace } from './marksFixtures';

beforeEach(seedWorkspace);

describe('a kept interview\'s transcript', () => {
  it('is a 6.0 interview\'s turns in order, under the version and language its session ran in', async () => {
    const turns = await seedInterview('session-a', [{ i: 'What did you set aside?' }, { p: 'The weekly report.' }, { i: 'Who knew?' }]);

    const transcript = await inObject((ws) => transcriptOf(ws, 'session-a'));

    expect(transcript).toEqual({ kind: 'turns', revision: 1, language: 'en', turns });
    expect(positionsOf(transcript!)).toEqual([
      { role: 'interviewer', text: 'What did you set aside?' },
      { role: 'participant', text: 'The weekly report.' },
      { role: 'interviewer', text: 'Who knew?' },
    ]);
  });

  it('is a 5.x interview\'s record as it was saved, and a system message keeps its position', async () => {
    const record = await seedV5Interview('session-old', [
      { role: 'ai', content: 'Welcome.' },
      { role: 'system', content: 'The participant resumed.' },
      { role: 'user', content: 'I dropped the report.' },
    ]);

    const transcript = await inObject((ws) => transcriptOf(ws, 'session-old'));

    expect(transcript).toEqual({ kind: 'v5', record });
    expect(positionsOf(transcript!)).toEqual([
      { role: 'interviewer', text: 'Welcome.' },
      { role: 'system', text: 'The participant resumed.' },
      { role: 'participant', text: 'I dropped the report.' },
    ]);
  });

  it('is nothing for an interview that is not kept', async () => {
    expect(await inObject((ws) => transcriptOf(ws, 'session-gone'))).toBeNull();
  });
});
