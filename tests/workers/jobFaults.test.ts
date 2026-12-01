// Each adapter in workerd, through the test installation's gateway, built by
// the Workers bundler (so @google/genai resolves to its web build), under the
// queued deadline. A request-counting fetch fixture proves exactly one outbound
// reading request per fault, and the run settles as the FAULTS table says.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIProviderType } from '../../src/types';
import { providerEndpoint } from '../../src/lib/providers/endpoint';
import { workspaceStub } from './helpers';
import {
  captureQueue,
  deliver,
  GATEWAY_ENV,
  installProviderFixture,
  jobRow,
  OWNER_ACTOR,
  PROVIDER_MODELS,
  readingRow,
  resetWorkspace,
  seedJob,
  studyProtocol,
  type ProviderBehavior,
} from './jobFixtures';

const PROVIDERS: AIProviderType[] = ['openai', 'claude', 'gemini', 'openrouter'];
/** Short queued deadline so a hanging provider times out quickly in tests. */
const TEST_DEADLINE_MS = 300;
const TRANSCRIPT = [{ seq: 1, at: 1, role: 'participant' as const, text: 'Hello' }];

type Expected =
  | { job: 'complete' }
  | { job: 'failed'; failureKind: 'provider' | 'invalid-response' | 'too-large' }
  | { job: 'recovery-required' };

const FAULTS: Array<{ name: string; behavior: ProviderBehavior; expected: Expected }> = [
  { name: 'success', behavior: { kind: 'success' }, expected: { job: 'complete' } },
  { name: '429 rate limit', behavior: { kind: 'status', status: 429 }, expected: { job: 'failed', failureKind: 'provider' } },
  { name: '400 configuration rejection', behavior: { kind: 'status', status: 400 }, expected: { job: 'failed', failureKind: 'provider' } },
  { name: '500 server error', behavior: { kind: 'status', status: 500 }, expected: { job: 'recovery-required' } },
  { name: '503 unavailable', behavior: { kind: 'status', status: 503 }, expected: { job: 'recovery-required' } },
  { name: 'deadline timeout', behavior: { kind: 'hang' }, expected: { job: 'recovery-required' } },
  { name: 'transport abort', behavior: { kind: 'abort' }, expected: { job: 'recovery-required' } },
  { name: 'network TypeError', behavior: { kind: 'network' }, expected: { job: 'recovery-required' } },
  {
    name: 'invalid output',
    behavior: {
      kind: 'success',
      synthesis: { summary: 'ok', passages: [{ turn: 0, quote: 'x', codeId: null, proposedCode: null, reason: 'r' }] },
    },
    expected: { job: 'failed', failureKind: 'invalid-response' },
  },
  {
    name: 'oversized output',
    behavior: {
      kind: 'success',
      synthesis: {
        summary: 'oversized',
        passages: Array.from({ length: 120 }, () => ({
          turn: 2,
          quote: 'y'.repeat(18_000),
          codeId: null,
          proposedCode: 'Code',
          reason: 'Reason.',
        })),
      },
    },
    expected: { job: 'failed', failureKind: 'too-large' },
  },
];

beforeEach(async () => {
  await resetWorkspace();
  captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(PROVIDERS)('queued reading through the %s adapter', (provider) => {
  it.each(FAULTS)('$name makes exactly one outbound request and settles per the classification table', async ({ behavior, expected }) => {
    const job = await seedJob({ provider });
    const fixture = installProviderFixture(behavior);
    const result = await deliver([job.message], { synthesisDeadlineMs: TEST_DEADLINE_MS });
    fixture.release();

    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0].provider).toBe(provider);

    const row = await jobRow(job.runId);
    if (expected.job === 'complete') {
      expect(row.state).toBe('complete');
      expect(await readingRow(job.interviewId)).toMatchObject({ run_id: job.runId, summary: 'Written onboarding reduces friction.' });
      const receipt = JSON.parse(row.terminal_receipt_json ?? 'null') as { execution?: Record<string, unknown> } | null;
      expect(receipt?.execution).toMatchObject({
        model: PROVIDER_MODELS[provider].served,
        routedProvider: provider === 'openrouter' ? 'OpenAI' : null,
      });
    } else if (expected.job === 'failed') {
      expect(row).toMatchObject({ state: 'failed', failure_kind: expected.failureKind });
    } else {
      expect(row).toMatchObject({ state: 'recovery-required', failure_kind: 'timeout' });
      expect(await workspaceStub().listReadings({ actor: OWNER_ACTOR, interviewId: job.interviewId })).toMatchObject({
        status: 'readings',
        readings: [{ runId: job.runId, state: 'recovery-required' }],
      });
    }
  });
});

describe('served execution metadata on reading runs', () => {
  it('keeps a valid reading and records null routedProvider when OpenRouter omits the upstream provider', async () => {
    const job = await seedJob({ provider: 'openrouter' });
    const fixture = installProviderFixture({ kind: 'success', routedProvider: null });
    await deliver([job.message]);
    expect(fixture.requests).toHaveLength(1);
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'complete', failure_kind: null });
    const receipt = JSON.parse(row.terminal_receipt_json ?? 'null') as { execution?: Record<string, unknown> } | null;
    expect(receipt?.execution).toMatchObject({ model: PROVIDER_MODELS.openrouter.served, routedProvider: null });
  });

  it('keeps a valid reading and records null model when a response omits its served model', async () => {
    const job = await seedJob({ provider: 'openai' });
    const fixture = installProviderFixture({ kind: 'success', servedModel: '' });
    await deliver([job.message]);
    expect(fixture.requests).toHaveLength(1);
    const row = await jobRow(job.runId);
    expect(row).toMatchObject({ state: 'complete', failure_kind: null });
    const receipt = JSON.parse(row.terminal_receipt_json ?? 'null') as { execution?: Record<string, unknown> } | null;
    expect(receipt?.execution).toMatchObject({ model: null, routedProvider: null });
  });
});

describe('an adapter and its SDK load only when a queued run executes', () => {
  const ADAPTER_MODULES = ['claude', 'openai', 'gemini', 'openrouter'].map((name) => `../../src/lib/providers/${name}`);

  afterEach(() => {
    for (const path of ADAPTER_MODULES) vi.doUnmock(path);
  });

  it('evaluates no adapter when the execution module loads; a failed load is a known provider failure without a request', async () => {
    for (const path of ADAPTER_MODULES) {
      vi.doMock(path, () => {
        throw new Error(`synthetic: ${path} evaluated`);
      });
    }
    const fresh = '../../cloudflare/analysis/execute?r2';
    const execute = await import(/* @vite-ignore */ fresh) as typeof import('../../cloudflare/analysis/execute');
    const fixture = installProviderFixture({ kind: 'success' });
    const failure = await execute
      .loadQueuedRunProvider(
        'openrouter',
        PROVIDER_MODELS.openrouter.requested,
        'synthetic-openrouter',
        providerEndpoint('openrouter', {
          accountId: GATEWAY_ENV.CF_AI_GATEWAY_ACCOUNT_ID, gatewayId: GATEWAY_ENV.CF_AI_GATEWAY_ID, token: GATEWAY_ENV.CF_AI_GATEWAY_TOKEN,
        }),
      )
      .then(
        (provider) => execute.executeQueuedRun(provider, { kind: 'reading', protocol: studyProtocol('openrouter'), interviewId: 'i-1', number: 1, generation: 1, transcript: TRANSCRIPT }, TEST_DEADLINE_MS),
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(execute.AdapterLoadError);
    expect(execute.classifyRunException(failure))
      .toEqual({ outcome: { kind: 'failed', failureKind: 'provider' }, reason: 'provider-failure' });
    expect(fixture.requests).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });
});
