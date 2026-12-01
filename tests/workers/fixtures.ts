// Synthetic builders and SQL helpers for WorkspaceStore domain tests.
// No participant content, credentials or production data: every record here is invented.
import { vi } from 'vitest';
import { runInDurableObject } from 'cloudflare:test';
import type { StudyConfig } from '../../src/types';
import { testEnv, workspaceStub } from './helpers';

/**
 * Operation clock, far ahead of real time. Runs allocated by these tests are
 * due at T0, so the object's alarm never fires during a run and the
 * assertions observe exactly what the operation committed.
 */
export const T0 = Date.UTC(2031, 0, 6, 12, 0, 0);
export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function randomHex64(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ---------- SQL inspection ----------

export async function sql<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): Promise<T[]> {
  return runInDurableObject(workspaceStub(), (_instance, state) =>
    state.storage.sql.exec(query, ...bindings).toArray() as unknown as T[],
  );
}

export async function count(table: string, where = '1 = 1', ...bindings: unknown[]): Promise<number> {
  const rows = await sql<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...bindings);
  return rows[0].n;
}

export async function alarmAt(): Promise<number | null> {
  return runInDurableObject(workspaceStub(), (_instance, state) => state.storage.getAlarm());
}

export async function mutationSeq(): Promise<number> {
  const rows = await sql<{ mutation_seq: number }>(`SELECT mutation_seq FROM workspace_meta`);
  return rows[0].mutation_seq;
}

export async function setMaintenance(state: 'open' | 'draining' | 'frozen' | 'recovery'): Promise<void> {
  await sql(`UPDATE workspace_meta SET maintenance_state = ?`, state);
}

/**
 * Structured `workspace.store` events the object logs (it shares this
 * isolate). Callers restore the spy with vi.restoreAllMocks().
 */
export function captureStoreEvents(): () => Array<Record<string, unknown>> {
  const lines: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
  });
  return () =>
    lines.flatMap((line) => {
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        return event.event === 'workspace.store' ? [event] : [];
      } catch {
        return [];
      }
    });
}

/** Synthetic 5.x study configuration used by upgrade and legacy backup conversion tests. */
export function studyConfig(id: string, overrides: Partial<StudyConfig> = {}): StudyConfig {
  return {
    id,
    name: 'Synthetic study',
    description: 'A synthetic study used only by tests.',
    researchQuestion: 'How do synthetic participants describe synthetic work?',
    coreQuestions: ['Describe a synthetic task.'],
    topicAreas: ['Synthetic topic'],
    profileSchema: [],
    aiBehavior: 'standard',
    aiProvider: 'openai',
    aiModel: 'gpt-6.1-sol',
    consentText: 'Synthetic consent text for tests.',
    createdAt: T0 - DAY,
    ...overrides,
  };
}

export { testEnv };
