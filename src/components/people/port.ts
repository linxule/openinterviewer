'use client';

import { createContext, useContext } from 'react';
import type { SignedOut } from '@/components/shell/port';
import { usePorts, type ResearcherPorts } from '@/components/shell/ports';
import type { MethodInput, MethodReply } from '@/lib/storage/methods';

type WithoutServerFields<T> = T extends unknown ? Omit<T, 'actor' | 'now'> : never;

export type PeopleMethod =
  | 'setName'
  | 'listProjects'
  | 'createProject'
  | 'renameProject'
  | 'deleteProject'
  | 'listStudies'
  | 'moveStudy'
  | 'listMembers'
  | 'addMember'
  | 'setRole'
  | 'removeMember'
  | 'transferOwnership'
  | 'leaveProject'
  | 'assignOwner';

export type PeoplePort = {
  readonly [M in Exclude<PeopleMethod, 'listProjects'>]: (
    input: WithoutServerFields<MethodInput<M>>,
  ) => Promise<MethodReply<M> | SignedOut>;
} & {
  readonly listProjects: (input?: Record<string, never>) => Promise<MethodReply<'listProjects'> | SignedOut>;
};

const unavailable = async () => ({ status: 'unavailable' as const });

export const UNSERVED_PEOPLE_PORT: PeoplePort = {
  setName: unavailable,
  listProjects: unavailable,
  createProject: unavailable,
  renameProject: unavailable,
  deleteProject: unavailable,
  listStudies: unavailable,
  moveStudy: unavailable,
  listMembers: unavailable,
  addMember: unavailable,
  setRole: unavailable,
  removeMember: unavailable,
  transferOwnership: unavailable,
  leaveProject: unavailable,
  assignOwner: unavailable,
};

const PeoplePortContext = createContext<PeoplePort | null>(null);

export const PeoplePortProvider = PeoplePortContext.Provider;

export function usePeoplePort(): PeoplePort {
  const fromShell = (usePorts() as ResearcherPorts & { people?: PeoplePort }).people;
  const fromLocal = useContext(PeoplePortContext);
  return fromShell ?? fromLocal ?? UNSERVED_PEOPLE_PORT;
}
