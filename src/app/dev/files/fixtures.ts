// Synthetic study fixtures for the development-only `/dev/files` page and UI tests.

import type { DownloadHandler, FilesPort, StudyFound } from '@/components/files';
import { STUDY_STATE_WORDS, studyGround, type StudyFrameProps } from '@/components/ui';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { Person, ProjectRole } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import type { ProjectView, RevisionSummary } from '@/lib/storage/methods';

export const FIXTURES = ['day10', 'day60', 'day1'] as const;
export type FilesFixture = (typeof FIXTURES)[number];

export const ROLES = ['owner', 'editor', 'reader'] as const;
export type FixtureRole = (typeof ROLES)[number];
export const PROJECT_ROLE: Record<FixtureRole, ProjectRole> = {
  owner: 'owner',
  editor: 'write',
  reader: 'read',
};

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const STUDY_ID = 'study-classroom';
export const PROJECT_ID = 'project-teachers';

export const ANA: Person = {
  id: 'person-ana',
  email: 'a.silva@uni.example',
  name: 'Ana Silva',
  installationOwner: true,
};
export const BEN: Person = {
  id: 'person-ben',
  email: 'b.okafor@uni.example',
  name: 'Ben Okafor',
  installationOwner: false,
};
export const DANA: Person = {
  id: 'person-dana',
  email: 'd.reyes@uni.example',
  name: 'Dana Reyes',
  installationOwner: false,
};

export const PERSON: Record<FixtureRole, Person> = {
  owner: ANA,
  editor: BEN,
  reader: DANA,
};

function makeStudyProtocol(languages: [InterviewLanguage, ...InterviewLanguage[]], unfinished: Protocol['unfinished']): Protocol {
  const base = startingProtocol({
    name: 'Classroom AI, spring',
    researchQuestion: 'How do secondary teachers decide when an AI tool has a place in a lesson?',
    languages,
    model: { provider: 'claude', model: 'claude-haiku-5-5' },
    readingLanguage: 'en',
  });
  return {
    ...base,
    unfinished,
    reading: {
      ...base.reading,
      codebook: [
        { id: 'code-prep', label: 'Lesson preparation', definition: 'Drafting materials outside class time.', addedBy: ANA.id },
        { id: 'code-trust', label: 'Checking accuracy', definition: 'Verifying claims before students read them.', addedBy: BEN.id },
      ],
    },
  };
}

function makeRevision(
  revision: number,
  createdAt: number,
  by: Person | 'upgrade',
  languages: [InterviewLanguage, ...InterviewLanguage[]],
  unfinished: Protocol['unfinished'],
): StudyRevision {
  return {
    studyId: STUDY_ID,
    revision,
    createdAt,
    createdBy: by === 'upgrade' ? 'upgrade' : { by: by.id },
    protocol: makeStudyProtocol(languages, unfinished),
  };
}

export interface FilesFixtureBundle {
  frame: Omit<StudyFrameProps, 'actions' | 'children'>;
  found: StudyFound;
  project: ProjectView;
  port: FilesPort;
  download: DownloadHandler;
}

export function buildFilesFixture(fixture: FilesFixture, as: FixtureRole, now: number): FilesFixtureBundle {
  const role = PROJECT_ROLE[as];
  const people = [ANA, BEN, DANA];

  let revisionsAsc: Array<{ rev: StudyRevision; interviews: number; inProgress: number }>;
  if (fixture === 'day1') {
    revisionsAsc = [
      { rev: makeRevision(1, now - 3 * HOUR, ANA, ['en', 'fr'], 'discard'), interviews: 0, inProgress: 0 },
    ];
  } else if (fixture === 'day60') {
    revisionsAsc = [
      { rev: makeRevision(1, now - 65 * DAY, 'upgrade', ['en'], 'discard'), interviews: 9, inProgress: 0 },
      { rev: makeRevision(2, now - 48 * DAY, ANA, ['en', 'fr'], 'keep'), interviews: 24, inProgress: 0 },
      { rev: makeRevision(3, now - 19 * DAY, BEN, ['en', 'fr'], 'keep'), interviews: 19, inProgress: 0 },
    ];
  } else {
    revisionsAsc = [
      { rev: makeRevision(1, now - 22 * DAY, 'upgrade', ['en'], 'discard'), interviews: 10, inProgress: 0 },
      { rev: makeRevision(2, now - 9 * DAY, ANA, ['en', 'fr'], 'keep'), interviews: 14, inProgress: 1 },
      { rev: makeRevision(3, now - 3 * DAY, BEN, ['en', 'fr'], 'discard'), interviews: 17, inProgress: 2 },
    ];
  }

  const current = revisionsAsc[revisionsAsc.length - 1].rev;
  const byNumber = new Map(revisionsAsc.map((entry) => [entry.rev.revision, entry.rev]));
  const summariesDesc: RevisionSummary[] = [...revisionsAsc]
    .reverse()
    .map((entry) => ({
      revision: entry.rev.revision,
      createdAt: entry.rev.createdAt,
      createdBy: entry.rev.createdBy,
      interviews: entry.interviews,
      inProgress: entry.inProgress,
    }));

  let isDeleted = false;

  const port: FilesPort = {
    async listRevisions() {
      if (isDeleted) return { status: 'not-found' };
      return { status: 'revisions', revisions: summariesDesc, people };
    },
    async readRevision({ revision }) {
      if (isDeleted) return { status: 'not-found' };
      const foundRev = byNumber.get(revision);
      return foundRev ? { status: 'found', revision: foundRev, people } : { status: 'not-found' };
    },
    async deleteStudy() {
      if (role !== 'owner') return { status: 'forbidden' };
      if (isDeleted) return { status: 'not-found' };
      isDeleted = true;
      return { status: 'deleted' };
    },
  };

  const download: DownloadHandler = async (target) => {
    if (isDeleted) return { status: 'not-found' };
    if (target.scope === 'project') {
      return {
        status: 'downloaded',
        filename: target.format === 'zip' ? 'teachers-and-ai-export.zip' : 'teachers-and-ai-transcripts.md',
      };
    }
    if (target.scope === 'consent') {
      return {
        status: 'downloaded',
        filename: `classroom-ai-spring-consent-v${target.version}-${target.language}.md`,
      };
    }
    const suffix = target.format === 'zip'
      ? 'export.zip'
      : target.format === 'transcripts'
        ? 'transcripts.md'
        : target.format === 'jsonl'
          ? 'interviews.jsonl'
          : target.format === 'json'
            ? 'export.json'
            : `${target.format.replace('-csv', '')}.csv`;
    return { status: 'downloaded', filename: `classroom-ai-spring-${suffix}` };
  };

  const project: ProjectView = {
    id: PROJECT_ID,
    name: 'Teachers and AI',
    owner: ANA,
    role,
    createdAt: now - 70 * DAY,
    updatedAt: current.createdAt,
  };

  const found: StudyFound = {
    status: 'found',
    study: {
      id: STUDY_ID,
      projectId: PROJECT_ID,
      revision: current.revision,
      collecting: 'open',
      createdAt: revisionsAsc[0].rev.createdAt,
      updatedAt: current.createdAt,
    },
    current,
    people,
  };

  const frame: Omit<StudyFrameProps, 'actions' | 'children'> = {
    studyId: STUDY_ID,
    studyName: current.protocol.name,
    ground: studyGround(STUDY_ID, current.protocol.ground),
    project: { name: project.name, href: `/projects/${project.id}` },
    place: 'files',
    heading: 'Files',
    role,
    state: STUDY_STATE_WORDS.open,
  };

  return { frame, found, project, port, download };
}
