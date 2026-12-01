'use client';

import { createContext, useContext } from 'react';
import type { SignedOut } from '@/components/shell/port';
import { usePorts, type ResearcherPorts } from '@/components/shell/ports';
import type { DeploymentConfigError } from '@/lib/deploymentConfig';
import type { MethodInput, MethodReply } from '@/lib/storage/methods';

type WithoutServerFields<T> = T extends unknown ? Omit<T, 'actor' | 'now'> : never;

export type ProviderKeySummary = {
  anthropic: boolean;
  gemini: boolean;
  openai: boolean;
  openrouter: boolean;
  voiceTranscription: boolean;
};

export type InstallationReadinessView = {
  release: string;
  ready: boolean;
  errors: DeploymentConfigError[];
  providers: ProviderKeySummary;
};

export type InstallationReadinessReply =
  | ({ status: 'readiness' } & InstallationReadinessView)
  | { status: 'forbidden' }
  | { status: 'held' }
  | { status: 'unavailable' };

export type InstallationMethod =
  | 'listInstallationOwners'
  | 'setInstallationOwner'
  | 'readSampleStatus'
  | 'seedSampleStudy'
  | 'clearSampleStudy'
  | 'listProjects'
  | 'listStudies'
  | 'readStudy'
  | 'saveRevision';

type OptionalEmptyInputMethods = 'listInstallationOwners' | 'readSampleStatus' | 'listProjects' | 'seedSampleStudy' | 'clearSampleStudy';

export type InstallationPort = {
  readonly [M in Exclude<InstallationMethod, OptionalEmptyInputMethods>]: (
    input: WithoutServerFields<MethodInput<M>>,
  ) => Promise<MethodReply<M> | SignedOut>;
} & {
  readonly [M in OptionalEmptyInputMethods]: (
    input?: Record<string, never>,
  ) => Promise<MethodReply<M> | SignedOut>;
} & {
  readonly readReadiness: () => Promise<InstallationReadinessReply | SignedOut>;
};

export async function fetchInstallationReadiness(): Promise<InstallationReadinessReply | SignedOut> {
  let response: Response;
  try {
    response = await fetch('/api/installation/readiness', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  } catch {
    return { status: 'unavailable' };
  }
  if (response.status === 401) return { status: 'signed-out' };
  if (response.status === 403) return { status: 'forbidden' };
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.status === 503 && body?.code === 'WORKSPACE_HELD') return { status: 'held' };
  if (
    response.ok
    && body?.status === 'readiness'
    && typeof body.release === 'string'
    && typeof body.ready === 'boolean'
    && Array.isArray(body.errors)
    && typeof body.providers === 'object'
    && body.providers !== null
  ) {
    const p = body.providers as Record<string, unknown>;
    return {
      status: 'readiness',
      release: body.release,
      ready: body.ready,
      errors: body.errors as DeploymentConfigError[],
      providers: {
        anthropic: p.anthropic === true,
        gemini: p.gemini === true,
        openai: p.openai === true,
        openrouter: p.openrouter === true,
        voiceTranscription: p.voiceTranscription === true,
      },
    };
  }
  return { status: 'unavailable' };
}

const unavailable = async () => ({ status: 'unavailable' as const });

export const UNSERVED_INSTALLATION_PORT: InstallationPort = {
  readReadiness: fetchInstallationReadiness,
  listInstallationOwners: unavailable,
  setInstallationOwner: unavailable,
  readSampleStatus: unavailable,
  seedSampleStudy: unavailable,
  clearSampleStudy: unavailable,
  listProjects: unavailable,
  listStudies: unavailable,
  readStudy: unavailable,
  saveRevision: unavailable,
};

const InstallationPortContext = createContext<InstallationPort | null>(null);

export const InstallationPortProvider = InstallationPortContext.Provider;

export function useInstallationPort(): InstallationPort {
  const fromShell = (usePorts() as ResearcherPorts & { installation?: InstallationPort }).installation;
  const fromLocal = useContext(InstallationPortContext);
  return fromShell ?? fromLocal ?? UNSERVED_INSTALLATION_PORT;
}
