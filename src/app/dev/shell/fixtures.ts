// A synthetic installation for the development-only shell page and the shell's
// tests: people, projects and studies held in this page's memory. Each study
// is kept by the places' own stand-ins (the Protocol place's memoryPort, the
// Overview's memoryStudy, the Interviews place's memoryPort) over one list of
// versions and one list of interviews, so what one place saves the others and
// the frame show. The interviews are the Interviews place's own fixtures. Nothing here is a real study, person or
// participant. Imported by page.dev.tsx, which is a route under `next dev`
// alone (next.config.js), so a build never includes it.

import { nextGround, studyGround } from '@/lib/protocol/ground';
import {
  applyAnalysisProtocol,
  canonicalAnalysisProtocolJson,
  extractAnalysisProtocol,
} from '@/lib/protocol/slices';
import { validateProtocol } from '@/lib/protocol/validate';
import { STUDIES as INTERVIEWS } from '@/app/dev/interviews/fixtures';
import { memoryPort as interviewsPort, type MemoryStudy as InterviewRecords } from '@/app/dev/interviews/memoryPort';
import { memoryStudy, type MemoryStudy as OverviewStudy } from '@/app/dev/overview/memoryStudy';
import type { InterviewsPort } from '@/components/interviews/port';
import { memoryPort, type MemoryStudy, type StudyHolder } from '@/components/protocol/memoryPort';
import type { RequestPracticeTurn } from '@/components/protocol/practiceApi';
import type { MeReply } from '@/components/shell/port';
import { UNSERVED_INSTALLATION_PORT } from '@/components/installation/port';
import { UNSERVED_PEOPLE_PORT } from '@/components/people/port';
import type { ResearcherPorts } from '@/components/shell/ports';
import { UNSERVED_ANALYSIS_PORT } from '@/components/studyAnalysis/port';
import type { Person, ProjectRole } from '@/lib/people/types';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import { DEFAULT_CLAUDE_MODEL } from '@/types';
import type { Collecting, ProjectView, StudySummary } from '@/lib/storage/methods';

export const FIXTURES = ['none', 'one', 'three', 'empty', 'stranger', 'signed-out'] as const;
export type Fixture = (typeof FIXTURES)[number];
/** In `one` and `empty`, the signed-in person's role in the project. */
export const ROLES = ['owner', 'editor', 'reader'] as const;
export type As = (typeof ROLES)[number];

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 15, 20);

const person = (id: string, name: string, email: string, installationOwner = false): Person => ({ id, name, email, installationOwner });
export const ANA = person('person-ana', 'Ana Silva', 'ana.silva@uni.example');
export const BEN = person('person-ben', 'Ben Okafor', 'ben.okafor@uni.example');
export const CHEN = person('person-chen', 'Chen Wei', 'chen.wei@uni.example');
export const DANA_EMAIL = 'dana@uni.example';

interface StoredStudy {
  id: string;
  projectId: string;
  /** The study's versions as the Protocol place's stand-in keeps them. */
  versions: StudyHolder;
  /** The same versions with the study's links, interviews and whether it takes participants. */
  overview: OverviewStudy;
  /** The interviews with their words, readings, passages and memos. */
  records: InterviewRecords;
  /** The Interviews place's stand-in as the signed-in person, made once: it numbers what that person adds. */
  interviews?: InterviewsPort;
}

interface StoredProject {
  id: string;
  name: string;
  createdAt: number;
  members: { person: Person; role: ProjectRole }[];
}

interface Installation {
  me: MeReply;
  projects: StoredProject[];
  studies: StoredStudy[];
}

function protocol(name: string, researchQuestion: string, questions: string[]): Protocol {
  const starting = startingProtocol({
    name,
    researchQuestion,
    languages: ['en'],
    model: { provider: 'claude', model: 'claude-haiku-5-5' },
    readingLanguage: 'en',
  });
  const [opening, ...closing] = starting.guide;
  return {
    ...starting,
    guide: [opening, ...questions.map((text, index) => ({ id: `q${index + 1}`, kind: 'question' as const, text, probes: [] })), ...closing],
  };
}

/** A study in memory. `revisions` is the one list both stand-ins read; a save replaces its contents. */
function stored(
  id: string,
  projectId: string,
  revisions: StudyRevision[],
  facts: { collecting: Collecting; inProgress: number },
  records: InterviewRecords
): StoredStudy {
  const people = [ANA, BEN, CHEN];
  records.studyId = id;
  records.revision = revisions.length;
  for (const { item } of records.interviews) item.studyId = id;
  for (const memo of records.memos) memo.studyId = id;
  const kept = records.interviews.map(({ item }) => item);
  let held: MemoryStudy = { studyId: id, projectId, revisions, people };
  const versions: StudyHolder = {
    get: () => held,
    set(next) {
      revisions.splice(0, revisions.length, ...next.revisions);
      held = { ...next, revisions };
    },
  };
  const link = { id: `${id}-panel-a`, studyId: id, label: 'Panel A', createdAt: NOW - 20 * DAY, expiresAt: null, revokedAt: null, interviews: kept.length };
  const overview = memoryStudy({
    studyId: id,
    projectId,
    collecting: facts.collecting,
    revisions,
    people,
    links: kept.length + facts.inProgress > 0 ? [link] : [],
    interviews: kept,
    sessions: Array.from({ length: facts.inProgress }, () => ({ revision: revisions.length, linkId: link.id })),
    now: () => NOW,
  });
  return { id, projectId, versions, overview, records };
}

/** A study with `version` versions, the latest saved `daysAgo` days ago, each a week after the one before. */
function study(
  id: string,
  projectId: string,
  by: Person,
  facts: { collecting: Collecting; inProgress: number; version: number; daysAgo: number },
  words: Protocol,
  records: InterviewRecords
): StoredStudy {
  // The study's codes are the ones its interviews' passages carry.
  const protocol = { ...words, reading: { ...words.reading, codebook: structuredClone(records.codebook) } };
  const revisions = Array.from({ length: facts.version }, (_, index): StudyRevision => ({
    studyId: id,
    revision: index + 1,
    createdAt: NOW - (facts.daysAgo + (facts.version - 1 - index) * 7) * DAY,
    createdBy: { by: by.id },
    protocol,
  }));
  return stored(id, projectId, revisions, facts, records);
}

/** The Interviews place's sixty-day study, with the memos its people left on the study itself. */
function classroomRecords(): InterviewRecords {
  const records = INTERVIEWS.day60();
  const memo = (id: string, by: Person, daysAgo: number, text: string) =>
    ({ id, studyId: records.studyId, target: { kind: 'study' as const }, by: by.id, at: NOW - daysAgo * DAY, editedAt: null, text });
  records.memos.push(
    memo('memo-study-ana', ANA, 6, 'The consent page now says 45 minutes; version 5.'),
    memo('memo-study-ben', BEN, 2, 'Over to you for coding 13 to 20. I’ve done 1 to 12.')
  );
  return records;
}

// The same id as the Overview, Protocol, Interviews and participant fixtures: one study, so one colour.
const CLASSROOM = (projectId: string, by: Person) =>
  study(
    'study-classroom',
    projectId,
    by,
    { collecting: 'open', inProgress: 3, version: 5, daysAgo: 3 },
    protocol('Classroom AI, spring', 'How do secondary teachers decide when an AI tool has a place in a lesson?', [
      'How did you first come to use an AI tool in a lesson?',
      'Tell me about a lesson where it went differently from what you planned.',
      'Who do you talk to when you are deciding whether to use it?',
    ]),
    classroomRecords()
  );

const ROLE_OF: Record<As, ProjectRole> = { owner: 'owner', editor: 'write', reader: 'read' };

/** One project around the signed-in person: they own it, or Ben does and they can edit or read. */
function oneProject(me: Person, as: As): StoredProject {
  const owner = as === 'owner' ? me : BEN;
  return {
    id: 'teachers-and-ai',
    name: 'Teachers and AI',
    createdAt: NOW - 70 * DAY,
    members: as === 'owner' ? [{ person: me, role: 'owner' }] : [{ person: owner, role: 'owner' }, { person: me, role: ROLE_OF[as] }],
  };
}

/** The person as `whoAmI` answers: with their role in each project they are in. */
function signedInAs(me: Person, projects: StoredProject[]): MeReply {
  const memberships = projects.flatMap((project) =>
    project.members.filter((member) => member.person.id === me.id).map((member) => ({ projectId: project.id, personId: me.id, role: member.role }))
  );
  return { status: 'person', person: me, memberships };
}

function installation(fixture: Fixture, as: As): Installation {
  switch (fixture) {
    case 'signed-out':
      return { me: { status: 'signed-out' }, projects: [], studies: [] };
    case 'stranger':
      return { me: { status: 'unknown', email: DANA_EMAIL }, projects: [], studies: [] };
    case 'none': {
      const me = { ...ANA, installationOwner: true };
      return { me: signedInAs(me, []), projects: [], studies: [] };
    }
    case 'empty': {
      const me = { ...ANA, installationOwner: as === 'owner' };
      const projects = [oneProject(me, as)];
      return { me: signedInAs(me, projects), projects, studies: [] };
    }
    case 'one': {
      const me = { ...ANA, installationOwner: as === 'owner' };
      const project = oneProject(me, as);
      return { me: signedInAs(me, [project]), projects: [project], studies: [CLASSROOM(project.id, project.members[0].person)] };
    }
    case 'three': {
      const projects: StoredProject[] = [
        { id: 'teachers-and-ai', name: 'Teachers and AI', createdAt: NOW - 70 * DAY, members: [{ person: ANA, role: 'owner' }, { person: BEN, role: 'write' }] },
        { id: 'doctoral-supervision', name: 'Doctoral supervision', createdAt: NOW - 40 * DAY, members: [{ person: BEN, role: 'owner' }, { person: ANA, role: 'write' }] },
        { id: 'night-shift-nursing', name: 'Night-shift nursing', createdAt: NOW - 200 * DAY, members: [{ person: CHEN, role: 'owner' }, { person: ANA, role: 'read' }] },
      ];
      return {
        me: signedInAs(ANA, projects),
        projects,
        studies: [
          CLASSROOM('teachers-and-ai', ANA),
          study(
            'marking-pilot',
            'teachers-and-ai',
            BEN,
            { collecting: 'paused', inProgress: 0, version: 2, daysAgo: 60 },
            protocol('Pilot: marking with AI', 'What do teachers check before they trust an AI tool’s marking?', [
              'Tell me about the last piece of work you marked with help from an AI tool.',
            ]),
            INTERVIEWS.day10()
          ),
          study(
            'supervision-year-one',
            'doctoral-supervision',
            BEN,
            { collecting: 'open', inProgress: 0, version: 1, daysAgo: 1 },
            protocol('Supervision meetings, year one', 'What do first-year doctoral students take away from a supervision meeting?', [
              'Think of your most recent supervision meeting. What did you do in the hour after it?',
            ]),
            INTERVIEWS.day1()
          ),
          study(
            'ward-handover',
            'night-shift-nursing',
            CHEN,
            { collecting: 'paused', inProgress: 0, version: 4, daysAgo: 120 },
            protocol('Handover on the ward', 'What gets said, and what gets left out, when a night shift hands over?', [
              'Walk me through the last handover you gave at the end of a night shift.',
            ]),
            INTERVIEWS.day1()
          ),
        ],
      };
    }
  }
}

const INTERVIEW_METHODS = [
  'listInterviews', 'searchInterviews', 'readInterview', 'deleteInterview', 'listReadings', 'requestReading',
  'addPassage', 'setDecision', 'listMemos', 'addMemo', 'editMemo', 'deleteMemo',
] as const;

/** A scripted interviewer for "Try it", with no model: it asks the guide's questions in order. */
const scriptedTurn: RequestPracticeTurn = async ({ protocol: words, turns }) => {
  const asked = turns.filter((turn) => turn.role === 'interviewer').length;
  const prompts = [
    'Thank you for taking part. To begin, could you tell me a little about your work?',
    ...words.guide.flatMap((item) => (item.kind === 'question' || item.kind === 'aspect' ? [item.text] : [])),
  ];
  return {
    status: 'reply',
    reply: { text: prompts[asked] ?? 'Thank you, that is everything I wanted to ask.', covered: [], revisit: [], profile: [], concludes: asked >= prompts.length },
  };
};

/**
 * The fixture's installation behind the researcher's ports. It answers as the
 * object does: a project the person is not in is `not-found`, a reader cannot
 * save, and only an installation owner creates a project.
 */
export function fixturePorts(fixture: Fixture, as: As = 'owner'): ResearcherPorts {
  const { me, projects, studies } = installation(fixture, as);
  const signedIn = me.status === 'person' ? me.person : null;
  const notFound = { status: 'not-found' } as const;

  // Each thing a person adds is a second after the last, from the fixtures' own moment.
  let added = 0;
  const later = () => NOW + (added += 1) * 1000;

  const roleIn = (project: StoredProject) => project.members.find((member) => member.person.id === signedIn?.id)?.role ?? null;
  const view = (project: StoredProject): ProjectView => ({
    id: project.id,
    name: project.name,
    owner: project.members.find((member) => member.role === 'owner')?.person ?? null,
    role: roleIn(project),
    createdAt: project.createdAt,
    updatedAt: project.createdAt,
  });
  const visible = () => projects.filter((project) => signedIn?.installationOwner || roleIn(project) !== null);
  /** A saved study in a project the person is in, with their role there and the stand-ins as that person. */
  const readable = (studyId: string) => {
    const found = studies.find((candidate) => candidate.id === studyId && candidate.versions.get().revisions.length > 0);
    const project = found && projects.find((candidate) => candidate.id === found.projectId);
    const role = project ? roleIn(project) : null;
    if (!found || !signedIn || role === null) return null;
    found.interviews ??= interviewsPort(found.records, { person: signedIn, role }, later);
    return { found, role, overview: found.overview.port(role), protocol: memoryPort(found.versions, signedIn.id), interviews: found.interviews };
  };
  // Some methods name an interview, a memo or a link and no study: they are answered by the study read last, the one on screen.
  let shown: string | null = null;
  const onScreen = () => (shown === null ? null : readable(shown));
  const readStudy = async ({ studyId }: { studyId: string }) => {
    shown = studyId;
    return readable(studyId)?.found.overview.found() ?? notFound;
  };
  const forwarded = Object.fromEntries(INTERVIEW_METHODS.map((method) => [method, async (input: never) => {
    const port = onScreen()?.interviews;
    return port ? (port[method] as (input: never) => Promise<unknown>)(input) : notFound;
  }])) as Pick<InterviewsPort, (typeof INTERVIEW_METHODS)[number]>;
  const summary = async (study: StoredStudy): Promise<StudySummary> => {
    const overview = study.overview.port('owner');
    const [counted, listed] = await Promise.all([
      overview.countInProgress({ studyId: study.id }),
      overview.listInterviews({ studyId: study.id }),
    ]);
    if (counted.status !== 'counted' || listed.status !== 'interviews') throw new Error(`the fixture study ${study.id} did not answer`);
    const read = study.overview.found();
    return { ...read.study, name: read.current.protocol.name, ground: studyGround(read.study.id, read.current.protocol.ground), interviews: listed.interviews.length, inProgress: counted.open };
  };

  const listProjects: ResearcherPorts['shell']['listProjects'] = async () =>
    me.status === 'signed-out' ? me : { status: 'projects', projects: visible().map(view) };

  const saveRevision: ResearcherPorts['protocol']['saveRevision'] = async (input) => {
    const saved = readable(input.studyId);
    if (saved) return saved.role === 'read' ? { status: 'forbidden' } : saved.protocol.saveRevision(input);
    // A study's first save puts it in the project it names.
    const project = 'projectId' in input ? projects.find((candidate) => candidate.id === input.projectId) : undefined;
    const role = project ? roleIn(project) : null;
    if (!signedIn || !project || role === null || input.expectedRevision !== 0) return notFound;
    if (role === 'read') return { status: 'forbidden' };
    const created = studies.find((candidate) => candidate.id === input.studyId)
      ?? stored(input.studyId, project.id, [], { collecting: 'open', inProgress: 0 }, INTERVIEWS.day1());
    if (!studies.includes(created)) studies.push(created);
    return memoryPort(created.versions, signedIn.id).saveRevision(input);
  };

  // A code added while reading an interview or in Analysis is a new version of the study, with the code in its codebook.
  const addCode: ResearcherPorts['interviews']['addCode'] = async (input) => {
    const read = readable(input.studyId) ?? onScreen();
    if (!read || !signedIn) return notFound;
    const held = read.found.versions.get();
    const last = held.revisions[held.revisions.length - 1];
    read.found.records.revision = last.revision;
    const reply = await read.interviews.addCode(input);
    if (reply.status !== 'added') return reply;
    const codebook = [...last.protocol.reading.codebook, reply.code];
    const next = { ...last, revision: reply.revision, createdAt: NOW, createdBy: { by: signedIn.id }, protocol: { ...last.protocol, reading: { ...last.protocol.reading, codebook } } };
    read.found.versions.set({ ...held, revisions: [...held.revisions, next] });
    return reply;
  };

  const interviews: ResearcherPorts['interviews'] = {
    ...forwarded,
    importInterview: async (input) => readable(input.studyId)?.interviews.importInterview(input) ?? notFound,
    addCode,
  };

  return {
    shell: {
      whoAmI: async () => me,
      listProjects,
      readStudy: async (input) => (me.status === 'signed-out' ? me : readStudy(input)),
    },
    studies: {
      listProjects,
      async listStudies({ projectId }) {
        if (me.status === 'signed-out') return me;
        const project = projects.find((candidate) => candidate.id === projectId);
        if (!project || roleIn(project) === null) return notFound;
        const saved = studies.filter((candidate) => candidate.projectId === projectId && candidate.versions.get().revisions.length > 0);
        return { status: 'studies', studies: await Promise.all(saved.map(summary)) };
      },
      async createProject({ name }) {
        if (me.status === 'signed-out') return me;
        if (!signedIn?.installationOwner) return { status: 'forbidden' };
        const project: StoredProject = { id: `project-${projects.length + 1}`, name, createdAt: Date.now(), members: [{ person: signedIn, role: 'owner' }] };
        projects.push(project);
        return { status: 'created', project: view(project) };
      },
      async createStudy(input) {
        if (me.status === 'signed-out') return me;
        const project = projects.find((candidate) => candidate.id === input.projectId);
        const role = project ? roleIn(project) : null;
        if (!signedIn || !project || role === null) return notFound;
        if (role === 'read') return { status: 'forbidden' };
        const trimmedName = input.name.trim();
        if (!trimmedName) return { status: 'invalid' };
        const existing = studies.find((candidate) => candidate.id === input.studyId && candidate.versions.get().revisions.length > 0);
        if (existing) {
          if (existing.projectId !== project.id) return notFound;
          const found = existing.overview.found();
          return { status: 'stale', current: found.current, people: found.people };
        }
        const taken = studies
          .filter((candidate) => candidate.projectId === project.id && candidate.versions.get().revisions.length > 0)
          .map((candidate) => studyGround(candidate.id, candidate.overview.found().current.protocol.ground));
        const base = startingProtocol({
          name: trimmedName,
          researchQuestion: input.researchQuestion ?? '',
          languages: ['en'],
          model: { provider: 'claude', model: DEFAULT_CLAUDE_MODEL },
          readingLanguage: 'en',
        });
        const validated = validateProtocol({
          ...base,
          ground: input.ground ?? nextGround(taken),
          description: input.description ?? '',
        });
        if (!validated.ok) return { status: 'invalid' };
        const rev1: StudyRevision = {
          studyId: input.studyId,
          revision: 1,
          createdAt: later(),
          createdBy: { by: signedIn.id },
          protocol: validated.protocol,
        };
        const created = stored(
          input.studyId,
          project.id,
          [rev1],
          { collecting: input.collecting ?? 'paused', inProgress: 0 },
          INTERVIEWS.day1(),
        );
        const existingIndex = studies.findIndex((candidate) => candidate.id === input.studyId);
        if (existingIndex >= 0) studies.splice(existingIndex, 1, created);
        else studies.push(created);
        return { status: 'created', studyId: input.studyId, revision: 1 };
      },
    },
    people: UNSERVED_PEOPLE_PORT,
    installation: UNSERVED_INSTALLATION_PORT,
    overview: {
      countInProgress: async (input) => readable(input.studyId)?.overview.countInProgress(input) ?? notFound,
      listInterviews: async (input) => readable(input.studyId)?.overview.listInterviews(input) ?? notFound,
      listLinks: async (input) => readable(input.studyId)?.overview.listLinks(input) ?? notFound,
      listCrossCaseReadings: async (input) => readable(input.studyId)?.overview.listCrossCaseReadings(input) ?? notFound,
      setCollecting: async (input) => readable(input.studyId)?.overview.setCollecting(input) ?? notFound,
      saveStudyFraming: async (input) => readable(input.studyId)?.overview.saveStudyFraming(input) ?? notFound,
      endInProgress: async (input) => readable(input.studyId)?.overview.endInProgress(input) ?? notFound,
      createLink: async (input) => readable(input.studyId)?.overview.createLink(input) ?? notFound,
      revokeLink: async (input) => onScreen()?.overview.revokeLink(input) ?? notFound,
    },
    protocol: {
      saveRevision,
      saveInterviewProtocol: async (input) => {
        const saved = readable(input.studyId);
        if (!saved) return notFound;
        return saved.role === 'read' ? { status: 'forbidden' } : saved.protocol.saveInterviewProtocol(input);
      },
      saveStudyFraming: async (input) => {
        const saved = readable(input.studyId);
        if (!saved) return notFound;
        return saved.role === 'read' ? { status: 'forbidden' } : saved.protocol.saveStudyFraming(input);
      },
      readStudy,
      listRevisions: async (input) => readable(input.studyId)?.protocol.listRevisions(input) ?? notFound,
      readRevision: async (input) => readable(input.studyId)?.protocol.readRevision(input) ?? notFound,
    },
    interviews,
    analysis: {
      ...UNSERVED_ANALYSIS_PORT,
      listInterviews: async (input) => readable(input.studyId)?.interviews.listInterviews(input) ?? notFound,
      readInterview: async (input) => readable(input.studyId)?.interviews.readInterview(input) ?? notFound,
      listReadings: interviews.listReadings,
      requestReading: interviews.requestReading,
      listCrossCaseReadings: async (input) =>
        readable(input.studyId) ? { status: 'cross-case-readings', readings: [], decisions: [], people: [] } : notFound,
      requestCrossCase: async (input) => {
        const saved = readable(input.studyId);
        if (!saved) return notFound;
        return saved.role === 'read' ? { status: 'forbidden' } : { status: 'empty' };
      },
      addCode,
      setDecision: interviews.setDecision,
      saveRevision,
      saveAnalysisProtocol: async (input) => {
        const saved = readable(input.studyId);
        if (!saved || !signedIn) return notFound;
        if (saved.role === 'read') return { status: 'forbidden' };
        const baseJson = canonicalAnalysisProtocolJson(input.base);
        const submittedJson = canonicalAnalysisProtocolJson(input.analysis);
        if (baseJson === null || submittedJson === null) return { status: 'invalid' };
        const held = saved.found.versions.get();
        const latest = held.revisions[held.revisions.length - 1];
        const validated = validateProtocol(applyAnalysisProtocol(latest.protocol, input.analysis));
        if (!validated.ok) return { status: 'invalid' };
        if (canonicalAnalysisProtocolJson(extractAnalysisProtocol(latest.protocol)) !== baseJson) {
          return { status: 'stale', current: latest, people: held.people };
        }
        const next: StudyRevision = {
          studyId: input.studyId,
          revision: latest.revision + 1,
          createdAt: later(),
          createdBy: { by: signedIn.id },
          protocol: validated.protocol,
        };
        saved.found.versions.set({ ...held, revisions: [...held.revisions, next] });
        saved.found.records.codebook = structuredClone(validated.protocol.reading.codebook);
        return { status: 'saved', revision: next.revision, current: next, people: held.people };
      },
      readStudy,
      listRevisions: async (input) => readable(input.studyId)?.protocol.listRevisions(input) ?? notFound,
      readRevision: async (input) => readable(input.studyId)?.protocol.readRevision(input) ?? notFound,
      listMemos: async (input) => readable(input.studyId)?.interviews.listMemos(input) ?? notFound,
      addMemo: async (input) => readable(input.studyId)?.interviews.addMemo(input) ?? notFound,
      editMemo: interviews.editMemo,
      deleteMemo: interviews.deleteMemo,
      listQuestions: async (input) => (readable(input.studyId) ? { status: 'answers', answers: [] } : notFound),
    },
    files: {
      listRevisions: async (input) => readable(input.studyId)?.protocol.listRevisions(input) ?? notFound,
      readRevision: async (input) => readable(input.studyId)?.protocol.readRevision(input) ?? notFound,
      deleteStudy: async (input) => {
        const saved = readable(input.studyId);
        if (!saved) return notFound;
        if (saved.role !== 'owner') return { status: 'forbidden' };
        const index = studies.findIndex((candidate) => candidate.id === input.studyId);
        if (index >= 0) studies.splice(index, 1);
        return { status: 'deleted' };
      },
    },
    requestTurn: scriptedTurn,
  };
}
