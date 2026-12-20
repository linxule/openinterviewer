// Queue consumer for durable analysis runs. Provider execution happens here,
// outside the Durable Object and outside any transaction. The provider is
// called only after the object durably confirms this invocation's start
// marker; every handled message is explicitly acknowledged, and a caught
// provider failure never retries the batch.

import {
  ANALYSIS_ATTACH_MARGIN_MS,
  QUEUED_SYNTHESIS_DEADLINE_MS,
  validateAnalysisMessage,
  type AnalysisRunMessageV1,
} from '../../src/lib/storage/analysisProtocol';
import type { MethodTypes, RunOutcome } from '../../src/lib/storage/methods';
import type { WorkspaceStore } from '../workspace/WorkspaceStore';
import {
  executeQueuedRun,
  loadQueuedRunProvider,
  providerKeyFromEnv,
  type StructuredRunner,
} from './execute';
import { providerEndpoint, resolveProviderRoute } from '../../src/lib/providers/endpoint';
import { logJobEvent } from './telemetry';

export type ConsumerEnv = {
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  WORKSPACE_ID?: string;
  WORKSPACE_JURISDICTION?: string;
  ANALYSIS_RECOVERY_EPOCH?: string;
  [key: string]: unknown;
};

export type ConsumerOptions = {
  /** Run deadline; production always uses QUEUED_SYNTHESIS_DEADLINE_MS. */
  synthesisDeadlineMs?: number;
};

/** Transport retry after an unconfirmed RPC; no provider request was made. */
export const TRANSPORT_RETRY_DELAY_SECONDS = 30;

type Disposition = 'ack' | 'retry';

/** The consumer-only RPCs; results are plain structured-clone data. */
type JobRpc = {
  claimRun(input: MethodTypes['claimRun']['input']): Promise<MethodTypes['claimRun']['reply']>;
  startRun(input: MethodTypes['startRun']['input']): Promise<MethodTypes['startRun']['reply']>;
  settleRun(input: MethodTypes['settleRun']['input']): Promise<MethodTypes['settleRun']['reply']>;
};

export async function handleAnalysisBatch(
  batch: MessageBatch<unknown>,
  env: ConsumerEnv,
  ctx: ExecutionContext,
  options: ConsumerOptions = {},
): Promise<void> {
  void ctx;
  for (const message of batch.messages) {
    await handleMessage(message, env, options);
  }
}

async function handleMessage(message: Message<unknown>, env: ConsumerEnv, options: ConsumerOptions): Promise<void> {
  const validation = validateAnalysisMessage(message.body);
  if (validation.status === 'unknown-version') {
    // Retried to the dead-letter queue for operator diagnosis; never executed.
    logJobEvent({ operation: 'consume', reason: 'dead-letter' });
    message.retry();
    return;
  }
  if (validation.status === 'invalid') {
    logJobEvent({ operation: 'consume', reason: 'message-invalid' });
    message.ack();
    return;
  }
  const item = validation.message;
  if (item.workspaceId !== env.WORKSPACE_ID) {
    logJobEvent({ operation: 'consume', reason: 'workspace-identity-mismatch' });
    message.ack();
    return;
  }
  if (item.recoveryEpoch !== env.ANALYSIS_RECOVERY_EPOCH) {
    logJobEvent({ operation: 'consume', reason: 'epoch-mismatch' });
    message.ack();
    return;
  }
  const progress = { providerStarted: false };
  let disposition: Disposition;
  try {
    disposition = await processRun(item, env, options, progress);
  } catch (error) {
    // Unexpected fault. Before the start marker nothing was paid for: retry
    // the transport. After it, the started run's lease watchdog covers it.
    logJobEvent({ operation: 'consume', reason: 'unknown-outcome', error });
    disposition = progress.providerStarted ? 'ack' : 'retry';
  }
  if (disposition === 'ack') message.ack();
  else message.retry({ delaySeconds: TRANSPORT_RETRY_DELAY_SECONDS });
}

function workspaceStub(env: ConsumerEnv): JobRpc {
  const jurisdiction = env.WORKSPACE_JURISDICTION;
  const namespace = typeof jurisdiction === 'string' && jurisdiction !== ''
    ? env.WORKSPACE_STORE.jurisdiction(jurisdiction as DurableObjectJurisdiction)
    : env.WORKSPACE_STORE;
  return namespace.getByName(env.WORKSPACE_ID as string) as unknown as JobRpc;
}

/**
 * One RPC plus at most one replay with the same identity. A fresh stub is used
 * for the replay because a stub can be left broken by the failure.
 */
async function withOneReplay<T>(call: (stub: JobRpc) => Promise<T>, env: ConsumerEnv): Promise<{ ok: true; value: T } | { ok: false }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return { ok: true, value: await call(workspaceStub(env)) };
    } catch {
      // Unknown outcome: replay once with the same nonce and inputs.
    }
  }
  return { ok: false };
}

async function processRun(
  run: AnalysisRunMessageV1,
  env: ConsumerEnv,
  options: ConsumerOptions,
  progress: { providerStarted: boolean },
): Promise<Disposition> {
  const claimNonce = crypto.randomUUID();
  const deadlineMs = options.synthesisDeadlineMs ?? QUEUED_SYNTHESIS_DEADLINE_MS;
  const fence = { runId: run.runId, recoveryEpoch: run.recoveryEpoch, claimNonce };

  const claim = await withOneReplay(
    (stub) => stub.claimRun({ ...fence, now: Date.now(), supportsGroups: true, supportsEffort: true }),
    env,
  );
  if (!claim.ok) {
    logJobEvent({ operation: 'claim', reason: 'unknown-outcome' });
    return 'retry';
  }
  const claimed = claim.value;
  switch (claimed.status) {
    case 'claimed':
      break;
    case 'unavailable':
      logJobEvent({ operation: 'claim', reason: 'unavailable' });
      return 'retry';
    case 'corrupt':
      logJobEvent({ operation: 'claim', reason: 'corrupt-record' });
      return 'ack';
    case 'held':
      logJobEvent({ operation: 'claim', reason: 'maintenance-hold' });
      return 'ack';
    case 'not-found':
    case 'cancelled':
      logJobEvent({ operation: 'claim', reason: 'not-found' });
      return 'ack';
    case 'busy':
      logJobEvent({ operation: 'claim', reason: 'claim-lost' });
      return 'ack';
    case 'stale':
    case 'terminal':
    case 'invalid':
      logJobEvent({ operation: 'claim', reason: 'generation-stale' });
      return 'ack';
  }

  const modelChoice = claimed.input.kind === 'reading'
    ? claimed.input.protocol.models.reading
    : claimed.input.protocol.models.crossCase;
  const settle = (outcome: RunOutcome) => withOneReplay(
    (stub) => stub.settleRun({ ...fence, now: Date.now(), outcome }),
    env,
  );

  // The route comes from this invocation's env: the Queue path has no
  // readiness gate, so the route (gateway identifiers and token, SDK override
  // variables) is checked here, before any key or adapter.
  const route = resolveProviderRoute(env);
  const key = providerKeyFromEnv(env, modelChoice.provider);
  let provider: StructuredRunner | null = null;
  if (route.ok && key) {
    try {
      provider = await loadQueuedRunProvider(
        modelChoice.provider,
        modelChoice.model,
        key,
        providerEndpoint(modelChoice.provider, route.route),
      );
    } catch {
      provider = null;
    }
  }
  if (!provider || !route.ok) {
    logJobEvent({
      operation: 'execute',
      reason: !route.ok
        ? 'provider-route-invalid'
        : key ? 'provider-failure' : 'provider-key-missing',
      provider: modelChoice.provider,
    });
    const recorded = await settle({ kind: 'failed', failureKind: 'provider' });
    if (!recorded.ok) logJobEvent({ operation: 'finish', reason: 'unknown-outcome' });
    return 'ack';
  }

  const start = await withOneReplay(
    (stub) => stub.startRun({
      ...fence,
      requiredRemainingMs: deadlineMs + ANALYSIS_ATTACH_MARGIN_MS,
      now: Date.now(),
    }),
    env,
  );
  if (!start.ok) {
    logJobEvent({ operation: 'start', reason: 'unknown-outcome' });
    return 'retry';
  }
  switch (start.value.status) {
    case 'started':
      break;
    case 'unavailable':
      logJobEvent({ operation: 'start', reason: 'unavailable' });
      return 'retry';
    case 'lease-expired':
      logJobEvent({ operation: 'start', reason: 'lease-expired' });
      return 'ack';
    case 'held':
      logJobEvent({ operation: 'start', reason: 'maintenance-hold' });
      return 'ack';
    case 'corrupt':
      logJobEvent({ operation: 'start', reason: 'corrupt-record' });
      return 'ack';
    case 'stale':
    case 'invalid':
      logJobEvent({ operation: 'start', reason: 'generation-stale' });
      return 'ack';
  }

  progress.providerStarted = true;
  const startedAt = Date.now();
  const classified = await executeQueuedRun(provider, claimed.input, deadlineMs);
  logJobEvent({
    operation: 'execute',
    ...(classified.reason ? { reason: classified.reason } : {}),
    provider: modelChoice.provider,
    durationMs: Date.now() - startedAt,
  });

  const settled = await settle(classified.outcome);
  if (!settled.ok) {
    logJobEvent({ operation: 'finish', reason: 'unknown-outcome' });
    return 'ack';
  }
  if (settled.value.status !== 'written') {
    const status = settled.value.status === 'invalid' ? 'stale' : settled.value.status;
    logJobEvent({ operation: 'finish', reason: finishReason(status) });
  }
  return 'ack';
}

function finishReason(status: 'too-large' | 'lease-expired' | 'stale' | 'held' | 'corrupt' | 'unavailable') {
  switch (status) {
    case 'too-large':
      return 'too-large' as const;
    case 'lease-expired':
      return 'lease-expired' as const;
    case 'stale':
      return 'generation-stale' as const;
    case 'held':
      return 'maintenance-hold' as const;
    case 'corrupt':
      return 'corrupt-record' as const;
    case 'unavailable':
      return 'unavailable' as const;
  }
}
