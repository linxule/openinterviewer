// Synthetic in-memory People & Projects installation for `/dev/people` and unit tests.

import { UNSERVED_FILES_PORT } from '@/components/files/port';
import { UNSERVED_INSTALLATION_PORT } from '@/components/installation/port';
import { PeoplePortProvider, type PeoplePort } from '@/components/people';
import { UNSERVED_ANALYSIS_PORT } from '@/components/studyAnalysis/port';
import type { MeReply } from '@/components/shell/port';
import type { ResearcherPorts } from '@/components/shell/ports';
import { requestPracticeTurn } from '@/components/protocol/practiceApi';
import type { Person, ProjectRole } from '@/lib/people/types';
import { studyGround } from '@/lib/protocol/ground';
import type { ProjectView, StudySummary } from '@/lib/storage/methods';
import { createElement, type ReactNode } from 'react';

export const PEOPLE_FIXTURES = [
  'project',
  'first-visit',
  'no-project',
  'create-project',
  'recovery',
  'empty',
] as const;
export type PeopleFixture = (typeof PEOPLE_FIXTURES)[number];

export const PEOPLE_ROLES = ['owner', 'editor', 'reader', 'stranger'] as const;
export type PeopleAs = (typeof PEOPLE_ROLES)[number];

export const DEV_TEAM_DOMAIN = 'uni-research.cloudflareaccess.com';
export const DEV_ORIGIN = 'https://study.uni.example';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 15, 20);
const EMAIL = /^[^\s@\p{C}]+@[^\s@.\p{C}]+(\.[^\s@.\p{C}]+)+$/u;

export const ANA: Person = {
  id: 'person-ana',
  name: 'Ana Silva',
  email: 'ana.silva@uni.example',
  installationOwner: true,
};
export const BEN: Person = {
  id: 'person-ben',
  name: 'Ben Okafor',
  email: 'ben.okafor@uni.example',
  installationOwner: false,
};
export const CHEN: Person = {
  id: 'person-chen',
  name: 'Chen Wei',
  email: 'chen.wei@uni.example',
  installationOwner: false,
};
export const DANA: Person = {
  id: 'person-dana',
  name: null,
  email: 'dana@uni.example',
  installationOwner: false,
};

type MemoryProject = {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  members: Array<{ person: Person; role: ProjectRole }>;
};

const unserved = async () => ({ status: 'unavailable' as const });

export function createPeopleMemoryFixture(
  fixture: PeopleFixture = 'project',
  as: PeopleAs = 'owner',
): {
  projectId: string;
  shellPorts: ResearcherPorts;
  peoplePort: PeoplePort;
} {
  const peopleById = new Map<string, Person>([
    [ANA.id, { ...ANA }],
    [BEN.id, { ...BEN }],
    [CHEN.id, { ...CHEN }],
    [DANA.id, { ...DANA }],
  ]);

  const teachersMembers: Array<{ person: Person; role: ProjectRole }> = [
    { person: peopleById.get(ANA.id)!, role: 'owner' },
    { person: peopleById.get(BEN.id)!, role: 'write' },
    { person: peopleById.get(CHEN.id)!, role: 'read' },
    { person: peopleById.get(DANA.id)!, role: 'write' },
  ];

  const projects: MemoryProject[] =
    fixture === 'create-project' || fixture === 'no-project'
      ? []
      : [
          {
            id: 'teachers-and-ai',
            name: 'Teachers and AI',
            createdAt: NOW - 70 * DAY,
            updatedAt: NOW - 3 * DAY,
            members: teachersMembers,
          },
          {
            id: 'doctoral-supervision',
            name: 'Doctoral supervision',
            createdAt: NOW - 40 * DAY,
            updatedAt: NOW - 10 * DAY,
            members: [
              { person: peopleById.get(BEN.id)!, role: 'owner' },
              { person: peopleById.get(ANA.id)!, role: 'write' },
            ],
          },
          {
            id: 'night-shift-nursing',
            name: 'Night-shift nursing',
            createdAt: NOW - 120 * DAY,
            updatedAt: NOW - 25 * DAY,
            members: [{ person: peopleById.get(CHEN.id)!, role: 'owner' }],
          },
        ];

  const studies: StudySummary[] =
    fixture === 'empty' || fixture === 'create-project' || fixture === 'no-project'
      ? []
      : [
          {
            id: 'study-classroom',
            projectId: 'teachers-and-ai',
            revision: 5,
            collecting: 'open',
            createdAt: NOW - 60 * DAY,
            updatedAt: NOW - 3 * DAY,
            name: 'Classroom AI, spring',
            ground: studyGround('study-classroom', 'cobalt'),
            interviews: 41,
            inProgress: 3,
          },
          {
            id: 'marking-pilot',
            projectId: 'teachers-and-ai',
            revision: 2,
            collecting: 'paused',
            createdAt: NOW - 35 * DAY,
            updatedAt: NOW - 14 * DAY,
            name: 'Pilot: marking with AI',
            ground: studyGround('marking-pilot', 'forest'),
            interviews: 12,
            inProgress: 0,
          },
        ];

  const currentActorPerson = (): Person | null => {
    if (fixture === 'no-project' || as === 'stranger') return null;
    if (fixture === 'first-visit') return peopleById.get(DANA.id)!;
    if (as === 'owner') return peopleById.get(ANA.id)!;
    if (as === 'editor') return peopleById.get(BEN.id)!;
    return peopleById.get(CHEN.id)!;
  };

  const currentStrangerEmail = 'outsider@uni.example';

  const roleIn = (project: MemoryProject, person: Person | null): ProjectRole | null =>
    person ? (project.members.find((m) => m.person.id === person.id)?.role ?? null) : null;

  const toView = (project: MemoryProject, viewer: Person | null): ProjectView => ({
    id: project.id,
    name: project.name,
    owner: project.members.find((m) => m.role === 'owner')?.person ?? null,
    role: roleIn(project, viewer),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });

  const whoAmI = async (): Promise<MeReply> => {
    const actor = currentActorPerson();
    if (!actor) {
      return {
        status: 'unknown',
        email: fixture === 'no-project' ? DANA.email : currentStrangerEmail,
      };
    }
    const memberships = projects.flatMap((project) => {
      const role = roleIn(project, actor);
      return role ? [{ projectId: project.id, personId: actor.id, role }] : [];
    });
    return { status: 'person', person: { ...actor }, memberships };
  };

  const listProjects: PeoplePort['listProjects'] = async () => {
    const actor = currentActorPerson();
    if (!actor) return { status: 'projects', projects: [] };
    const visible = projects.filter(
      (project) => actor.installationOwner || roleIn(project, actor) !== null,
    );
    return { status: 'projects', projects: visible.map((p) => toView(p, actor)) };
  };

  const peoplePort: PeoplePort = {
    async setName({ name }) {
      const actor = currentActorPerson();
      if (!actor) return { status: 'not-found' };
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 200) return { status: 'invalid' };
      const updated = { ...actor, name: trimmed };
      peopleById.set(actor.id, updated);
      for (const project of projects) {
        for (const member of project.members) {
          if (member.person.id === actor.id) member.person = updated;
        }
      }
      return { status: 'saved' };
    },
    listProjects,
    async createProject({ name }) {
      const actor = currentActorPerson();
      if (!actor) return { status: 'not-found' };
      if (!actor.installationOwner) return { status: 'forbidden' };
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 200) return { status: 'invalid' };
      const created: MemoryProject = {
        id: `project-${projects.length + 1}`,
        name: trimmed,
        createdAt: NOW,
        updatedAt: NOW,
        members: [{ person: actor, role: 'owner' }],
      };
      projects.push(created);
      return { status: 'created', project: toView(created, actor) };
    },
    async renameProject({ projectId, name }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const role = project ? roleIn(project, actor) : null;
      if (!project || role === null) return { status: 'not-found' };
      if (role !== 'owner') return { status: 'forbidden' };
      const trimmed = name.trim();
      if (!trimmed || trimmed.length > 200) return { status: 'invalid' };
      project.name = trimmed;
      project.updatedAt = NOW + 1000;
      return { status: 'renamed', project: toView(project, actor) };
    },
    async deleteProject({ projectId }) {
      const actor = currentActorPerson();
      const index = projects.findIndex((p) => p.id === projectId);
      const project = index >= 0 ? projects[index] : undefined;
      const role = project ? roleIn(project, actor) : null;
      if (!project || role === null) return { status: 'not-found' };
      if (role !== 'owner') return { status: 'forbidden' };
      const count = studies.filter((s) => s.projectId === projectId).length;
      if (count > 0) return { status: 'not-empty', studies: count };
      projects.splice(index, 1);
      return { status: 'deleted' };
    },
    async listStudies({ projectId }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      if (!project || roleIn(project, actor) === null) return { status: 'not-found' };
      return {
        status: 'studies',
        studies: studies.filter((s) => s.projectId === projectId),
      };
    },
    async moveStudy({ studyId, projectId }) {
      const actor = currentActorPerson();
      const study = studies.find((s) => s.id === studyId);
      const source = study ? projects.find((p) => p.id === study.projectId) : undefined;
      const dest = projects.find((p) => p.id === projectId);
      const sourceRole = source ? roleIn(source, actor) : null;
      if (!study || !source || sourceRole === null) return { status: 'not-found' };
      if (sourceRole !== 'owner') return { status: 'forbidden' };
      const destRole = dest ? roleIn(dest, actor) : null;
      if (!dest || destRole === null) return { status: 'not-found' };
      if (destRole === 'read') return { status: 'forbidden' };
      study.projectId = projectId;
      return { status: 'moved' };
    },
    async listMembers({ projectId }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      if (!project || roleIn(project, actor) === null) return { status: 'not-found' };
      return {
        status: 'members',
        members: project.members.map((m) => ({ person: { ...m.person }, role: m.role })),
      };
    },
    async addMember({ projectId, email, role }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const myRole = project ? roleIn(project, actor) : null;
      if (!project || myRole === null) return { status: 'not-found' };
      if (myRole !== 'owner') return { status: 'forbidden' };
      const normalized = email.trim().toLowerCase();
      if (!EMAIL.test(normalized) || (role !== 'read' && role !== 'write')) {
        return { status: 'invalid' };
      }
      if (project.members.some((m) => m.person.email === normalized)) {
        return { status: 'already-member' };
      }
      let existing = [...peopleById.values()].find((p) => p.email === normalized);
      if (!existing) {
        existing = {
          id: `person-${peopleById.size + 1}`,
          email: normalized,
          name: null,
          installationOwner: false,
        };
        peopleById.set(existing.id, existing);
      }
      project.members.push({ person: existing, role });
      return { status: 'added', person: { ...existing } };
    },
    async setRole({ projectId, personId, role }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const myRole = project ? roleIn(project, actor) : null;
      if (!project || myRole === null) return { status: 'not-found' };
      if (myRole !== 'owner') return { status: 'forbidden' };
      const target = project.members.find((m) => m.person.id === personId);
      if (!target) return { status: 'not-member' };
      if (target.role === 'owner') return { status: 'is-owner' };
      target.role = role;
      return { status: 'saved' };
    },
    async removeMember({ projectId, personId }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const myRole = project ? roleIn(project, actor) : null;
      if (!project || myRole === null) return { status: 'not-found' };
      if (myRole !== 'owner') return { status: 'forbidden' };
      const idx = project.members.findIndex((m) => m.person.id === personId);
      if (idx < 0) return { status: 'not-member' };
      if (project.members[idx].role === 'owner') return { status: 'is-owner' };
      project.members.splice(idx, 1);
      return { status: 'removed' };
    },
    async transferOwnership({ projectId, personId }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const myRole = project ? roleIn(project, actor) : null;
      if (!project || myRole === null) return { status: 'not-found' };
      if (myRole !== 'owner') return { status: 'forbidden' };
      const target = project.members.find((m) => m.person.id === personId);
      if (!target) return { status: 'not-member' };
      for (const member of project.members) {
        if (member.role === 'owner') member.role = 'write';
      }
      target.role = 'owner';
      return { status: 'transferred' };
    },
    async leaveProject({ projectId }) {
      const actor = currentActorPerson();
      const project = projects.find((p) => p.id === projectId);
      const myRole = project ? roleIn(project, actor) : null;
      if (!project || !actor || myRole === null) return { status: 'not-found' };
      if (myRole === 'owner') return { status: 'is-owner' };
      const idx = project.members.findIndex((m) => m.person.id === actor.id);
      if (idx >= 0) project.members.splice(idx, 1);
      return { status: 'left' };
    },
    async assignOwner({ projectId, email }) {
      const actor = currentActorPerson();
      if (!actor) return { status: 'not-found' };
      if (!actor.installationOwner) return { status: 'forbidden' };
      const project = projects.find((p) => p.id === projectId);
      if (!project) return { status: 'not-found' };
      const normalized = email.trim().toLowerCase();
      if (!EMAIL.test(normalized)) return { status: 'invalid' };
      let targetPerson = [...peopleById.values()].find((p) => p.email === normalized);
      if (!targetPerson) {
        targetPerson = {
          id: `person-${peopleById.size + 1}`,
          email: normalized,
          name: null,
          installationOwner: false,
        };
        peopleById.set(targetPerson.id, targetPerson);
      }
      for (const member of project.members) {
        if (member.role === 'owner') member.role = 'write';
      }
      const existingMember = project.members.find((m) => m.person.id === targetPerson.id);
      if (existingMember) existingMember.role = 'owner';
      else project.members.unshift({ person: targetPerson, role: 'owner' });
      return { status: 'assigned', person: { ...targetPerson } };
    },
  };

  const shellPorts: ResearcherPorts = {
    shell: {
      whoAmI,
      listProjects,
      readStudy: unserved,
    },
    studies: {
      listProjects,
      listStudies: peoplePort.listStudies,
      createProject: peoplePort.createProject,
    },
    people: peoplePort,
    installation: UNSERVED_INSTALLATION_PORT,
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
      saveRevision: unserved,
      readStudy: unserved,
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

  return {
    projectId: fixture === 'recovery' ? 'night-shift-nursing' : 'teachers-and-ai',
    shellPorts,
    peoplePort,
  };
}

export function withPeoplePort(port: PeoplePort, children: ReactNode) {
  return createElement(PeoplePortProvider, { value: port }, children);
}
