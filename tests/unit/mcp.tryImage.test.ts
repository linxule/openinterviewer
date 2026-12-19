// @vitest-environment node

// /mcp tryStudy (`call_operation("tryStudy")` and `oi.studies.try` in `execute`)
// carries `stimulusImage` through bridge -> validateTryDraft -> tryDraft to the
// multimodal provider wire, and refuses malformed images as `invalid` before
// any budget charge or provider call.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/mcp/route';
import { createDevAccessJwks } from '@/lib/accessDevJwks';
import { resolveResearcherActor } from '@/lib/researcherActor';
import type { OperationContracts } from '@/lib/mcp/contracts';
import { makeProtocol } from '../fixtures/protocol';
import { gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';
import { ADA, analysisQueue, clearInvocation, cloudflareEnv, installInvocation, personFor, scriptMethod, scriptedWorkspace, stubEnv, withActorVerifier } from '../fixtures/workerRuntime';

const ws = scriptedWorkspace();
let jwks: Awaited<ReturnType<typeof createDevAccessJwks>>;
let bearer: string;

const PNG_DATA = Buffer.from(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 21, 22, 23, 24])).toString('base64');
const PROJECT_ID = '00000000-0000-4000-8000-000000000003';

beforeAll(async () => {
  jwks = await createDevAccessJwks();
  bearer = 'Bearer ' + await jwks.mintEmailAssertion(ADA.email);
});

function install() {
  stubEnv({ ...cloudflareEnv() });
  const clean = { ...cloudflareEnv({ ...jwks.env }), WORKSPACE_STORE: ws.namespace, ANALYSIS_QUEUE: analysisQueue };
  installInvocation(
    withActorVerifier(clean, (request, _env, options) =>
      resolveResearcherActor(request, clean, { ...options, keySetFor: () => jwks.keySet })),
    null,
  );
}

beforeEach(() => {
  ws.reset({
    readiness: () => ({ status: 'ready', maintenance: 'open' }),
    admitResearcherAiRequest: () => ({ status: 'admitted' }),
  });
  scriptMethod(ws, 'listProjects', () => ({
    status: 'projects',
    projects: [{ id: PROJECT_ID, name: 'Fieldwork', owner: personFor(ADA), role: 'owner', createdAt: 1, updatedAt: 1 }],
  }));
  scriptMethod(ws, 'readStudy', () => ({ status: 'not-found' }));
  install();
});

afterEach(() => {
  clearInvocation();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function req(value: unknown) {
  return new Request('https://openinterviewer.example.workers.dev/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: bearer },
    body: JSON.stringify(value),
  });
}

const rpc = (method: string, params: Record<string, unknown> = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });

async function toolText(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await POST(req(rpc('tools/call', { name, arguments: args })));
  const { result } = await res.json();
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text);
}

const PROTOCOL_WITH_STIMULUS = makeProtocol({
  stimulus: { title: 'Checkout', task: 'Try it', source: { kind: 'html', stimulusId: 'stim-checkout', sha256: 'a'.repeat(64) } },
});

describe('/mcp tryStudy and oi.studies.try with stimulusImage', () => {
  it('passes stimulusImage to the multimodal interviewer call via call_operation("tryStudy")', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      bodies.push(JSON.parse(await request.text()));
      return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('What stands out here?'), { model: 'gemini-served' }));
    }));
    // Compile-time check that OperationContracts['tryStudy'] accepts stimulusImage.
    const input: OperationContracts['tryStudy']['input'] = {
      protocol: PROTOCOL_WITH_STIMULUS,
      language: 'en',
      turns: [],
      minutesSinceStart: 0,
      stimulusImage: { mediaType: 'image/png', data: PNG_DATA },
    };

    const reply = await toolText('call_operation', { operation: 'tryStudy', input });

    expect(reply.status).toBe('reply');
    expect(bodies).toHaveLength(1);
    const parts = bodies[0].input as Array<{ type: string; data?: string }>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts[1]).toEqual({ type: 'image', mime_type: 'image/png', data: PNG_DATA });
    expect(ws.inputs('admitResearcherAiRequest')).toHaveLength(1);
  });

  it('passes stimulusImage through oi.studies.try inside execute', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      bodies.push(JSON.parse(await request.text()));
      return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('Tell me what you notice.'), { model: 'gemini-served' }));
    }));

    const out = await toolText('execute', {
      code: 'return await oi.studies.try(args);',
      args: {
        protocol: PROTOCOL_WITH_STIMULUS,
        language: 'en',
        turns: [],
        minutesSinceStart: 0,
        stimulusImage: { mediaType: 'image/png', data: PNG_DATA },
      },
    });

    expect(out.result).toMatchObject({ status: 'reply' });
    expect(bodies).toHaveLength(1);
    expect(Array.isArray(bodies[0].input)).toBe(true);
  });

  it('omits stimulusImage when protocol.stimulus is absent', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      bodies.push(JSON.parse(await request.text()));
      return Response.json(syntheticBody(gatewayProviderOf(request.url), interviewerReplyText('Tell me more.'), { model: 'gemini-served' }));
    }));

    const reply = await toolText('call_operation', {
      operation: 'tryStudy',
      input: {
        protocol: makeProtocol(),
        language: 'en',
        turns: [],
        minutesSinceStart: 0,
        stimulusImage: { mediaType: 'image/png', data: PNG_DATA },
      },
    });

    expect(reply.status).toBe('reply');
    expect(bodies).toHaveLength(1);
    expect(typeof bodies[0].input).toBe('string');
    expect(bodies[0].input).not.toContain('STIMULUS SNAPSHOT');
  });

  it('returns status invalid for a malformed stimulusImage without charging budget or calling a provider', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const reply = await toolText('call_operation', {
      operation: 'tryStudy',
      input: {
        protocol: makeProtocol(),
        language: 'en',
        turns: [],
        minutesSinceStart: 0,
        stimulusImage: { mediaType: 'image/png', data: '!!!not-base64!!!' },
      },
    });

    expect(reply.status).toBe('invalid');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ws.inputs('admitResearcherAiRequest')).toEqual([]);
  });
});
