// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as rpcPOST } from '@/app/api/rpc/route';
import { createResearcherPorts } from '@/services/researcherRpc';
import {
  ADA,
  CLOUDFLARE_ENV,
  ORIGIN,
  analysisQueue,
  clearInvocation,
  installInvocation,
  scriptMethod,
  scriptedWorkspace,
  stubEnv,
  withActorVerifier,
} from '../fixtures/workerRuntime';

const TWO_MIB = 2 * 1024 * 1024;
const workspace = scriptedWorkspace();

const routeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? new URL(input, ORIGIN).toString() : input.toString();
  return rpcPOST(new Request(url, init));
};

beforeEach(() => {
  stubEnv(CLOUDFLARE_ENV);
  installInvocation(
    withActorVerifier(
      { ...CLOUDFLARE_ENV, WORKSPACE_STORE: workspace.namespace, ANALYSIS_QUEUE: analysisQueue },
      () => ({ status: 'person', actor: ADA }),
    ),
    { kind: 'address', address: '203.0.113.42' },
  );
  workspace.reset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearInvocation();
});

describe('POST /api/rpc body cap for importInterview', () => {
  it('admits a >600 KiB CJK importInterview payload while refusing bodies over 2 MiB with 413 before storage', async () => {
    // 15 turns * 18,000 CJK chars = 270,000 chars (< 400,000 char limit, <= 20,000 per turn), ~810 KiB UTF-8 (> 600 KiB).
    const cjkTurn = '访'.repeat(18_000);
    const turns = Array.from({ length: 15 }, (_, index) => ({
      role: index % 2 === 0 ? ('interviewer' as const) : ('participant' as const),
      speaker: index % 2 === 0 ? '访谈者' : '受访者',
      text: cjkTurn,
    }));

    scriptMethod(workspace, 'importInterview', (input) => ({
      status: 'imported',
      interview: {
        id: 'interview-cjk-1',
        studyId: input.studyId,
        number: 1,
        ended: null,
        imported: {
          at: input.now,
          by: 'person-ada',
          conductedAt: input.conductedAt ?? null,
          sourceLabel: input.sourceLabel ?? null,
        },
        completedAt: input.now,
      },
      replayed: false,
    }));

    const ports = createResearcherPorts({ fetchImpl: routeFetch });
    const serializedBytes = Buffer.byteLength(
      JSON.stringify({
        method: 'importInterview',
        input: {
          studyId: 'study-1',
          idempotencyKey: 'cjk-import-1',
          language: 'zh',
          sourceLabel: 'Field recording',
          turns,
        },
      }),
      'utf8',
    );
    expect(serializedBytes).toBeGreaterThan(600 * 1024);
    expect(serializedBytes).toBeLessThan(TWO_MIB);

    const reply = await ports.interviews.importInterview({
      studyId: 'study-1',
      idempotencyKey: 'cjk-import-1',
      language: 'zh',
      sourceLabel: 'Field recording',
      turns,
    });
    expect(reply).toMatchObject({
      status: 'imported',
      interview: { id: 'interview-cjk-1', number: 1 },
      replayed: false,
    });
    expect(workspace.inputs('importInterview')).toHaveLength(1);
    expect(workspace.inputs('importInterview')[0].turns).toHaveLength(15);

    workspace.reset();

    // Declared Content-Length over 2 MiB is refused immediately with 413.
    const declaredOver = await rpcPOST(
      new Request(`${ORIGIN}/api/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(TWO_MIB + 1),
        },
        body: '{}',
      }),
    );
    expect(declaredOver.status).toBe(413);

    // Streamed body exceeding 2 MiB without Content-Length is refused with 413 before storage.
    const oversizedPayload = new TextEncoder().encode(
      JSON.stringify({
        method: 'importInterview',
        input: {
          studyId: 'study-1',
          idempotencyKey: 'too-big',
          language: 'zh',
          turns: [{ role: 'participant', text: '访'.repeat(750_000) }],
        },
      }),
    );
    expect(oversizedPayload.byteLength).toBeGreaterThan(TWO_MIB);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversizedPayload);
        controller.close();
      },
    });
    const streamedOver = await rpcPOST(
      new Request(`${ORIGIN}/api/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    );
    expect(streamedOver.status).toBe(413);
    expect(workspace.calls).toEqual([]);
  });
});
