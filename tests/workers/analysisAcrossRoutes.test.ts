// Analysis in the real WorkspaceStore uses the study's current provider,
// model and route, whatever an interview was collected under. What a 5.x
// consent notice named stays on the record; nothing is refused on it, and
// `aiTransport` provenance is stored, projected and readable.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_COLUMNS, type AnalysisRow } from '../../cloudflare/workspace/projection';
import {
  QUEUED_SYNTHESIS_DEADLINE_MS,
  ANALYSIS_ATTACH_MARGIN_MS,
  type AcceptAnalysisRetryInput,
} from '../../src/lib/storage/analysisProtocol';
import { workspaceStub } from './helpers';
import { immutableSourceContentHash } from '../../src/lib/exploration/dataset';
import type { StoredInterview } from '../../src/types';
import {
  analysisRow,
  captureQueue,
  fenceOf,
  frozenInput,
  jobRow,
  PROVIDER_MODELS,
  resetWorkspace,
  seedInterview,
  seedJob,
  sqlRows,
  sqlRun,
  SYNTHESIS,
  type SeededInterview,
  type SeededJob,
} from './jobFixtures';

beforeEach(async () => {
  await resetWorkspace();
  captureQueue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function retryInput(seeded: SeededInterview, overrides: Partial<AcceptAnalysisRetryInput> = {}): AcceptAnalysisRetryInput {
  return {
    studyId: seeded.studyId,
    interviewId: seeded.interviewId,
    requestKeyDigest: `digest-${crypto.randomUUID()}`,
    requestFingerprint: 'fingerprint-v2-expected-0',
    expectedGeneration: 0,
    input: frozenInput(seeded.config, 1),
    now: Date.now(),
    ...overrides,
  };
}

async function latestJobInput(interviewId: string): Promise<Record<string, unknown>> {
  const rows = await sqlRows<{ input_json: string }>(
    'SELECT input_json FROM analysis_jobs WHERE interview_id = ? ORDER BY generation DESC LIMIT 1',
    interviewId,
  );
  return JSON.parse(rows[0].input_json);
}

describe('a researcher retry after the provider, model or route changed', () => {
  it('analyses a fixed-commitment interview conducted on model A after the study moved to model B', async () => {
    const seeded = await seedInterview({ provider: 'openai', record: {
      providerCommitment: 'fixed', conductedByProvider: 'openai', conductedByModel: PROVIDER_MODELS.openai.requested,
    } });
    const moved = { ...seeded.config, aiProvider: 'claude' as const, aiModel: PROVIDER_MODELS.claude.requested };
    expect(await workspaceStub().replaceStudyConfig({ studyId: seeded.studyId, expectedRevision: 1, config: moved, now: Date.now() }))
      .toMatchObject({ status: 'updated', study: { revision: 2 } });

    expect(await workspaceStub().acceptAnalysisRetry(retryInput(seeded, { input: frozenInput(moved, 2) })))
      .toMatchObject({ status: 'accepted', body: { generation: 1 } });
    expect(await latestJobInput(seeded.interviewId)).toMatchObject({ requestedProvider: 'claude', requestedModel: PROVIDER_MODELS.claude.requested });
  });

  it('freezes no route for an interview whose 5.x consent named the gateway', async () => {
    const seeded = await seedInterview({ provider: 'claude', disclosedTransport: 'cloudflare-gateway' });
    expect(await workspaceStub().acceptAnalysisRetry(retryInput(seeded))).toMatchObject({ status: 'accepted' });
    expect(await latestJobInput(seeded.interviewId)).not.toHaveProperty('disclosedTransport');
  });

  it('analyses an interview whose collection snapshot carries a retired field, leaving the snapshot and its content hash as stored', async () => {
    const seeded = await seedInterview({ provider: 'openai' });
    await sqlRun(
      `UPDATE interviews SET record_json = json_set(record_json, '$.collectionConfig', json(?)) WHERE id = ?`,
      JSON.stringify({ ...seeded.config, aiProviderCommitment: 'fixed' }),
      seeded.interviewId,
    );
    const storedHash = async () => {
      const [row] = await sqlRows<{ record_json: string }>('SELECT record_json FROM interviews WHERE id = ?', seeded.interviewId);
      return immutableSourceContentHash(JSON.parse(row.record_json) as StoredInterview);
    };
    const readHash = async () => {
      const read = await workspaceStub().getInterview({ interviewId: seeded.interviewId });
      if (read.status !== 'found') throw new Error(read.status);
      expect(read.interview.collectionConfig).toMatchObject({ aiProviderCommitment: 'fixed' });
      return immutableSourceContentHash(read.interview);
    };
    const before = await storedHash();
    expect(await readHash()).toBe(before);

    expect(await workspaceStub().acceptAnalysisRetry(retryInput(seeded))).toMatchObject({ status: 'accepted' });
    const job = await latestJobInput(seeded.interviewId);
    expect(job.studyConfig).not.toHaveProperty('aiProviderCommitment');

    expect(await storedHash()).toBe(before);
    expect(await readHash()).toBe(before);
  });

  it('retains original collection meanings while using the current provider', async () => {
    const seeded = await seedInterview({ provider: 'claude' });
    const original = { ...seeded.config };
    await sqlRows(`UPDATE interviews SET record_json = json_set(record_json, '$.collectionConfig', json(?)) WHERE id = ?`,
      JSON.stringify(original), seeded.interviewId);
    const current = { ...seeded.config, researchQuestion: 'A different later research question',
      coreQuestions: ['A later question'], topicAreas: ['later-topic'], aiProvider: 'openai' as const,
      aiModel: PROVIDER_MODELS.openai.requested, enableReasoning: true };
    expect(await workspaceStub().replaceStudyConfig({ studyId: seeded.studyId, expectedRevision: 1, config: current, now: Date.now() }))
      .toMatchObject({ status: 'updated', study: { revision: 2 } });
    expect(await workspaceStub().acceptAnalysisRetry(retryInput(seeded, { input: frozenInput(current, 2) })))
      .toMatchObject({ status: 'accepted', body: { generation: 1 } });
    expect(await latestJobInput(seeded.interviewId)).toEqual(frozenInput({
      ...original, aiProvider: current.aiProvider, aiModel: current.aiModel, enableReasoning: true,
    }, 2));
  });
});

async function finishComplete(job: SeededJob, provenance: Record<string, unknown>) {
  const stub = workspaceStub();
  const claimNonce = crypto.randomUUID();
  const claimed = await stub.claimAnalysisJob({ ...fenceOf(job), claimNonce, now: Date.now() });
  expect(claimed.status).toBe('claimed');
  const started = await stub.markAnalysisStarted({
    ...fenceOf(job),
    claimNonce,
    requiredRemainingMs: QUEUED_SYNTHESIS_DEADLINE_MS + ANALYSIS_ATTACH_MARGIN_MS,
    now: Date.now(),
  });
  expect(started.status).toBe('started');
  return stub.finishAnalysisJob({
    ...fenceOf(job),
    claimNonce,
    now: Date.now(),
    outcome: { kind: 'complete', synthesis: SYNTHESIS, provenance: provenance as never },
  });
}

const gatewayProvenance = (provider: 'claude' | 'openai') => ({
  aiProvider: provider,
  aiModel: PROVIDER_MODELS[provider].served,
  requestedAiModel: PROVIDER_MODELS[provider].requested,
  aiTransport: 'cloudflare-gateway',
});

describe('attachment of a result produced through the gateway', () => {
  it('attaches it to a generation of an interview whose consent named no route', async () => {
    const job = await seedJob({ provider: 'claude' });
    expect(await finishComplete(job, gatewayProvenance('claude'))).toEqual({ status: 'written', replayed: false });
    expect(await analysisRow(job.interviewId)).toMatchObject({ status: 'complete' });
  });

  it('refuses a non-literal aiTransport', async () => {
    const job = await seedJob({ provider: 'claude' });
    await finishComplete(job, { ...gatewayProvenance('claude'), aiTransport: 'vercel' });
    expect(await jobRow(job.jobId)).toMatchObject({ state: 'failed', failure_kind: 'invalid-output' });
  });

  it('projects aiTransport onto the interview', async () => {
    const job = await seedJob({ provider: 'openai', disclosedTransport: 'cloudflare-gateway' });
    expect(await finishComplete(job, gatewayProvenance('openai'))).toEqual({ status: 'written', replayed: false });
    const row = await analysisRow(job.interviewId);
    expect(JSON.parse(row?.provenance_json ?? 'null')).toEqual(gatewayProvenance('openai'));
    expect(await workspaceStub().getInterview({ interviewId: job.interviewId }))
      .toMatchObject({ status: 'found', interview: { aiTransport: 'cloudflare-gateway', aiModel: PROVIDER_MODELS.openai.served } });
  });
});

describe('rows written before the gateway transport', () => {
  it('rows without the transport members still read in this build', async () => {
    const job = await seedJob({ provider: 'openai' });
    const input = await latestJobInput(job.interviewId);
    expect(input).not.toHaveProperty('disclosedTransport');
    await finishComplete(job, {
      aiProvider: 'openai',
      aiModel: PROVIDER_MODELS.openai.served,
      requestedAiModel: PROVIDER_MODELS.openai.requested,
    });
    const read = await workspaceStub().getInterview({ interviewId: job.interviewId });
    expect(read).toMatchObject({ status: 'found', interview: { analysis: { status: 'complete' } } });
    expect((read as { interview: Record<string, unknown> }).interview).not.toHaveProperty('aiTransport');
  });
});
