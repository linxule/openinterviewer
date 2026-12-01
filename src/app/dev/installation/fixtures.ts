// Synthetic in-memory Installation fixtures for `/dev/installation` and unit tests.

import { UNSERVED_FILES_PORT } from '@/components/files/port';
import type { InstallationPort } from '@/components/installation';
import { UNSERVED_PEOPLE_PORT } from '@/components/people/port';
import { UNSERVED_ANALYSIS_PORT } from '@/components/studyAnalysis/port';
import { requestPracticeTurn } from '@/components/protocol/practiceApi';
import type { MeReply } from '@/components/shell/port';
import type { ResearcherPorts } from '@/components/shell/ports';
import type { DeploymentConfigError } from '@/lib/deploymentConfig';
import type { Person } from '@/lib/people/types';
import { studyGround } from '@/lib/protocol/ground';
import { startingProtocol } from '@/lib/protocol/startingTexts';
import type { Protocol, StudyRevision } from '@/lib/protocol/types';
import type { ProjectView, StudySummary } from '@/lib/storage/methods';

export const INSTALLATION_FIXTURES = ['ready', 'not-ready', 'sample-loaded', 'non-owner'] as const;
export type InstallationFixture = (typeof INSTALLATION_FIXTURES)[number];

export const DEV_INSTALLATION_TEAM_DOMAIN = 'uni-research.cloudflareaccess.com';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 15, 20);
const EMAIL = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

export const ANA: Person = {
  id: 'person-ana',
  name: 'Ana Silva',
  email: 'ana.silva@uni.example',
  installationOwner: true,
};
export const ELENA: Person = {
  id: 'person-elena',
  name: 'Elena Rostova',
  email: 'elena.rostova@uni.example',
  installationOwner: true,
};
export const BEN: Person = {
  id: 'person-ben',
  name: 'Ben Okafor',
  email: 'ben.okafor@uni.example',
  installationOwner: false,
};

type MemoryStudy = {
  summary: StudySummary;
  current: StudyRevision;
};

const unserved = async () => ({ status: 'unavailable' as const });

export function createInstallationMemoryFixture(
  fixture: InstallationFixture = 'ready',
): {
  shellPorts: ResearcherPorts;
  installationPort: InstallationPort;
  copiedStudies: StudyRevision[];
} {
  const isNonOwner = fixture === 'non-owner';
  const signedInPerson: Person = isNonOwner ? { ...BEN } : { ...ANA };

  const owners: Person[] = [{ ...ANA }, { ...ELENA }];
  let sampleLoaded = fixture === 'sample-loaded';

  const projects: ProjectView[] = [
    {
      id: 'teachers-and-ai',
      name: 'Teachers and AI',
      owner: ANA,
      role: isNonOwner ? 'write' : 'owner',
      createdAt: NOW - 70 * DAY,
      updatedAt: NOW - 3 * DAY,
    },
    {
      id: 'doctoral-supervision',
      name: 'Doctoral supervision',
      owner: BEN,
      role: 'write',
      createdAt: NOW - 40 * DAY,
      updatedAt: NOW - 10 * DAY,
    },
  ];

  const classroomProtocol: Protocol = {
    ...startingProtocol({
      name: 'Classroom AI, spring',
      researchQuestion: 'How do secondary teachers decide when an AI tool belongs in a lesson?',
      languages: ['en'],
      model: { provider: 'claude', model: 'claude-haiku-4-5' },
      readingLanguage: 'en',
    }),
    ground: 'cobalt',
    reading: {
      focus: 'Pay attention to concrete classroom episodes and moments of hesitation.',
      language: 'en',
      codebook: [
        { id: 'code-prep', label: 'Lesson preparation', definition: 'Planning tasks outside class time', addedBy: ANA.id },
      ],
    },
  };

  const storedStudies: MemoryStudy[] = [
    {
      summary: {
        id: 'study-classroom',
        projectId: 'teachers-and-ai',
        revision: 3,
        collecting: 'open',
        createdAt: NOW - 60 * DAY,
        updatedAt: NOW - 3 * DAY,
        name: 'Classroom AI, spring',
        ground: studyGround('study-classroom', classroomProtocol.ground),
        interviews: 41,
        inProgress: 3,
      },
      current: {
        studyId: 'study-classroom',
        revision: 3,
        createdAt: NOW - 3 * DAY,
        createdBy: { by: ANA.id },
        protocol: classroomProtocol,
      },
    },
  ];

  const copiedStudies: StudyRevision[] = [];

  const notReadyErrors: DeploymentConfigError[] = [
    'missing_cf_ai_gateway_token',
    'missing_ai_provider_key',
  ];

  const whoAmI = async (): Promise<MeReply> => ({
    status: 'person',
    person: {
      ...signedInPerson,
      installationOwner: owners.some((o) => o.email === signedInPerson.email),
    },
    memberships: projects.map((p) => ({
      projectId: p.id,
      personId: signedInPerson.id,
      role: p.role ?? 'write',
    })),
  });

  const requireInstallationOwner = () =>
    owners.some((o) => o.email === signedInPerson.email);

  const installationPort: InstallationPort = {
    async readReadiness() {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      return {
        status: 'readiness',
        release: '6.0.0',
        ready: fixture !== 'not-ready',
        errors: fixture === 'not-ready' ? notReadyErrors : [],
        providers: {
          anthropic: fixture !== 'not-ready',
          gemini: fixture !== 'not-ready',
          openai: false,
          openrouter: false,
          voiceTranscription: true,
        },
      };
    },
    async listInstallationOwners() {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      return {
        status: 'owners',
        owners: [...owners].sort((a, b) => a.email.localeCompare(b.email)),
      };
    },
    async setInstallationOwner({ email, value }) {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      const normalized = email.trim().toLowerCase();
      if (!EMAIL.test(normalized)) return { status: 'invalid' };
      if (value) {
        if (!owners.some((o) => o.email === normalized)) {
          owners.push({
            id: `person-owner-${owners.length + 1}`,
            email: normalized,
            name: null,
            installationOwner: true,
          });
        }
        return { status: 'saved' };
      }
      const index = owners.findIndex((o) => o.email === normalized);
      if (index < 0) return { status: 'saved' };
      if (owners.length === 1) return { status: 'last-owner' };
      owners.splice(index, 1);
      return { status: 'saved' };
    },
    async readSampleStatus() {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      return sampleLoaded
        ? {
            status: 'sample',
            loaded: true,
            projectId: 'sample-project-demo',
            studyId: 'demo-study-adaptive-self',
            studyName: 'The Adaptive Self: Professional Identity in the Age of AI',
          }
        : { status: 'sample', loaded: false };
    },
    async seedSampleStudy() {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      if (sampleLoaded) return { status: 'already-seeded' };
      sampleLoaded = true;
      return {
        status: 'seeded',
        projectId: 'sample-project-demo',
        studyId: 'demo-study-adaptive-self',
      };
    },
    async clearSampleStudy() {
      if (!requireInstallationOwner()) return { status: 'forbidden' };
      sampleLoaded = false;
      return { status: 'cleared' };
    },
    async listProjects() {
      return { status: 'projects', projects: [...projects] };
    },
    async listStudies({ projectId }) {
      return {
        status: 'studies',
        studies: storedStudies
          .filter((item) => item.summary.projectId === projectId)
          .map((item) => item.summary),
      };
    },
    async readStudy({ studyId }) {
      const found = storedStudies.find((item) => item.summary.id === studyId);
      if (!found) return { status: 'not-found' };
      return {
        status: 'found',
        study: {
          id: found.summary.id,
          projectId: found.summary.projectId,
          revision: found.summary.revision,
          collecting: found.summary.collecting,
          createdAt: found.summary.createdAt,
          updatedAt: found.summary.updatedAt,
        },
        current: structuredClone(found.current),
        people: [ANA],
      };
    },
    async saveRevision(input) {
      if (input.expectedRevision !== 0 || !('projectId' in input)) {
        return { status: 'invalid' };
      }
      const targetProject = projects.find((p) => p.id === input.projectId);
      if (!targetProject || (targetProject.role !== 'owner' && targetProject.role !== 'write')) {
        return { status: 'forbidden' };
      }
      const trimmedName = input.protocol.name.trim();
      if (!trimmedName) return { status: 'invalid' };
      const revision: StudyRevision = {
        studyId: input.studyId,
        revision: 1,
        createdAt: NOW + 1000,
        createdBy: { by: signedInPerson.id },
        protocol: structuredClone(input.protocol),
      };
      copiedStudies.push(revision);
      storedStudies.push({
        summary: {
          id: input.studyId,
          projectId: input.projectId,
          revision: 1,
          collecting: 'open',
          createdAt: NOW + 1000,
          updatedAt: NOW + 1000,
          name: trimmedName,
          ground: studyGround(input.studyId, input.protocol.ground),
          interviews: 0,
          inProgress: 0,
        },
        current: revision,
      });
      return { status: 'saved', revision: 1 };
    },
  };

  const shellPorts: ResearcherPorts = {
    shell: {
      whoAmI,
      listProjects: installationPort.listProjects,
      readStudy: installationPort.readStudy,
    },
    studies: {
      listProjects: installationPort.listProjects,
      listStudies: installationPort.listStudies,
      createProject: unserved,
    },
    people: UNSERVED_PEOPLE_PORT,
    installation: installationPort,
    overview: {
      countInProgress: unserved,
      listInterviews: unserved,
      listLinks: unserved,
      setCollecting: unserved,
      endInProgress: unserved,
      createLink: unserved,
      revokeLink: unserved,
    },
    protocol: {
      saveRevision: async (input) => {
        const reply = await installationPort.saveRevision(input);
        return reply.status === 'signed-out' ? { status: 'unavailable' } : reply;
      },
      readStudy: async (input) => {
        const reply = await installationPort.readStudy(input);
        return reply.status === 'signed-out' ? { status: 'unavailable' } : reply;
      },
      listRevisions: unserved,
      readRevision: unserved,
    },
    interviews: {
      listInterviews: unserved,
      searchInterviews: unserved,
      readInterview: unserved,
      deleteInterview: unserved,
      listReadings: unserved,
      requestReading: unserved,
      addPassage: unserved,
      addCode: unserved,
      setDecision: unserved,
      listMemos: unserved,
      addMemo: unserved,
      editMemo: unserved,
      deleteMemo: unserved,
    },
    analysis: UNSERVED_ANALYSIS_PORT,
    files: UNSERVED_FILES_PORT,
    requestTurn: requestPracticeTurn,
  };

  return { shellPorts, installationPort, copiedStudies };
}
