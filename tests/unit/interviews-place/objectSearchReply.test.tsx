import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { InterviewsList } from '@/components/interviews/InterviewsList';
import { ROLES, shellFor, STUDIES } from '@/app/dev/interviews/fixtures';
import { memoryPort } from '@/app/dev/interviews/memoryPort';
import { SEARCH_REPLIES } from '../../fixtures/objectSearchReply';

const HREF = '/studies/study-dev-classroom/interviews';

/** The list over a study whose word search answers as the object did. */
function openOnObjectReplies() {
  const study = STUDIES.day60();
  const port = memoryPort(study, { person: ROLES.reader.me, role: 'read' });
  render(
    <InterviewsList
      frame={shellFor(study, 'reader', null).frame}
      href={HREF}
      port={{
        ...port,
        searchInterviews: async ({ words }) => SEARCH_REPLIES.find((searched) => searched.words === words)?.reply ?? { status: 'matches', matches: [] },
      }}
    />,
  );
}

async function said(words: string) {
  const form = screen.getByRole('search', { name: 'Search interviews' });
  fireEvent.change(within(form).getByRole('searchbox', { name: 'Search interviews' }), { target: { value: words } });
  fireEvent.click(within(form).getByRole('button', { name: 'Search' }));
  return screen.findAllByRole('link', { name: new RegExp(words) });
}

describe('the Interviews list on what the object replies to a search', () => {
  it('shows each excerpt as the object cut it, marks only the sides that were cut, and leads to the turn', async () => {
    openOnObjectReplies();
    await screen.findByRole('list', { name: 'Interviews' });

    const [asked, answered] = await said('let it go');
    // The whole of a short turn: nothing is marked as cut.
    expect(asked.textContent).toBe('t. 1When did you last let it go?');
    expect(asked).toHaveAttribute('href', `${HREF}/12#turn-1`);
    // A long answer cut between words on both sides.
    expect(answered.textContent).toBe(
      't. 2… marking had piled up for weeks, so in the end I decided to let it go and told the head of department the following morning that …',
    );
    expect(answered).toHaveAttribute('href', `${HREF}/12#turn-2`);
    // The speaker the object names decides the voice.
    expect(within(answered).getByText('let it go').closest('.font-serif')).not.toBeNull();
    expect(within(asked).getByText('let it go').closest('.font-serif')).toBeNull();

    // Writing without spaces, cut between characters.
    const [unspaced] = await said('放下');
    expect(unspaced.textContent).toBe(
      't. 1… 业已经堆了好几个星期，我每天晚上都在想到底该怎么办，后来我跟教研组长谈了一次，她说有些事情不必都自己扛着，于是我决定把它放下，第二天早上就告诉大家报告会晚几天交，说完以后我觉得轻松了很多，也终于能好好睡一觉了，虽然心里还是有一点点过意不去，但是 …',
    );
    expect(unspaced).toHaveAttribute('href', `${HREF}/14#turn-1`);
  });
});
