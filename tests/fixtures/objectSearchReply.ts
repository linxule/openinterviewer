// What the object replies to a search of two interviews, word for word. The
// object's test holds these replies to the object; the Interviews list's test
// renders them. A change to how the object cuts an excerpt fails the first
// and, once the replies here are corrected, is read by the second.

import type { SearchInterviewsReply } from '../../src/lib/storage/methods';

type Said = { p: string } | { i: string };

/** The interviews searched, by number, each as its turns in order. */
export const SEARCHED_INTERVIEWS: { number: number; said: Said[] }[] = [
  {
    number: 12,
    said: [
      { i: 'When did you last let it go?' },
      { p: 'It was the end of term and the marking had piled up for weeks, so in the end I decided to let it go and told the head of department the following morning that the reports would be late.' },
    ],
  },
  {
    number: 14,
    said: [
      { p: '那个学期快结束的时候，要批改的作业已经堆了好几个星期，我每天晚上都在想到底该怎么办，后来我跟教研组长谈了一次，她说有些事情不必都自己扛着，于是我决定把它放下，第二天早上就告诉大家报告会晚几天交，说完以后我觉得轻松了很多，也终于能好好睡一觉了，虽然心里还是有一点点过意不去，但是没有人因此责怪我。' },
    ],
  },
];

type Matches = Extract<SearchInterviewsReply, { status: 'matches' }>;

/** The object's reply to each of two searches. */
export const SEARCH_REPLIES: { words: string; reply: Matches }[] = [
  {
    words: 'let it go',
    reply: {
      status: 'matches',
      matches: [
        {
          number: 12, turn: 1, role: 'interviewer', start: 18, end: 27,
          excerpt: {
            before: 'When did you last ',
            found: 'let it go',
            after: '?',
            cutBefore: false,
            cutAfter: false,
          },
        },
        {
          number: 12, turn: 2, role: 'participant', start: 90, end: 99,
          excerpt: {
            before: 'marking had piled up for weeks, so in the end I decided to ',
            found: 'let it go',
            after: ' and told the head of department the following morning that',
            cutBefore: true,
            cutAfter: true,
          },
        },
      ],
    },
  },
  {
    words: '放下',
    reply: {
      status: 'matches',
      matches: [
        {
          number: 14, turn: 1, role: 'participant', start: 76, end: 78,
          excerpt: {
            before: '业已经堆了好几个星期，我每天晚上都在想到底该怎么办，后来我跟教研组长谈了一次，她说有些事情不必都自己扛着，于是我决定把它',
            found: '放下',
            after: '，第二天早上就告诉大家报告会晚几天交，说完以后我觉得轻松了很多，也终于能好好睡一觉了，虽然心里还是有一点点过意不去，但是',
            cutBefore: true,
            cutAfter: true,
          },
        },
      ],
    },
  },
];
