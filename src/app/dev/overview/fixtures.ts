// Synthetic studies for the development-only Overview page and the place's
// tests: one study on its first day, its tenth and its sixtieth, an upgraded
// study that is paused, and an imported-transcript study with no live links.
// Nothing here is a real study, person or participant. A build never includes
// this folder's page (next.config.js).

import type { Ending } from '@/lib/conversation/types';
import type { Person, ProjectRole } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Code, GuideItem, Protocol, StudyRevision } from '@/lib/protocol/types';
import type { InterviewListItem, InterviewReadingStatus, LinkListItem } from '@/lib/storage/methods';
import { defaultLinkLabel } from '@/lib/storage/types';
import { DEFAULT_CLAUDE_MODEL } from '@/types';
import type { MemoryStudyStart } from './memoryStudy';

export const FIXTURES = ['day1', 'day10', 'day60', 'paused', 'imported'] as const;
export type Fixture = (typeof FIXTURES)[number];

export const ROLES = ['owner', 'editor', 'reader'] as const;
export type FixtureRole = (typeof ROLES)[number];
export const PROJECT_ROLE: Record<FixtureRole, ProjectRole> = { owner: 'owner', editor: 'write', reader: 'read' };

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const STUDY_ID = 'study-classroom';
const PROJECT_ID = 'project-teachers';

const ANA: Person = { id: 'person-ana', email: 'a.silva@uni.example', name: 'Ana Silva', installationOwner: true };
const BEN: Person = { id: 'person-ben', email: 'b.okafor@uni.example', name: 'Ben Okafor', installationOwner: false };
const DANA: Person = { id: 'person-dana', email: 'd.reyes@uni.example', name: 'Dana Reyes', installationOwner: false };
export const PERSON: Record<FixtureRole, Person> = { owner: ANA, editor: BEN, reader: DANA };

/** The frame as the shell hands it to the place, but for the role. */
export const FRAME = {
  studyId: STUDY_ID,
  studyName: 'Classroom AI, spring',
  project: { name: 'Teachers and AI', href: '#' },
  place: 'overview',
  heading: 'Overview',
} as const;

const CLASSROOM_GUIDE: GuideItem[] = [
  {
    id: 'guide-1',
    kind: 'question',
    text: 'How did you first come to use an AI tool in a lesson?',
    probes: ['What made that lesson feel like the right place to try it?'],
  },
  {
    id: 'guide-2',
    kind: 'question',
    text: 'Tell me about a lesson where it went differently from what you planned.',
    probes: [],
  },
  {
    id: 'guide-3',
    kind: 'aspect',
    text: 'Who teachers consult before bringing a tool into class',
    probes: [],
  },
];

const CLASSROOM_CODES: Code[] = [
  { id: 'code-prep', label: 'Lesson preparation', definition: 'Planning or adapting material before class.', addedBy: ANA.id },
  { id: 'code-judgment', label: 'Teacher judgment', definition: 'Checking or overruling model output.', addedBy: ANA.id },
  { id: 'code-peers', label: 'Department norms', definition: 'Informal rules shared with colleagues.', addedBy: BEN.id },
];

function protocol(
  unfinished: Protocol['unfinished'],
  options: {
    languages?: Protocol['languages'];
    description?: string;
    topicAreas?: string[];
    guide?: GuideItem[];
    codebook?: Code[];
  } = {},
): Protocol {
  const base = startingProtocol({
    name: FRAME.studyName,
    researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
    languages: options.languages ?? ['en', 'fr'],
    model: { provider: 'claude', model: DEFAULT_CLAUDE_MODEL },
    readingLanguage: 'en',
  });
  return {
    ...base,
    description: options.description ?? '',
    topicAreas: options.topicAreas ?? [],
    guide: options.guide ?? [],
    unfinished,
    reading: {
      ...base.reading,
      codebook: options.codebook ?? [],
    },
  };
}

function version(
  revision: number,
  createdAt: number,
  by: Person | 'upgrade',
  unfinished: Protocol['unfinished'],
  options?: Parameters<typeof protocol>[1],
): StudyRevision {
  return {
    studyId: STUDY_ID,
    revision,
    createdAt,
    createdBy: by === 'upgrade' ? 'upgrade' : { by: by.id },
    protocol: protocol(unfinished, options),
  };
}

/** A link and the kept interviews that came through it. */
function link(id: string, label: string, interviewsCount: number, createdAt: number, expiresAt: number | null, revokedAt: number | null = null): LinkListItem {
  return { id, studyId: STUDY_ID, label, createdAt, expiresAt, revokedAt, interviews: interviewsCount };
}

/** Kept interviews numbered from `first`, the last one ending at `lastAt`, a few hours apart, newest last. */
function interviews(
  first: number,
  endings: (Ending | null)[],
  lastAt: number,
  apart: number,
  statusFor?: (number: number) => InterviewReadingStatus,
): InterviewListItem[] {
  return endings.map((how, index) => {
    const number = first + index;
    const at = lastAt - (endings.length - 1 - index) * apart;
    return {
      id: `session-${STUDY_ID}-${number}`,
      studyId: STUDY_ID,
      number,
      ended: how ? { sessionDigest: `digest-${number}`, how, at } : null,
      completedAt: at,
      ...(statusFor ? { readingStatus: statusFor(number) } : {}),
    };
  });
}

function importedInterviews(
  count: number,
  lastAt: number,
  apart: number,
  statusFor: (number: number) => InterviewReadingStatus,
): InterviewListItem[] {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const at = lastAt - (count - 1 - index) * apart;
    return {
      id: `imported-${STUDY_ID}-${number}`,
      studyId: STUDY_ID,
      number,
      ended: null,
      imported: {
        at,
        by: ANA.id,
        conductedAt: at - DAY,
        sourceLabel: `Teacher interview ${number}`,
      },
      completedAt: at,
      readingStatus: statusFor(number),
    };
  });
}

/** `count` endings, complete unless its position is named in `others`. */
function endings(count: number, others: Record<number, Ending>): Ending[] {
  return Array.from({ length: count }, (_, index) => others[index + 1] ?? (index % 4 === 1 ? 'finished' : 'concluded'));
}

export interface StudyMemo { author: string; at: number; text: string }

export interface FixtureStudy {
  start: MemoryStudyStart;
  memos: StudyMemo[];
}

/** The study as it stands on that day; `now` is the moment the page is opened. */
export function fixtureStudy(fixture: Fixture, now: number): FixtureStudy {
  const base = { studyId: STUDY_ID, projectId: PROJECT_ID, people: [ANA, BEN, DANA], now: () => now };
  switch (fixture) {
    case 'day1':
      return {
        start: {
          ...base,
          collecting: 'open',
          revisions: [version(1, now - 3 * HOUR, ANA, 'discard')],
          links: [],
          interviews: [],
          sessions: [],
        },
        memos: [],
      };
    case 'day10': {
      const rich = {
        description: 'Semi-structured conversations with secondary English and science teachers across four state schools.',
        topicAreas: ['Lesson planning', 'Classroom boundaries', 'Department norms'],
        guide: CLASSROOM_GUIDE,
        codebook: CLASSROOM_CODES,
      };
      return {
        start: {
          ...base,
          collecting: 'open',
          revisions: [
            version(4, now - 8 * DAY, ANA, 'keep', rich),
            version(5, now - 3 * DAY, ANA, 'discard', rich),
          ],
          links: [
            link('link-pilot', 'Pilot', 10, now - 20 * DAY, now - 13 * DAY),
            link('link-panel-a', 'Panel A', 31, now - 12 * DAY, null),
          ],
          interviews: interviews(
            1,
            endings(41, { 9: 'lapsed', 17: 'lapsed', 26: 'link-revoked', 38: 'lapsed' }),
            now - 2 * HOUR,
            9 * HOUR,
            (n) => (n <= 36 ? 'ready' : n === 37 ? 'running' : 'none'),
          ),
          sessions: [
            { revision: 5, linkId: 'link-panel-a' },
            { revision: 5, linkId: 'link-panel-a' },
            { revision: 4, linkId: 'link-panel-a' },
          ],
        },
        memos: [
          { author: BEN.name!, at: now - 2 * DAY, text: 'Over to you for coding 13 to 20. I’ve done 1 to 12.' },
          { author: ANA.name!, at: now - 6 * DAY, text: 'The French consent page now says 45 minutes; version 5.' },
        ],
      };
    }
    case 'day60': {
      const rich = {
        description: 'End-of-term corpus across four state schools.',
        topicAreas: ['Lesson planning', 'Classroom boundaries', 'Department norms'],
        guide: CLASSROOM_GUIDE,
        codebook: CLASSROOM_CODES,
      };
      return {
        start: {
          ...base,
          collecting: 'open',
          revisions: [version(7, now - 31 * DAY, BEN, 'keep', rich)],
          links: [
            link('link-pilot', 'Pilot', 10, now - 70 * DAY, now - 63 * DAY),
            link('link-panel-a', 'Panel A', 31, now - 62 * DAY, null, now - 20 * DAY),
            link('link-panel-b', 'Panel B', 8, now - 40 * DAY, now + 12 * DAY),
            link('link-union', 'Union newsletter', 3, now - 18 * DAY, null),
          ],
          interviews: interviews(
            1,
            endings(52, { 9: 'lapsed', 17: 'lapsed', 26: 'link-revoked', 38: 'lapsed', 44: 'ended-by-researcher', 51: 'lapsed' }),
            now - 4 * DAY,
            26 * HOUR,
            () => 'ready',
          ),
          sessions: [],
        },
        memos: [
          { author: ANA.name!, at: now - 5 * DAY, text: 'Two more from the union newsletter and we stop. Draft of the findings section is in the shared folder.' },
          { author: BEN.name!, at: now - 19 * DAY, text: 'Panel A is revoked: the school asked us to close it after term ended.' },
        ],
      };
    }
    case 'paused':
      return {
        start: {
          ...base,
          collecting: 'paused',
          revisions: [version(3, now - 6 * DAY, 'upgrade', 'discard', { guide: CLASSROOM_GUIDE, codebook: CLASSROOM_CODES })],
          links: [link('link-first', defaultLinkLabel(now - 47 * DAY), 23, now - 47 * DAY, null)],
          interviews: [
            ...interviews(1, Array.from({ length: 9 }, () => null), now - 9 * DAY, 3 * DAY, () => 'ready'),
            ...interviews(10, endings(14, {}), now - 1 * DAY, 8 * HOUR, (n) => (n <= 20 ? 'ready' : 'none')),
          ],
          sessions: [{ revision: 3, linkId: 'link-first' }],
        },
        memos: [
          { author: ANA.name!, at: now - 1 * DAY, text: 'Paused while the ethics amendment for the follow-up questions is with the board.' },
        ],
      };
    case 'imported':
      return {
        start: {
          ...base,
          collecting: 'paused',
          revisions: [
            version(1, now - 2 * DAY, ANA, 'discard', {
              languages: ['en'],
              description: 'Field interviews recorded in person and uploaded as transcripts.',
              topicAreas: ['Lesson planning', 'Teacher judgment'],
              guide: CLASSROOM_GUIDE,
              codebook: CLASSROOM_CODES.slice(0, 2),
            }),
          ],
          links: [],
          interviews: importedInterviews(8, now - 3 * HOUR, 6 * HOUR, (n) => (n <= 5 ? 'ready' : 'none')),
          sessions: [],
        },
        memos: [],
      };
  }
}
