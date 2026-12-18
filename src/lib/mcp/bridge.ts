import { utf8Bytes } from '@/lib/byteSize';
import { getAppBaseUrl } from '@/lib/appBaseUrl';
import { sha256Hex } from '@/lib/digest';
import { recoverInterruptedAnswer } from '@/lib/exploration/server';
import { PROVIDER_KEY_NAMES } from '@/lib/providerRegistry';
import type { AIProviderKeys } from '@/lib/providers';
import { resolveProviderRoute } from '@/lib/providers/endpoint';
import { MAX_STIMULUS_HTML_BYTES } from '@/lib/protocol/types';
import { tryDraft, validateTryDraft } from '@/lib/reading/tryDraft';
import { chargePersonAiBudget } from '@/lib/reading/routeActor';
import { askWholeTranscripts, generateFollowupFromComparison, listTranscriptQuestions, saveTranscriptQuestion } from '@/lib/reading/studyActions';
import type { PersonActor } from '@/lib/researcherActor';
import { personAiCounters } from '@/lib/researcherAiBudget';
import { deploymentNotReadyResponse } from '@/lib/runtime/readinessGate';
import { currentWorkerInvocation, type WorkerEnv } from '@/lib/runtime/workerInvocation';
import { createDurableWorkspaceMethods, createDurableWorkspaceStore } from '@/lib/storage/durableObject';
import { METHODS, RESEARCHER_RPC_METHODS, type MethodInput, type ResearcherRpcMethod, type WorkspaceMethods } from '@/lib/storage/methods';
import { durableWorkspaceSettings, WorkspaceStoreUnavailableError } from '@/lib/storage/resolve';
import { OPERATION_STATES, type WorkspaceStorePort } from '@/lib/storage/types';
import { hasLoneSurrogate, STIMULUS_ID } from '@/lib/stimulus/bridge';
import { maintenanceClass, operationByName, type Operation } from './catalog';
import type { Composed } from './contracts';
import { readStimulusSlice, readStudyExport, type ArtifactInput } from './export';
import type { OperationCall, OperationCallOptions } from './sandbox';

const isRpc = (name: Operation): name is ResearcherRpcMethod => Object.hasOwn(RESEARCHER_RPC_METHODS, name);

// Same non-empty secret rule and Worker env precedence as routeActor.ts.
function providerKeysFromEnv(env: WorkerEnv): AIProviderKeys {
  const inWorker = currentWorkerInvocation() !== null;
  const secret = (name: string): string | null => {
    const raw = env[name] ?? (inWorker ? undefined : process.env[name]);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  };
  const routeSource = inWorker ? env : { ...process.env, ...env };
  const route = resolveProviderRoute(routeSource);
  return {
    geminiApiKey: secret(PROVIDER_KEY_NAMES.gemini),
    anthropicApiKey: secret(PROVIDER_KEY_NAMES.claude),
    openaiApiKey: secret(PROVIDER_KEY_NAMES.openai),
    openrouterApiKey: secret(PROVIDER_KEY_NAMES.openrouter),
    ...(route.ok ? { route: route.route } : {}),
  };
}

// A bridge is scoped to one verified person and request. Store clients are
// lazy: search, skills and pure execute programs do not need a workspace.
export function researcherBridge(actor: PersonActor, env: WorkerEnv): OperationCall {
  let settings: ReturnType<typeof durableWorkspaceSettings> | undefined;
  let methods: WorkspaceMethods | undefined;
  let workspace: WorkspaceStorePort | undefined;
  return async (operation: string, input: Record<string, unknown> = {}, options?: OperationCallOptions) => {
    const spec = operationByName(operation);
    if (!spec) throw new TypeError('Unknown researcher operation');
    if (spec.writes && deploymentNotReadyResponse('/mcp')) return { status: 'unavailable', code: 'DEPLOYMENT_NOT_READY' };
    const { actor: _actor, now: _now, budget: _budget, ...fields } = input;
    const name = spec.name;
    try {
      settings ??= durableWorkspaceSettings();
      methods ??= createDurableWorkspaceMethods(settings);
      if (isRpc(name)) {
        // The object applies METHODS[name].operationClass and project authority
        // inside the transaction, including during maintenance transitions.
        const meta = METHODS[name];
        const now = Date.now();
        if (name === 'createLink') {
          const origin = getAppBaseUrl({ APP_BASE_URL: typeof env.APP_BASE_URL === 'string' ? env.APP_BASE_URL : undefined });
          const reply = await methods.createLink({ ...fields as Omit<MethodInput<'createLink'>, 'actor' | 'now'>, actor, now });
          return reply.status === 'created' ? { status: 'created', link: reply.link, url: `${origin}/p/${reply.code}` } : reply;
        }
        if (name === 'whoAmI') {
          const reply = await methods.whoAmI({ actor });
          return reply.status === 'unknown' ? { ...reply, email: actor.email } : reply;
        }
        const server = meta.inject === 'budget'
          ? { actor, now, budget: { counters: await personAiCounters(actor.email, meta.budgetOp) } }
          : meta.inject === 'now' ? { actor, now } : { actor };
        const send = methods[name] as (input: unknown) => Promise<{ status: string }>;
        return await send({ ...fields, ...server });
      }
      if (name === 'tryStudy') {
        workspace ??= createDurableWorkspaceStore(settings);
        const store = workspace;
        const ready = await store.readiness();
        if (ready.status !== 'ready') return ready;
        if (!OPERATION_STATES[maintenanceClass(name)].includes(ready.maintenance)) return { status: 'held', reason: 'maintenance' };
        const parsed = validateTryDraft(fields);
        if (!parsed.ok) return parsed.outcome;
        const studyId = typeof fields.studyId === 'string' && fields.studyId.length > 0 ? fields.studyId : undefined;
        return await tryDraft({
          actor,
          ...(studyId ? { studyId } : {}),
          methods,
          keys: providerKeysFromEnv(env),
          chargeBudget: operation => chargePersonAiBudget(store, operation, actor),
          draft: parsed.value,
          ...(options?.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
          ...(options?.signal !== undefined ? { signal: options.signal } : {}),
        });
      }
      const { studyId } = fields;
      if (typeof studyId !== 'string' || !studyId) return { status: 'invalid' };
      if (name === 'readStudyExport') return await readStudyExport(methods, actor, fields as ArtifactInput);
      if (name === 'readStudyStimulus') return await readStimulusSlice(methods, actor, studyId, fields as { stimulusId: string; offset?: number; limit?: number });
      workspace ??= createDurableWorkspaceStore(settings);
      const store = workspace;
      if (spec.writes) {
        const ready = await store.readiness();
        if (ready.status !== 'ready') return ready;
        if (!OPERATION_STATES[maintenanceClass(name)].includes(ready.maintenance)) return { status: 'held', reason: 'maintenance' };
      }
      const notebook = store.exploration(actor);
      const ctx = { actor, studyId, methods, notebook, receiptSecret: settings.rateLimitSalt };
      switch (name) {
        case 'listExplorations': return await listTranscriptQuestions(ctx);
        case 'getExploration': {
          if (typeof fields.answerId !== 'string') return { status: 'invalid' };
          const study = await methods.readStudy({ actor, studyId });
          if (study.status !== 'found') return study;
          const answer = await notebook.get({ studyId, answerId: fields.answerId });
          if (answer.status === 'study-not-found') return { status: 'not-found' };
          return answer.status === 'found' ? { status: 'found', answer: await recoverInterruptedAnswer(notebook, answer.answer) } : answer;
        }
        case 'saveAskReceipt': return await saveTranscriptQuestion({ ...ctx, answer: fields.answer, saveReceipt: fields.saveReceipt });
        case 'putStudyStimulus': {
          const { html, stimulusId } = fields;
          if (typeof html !== 'string' || html.trim() === '' || html.includes('\0') || hasLoneSurrogate(html)) {
            return { status: 'invalid' };
          }
          if (stimulusId !== undefined && (typeof stimulusId !== 'string' || !STIMULUS_ID.test(stimulusId))) {
            return { status: 'invalid' };
          }
          if (utf8Bytes(html) > MAX_STIMULUS_HTML_BYTES) return { status: 'too-large' };
          const sha256 = await sha256Hex(html);
          // The store mints content-addressed `stim-<sha256 prefix>` IDs (or deduplicates)
          // and returns the canonical stimulusId; input stimulusId is validated above.
          const stored = await methods.putStudyStimulus({ actor, studyId, html, now: Date.now() });
          return stored.status === 'stored' && stored.sha256 !== sha256 ? { status: 'unavailable' } : stored;
        }
        case 'askStudy': {
          const { groups, ...input } = fields as Composed['askStudy']['input'];
          return await askWholeTranscripts({
            ...input, ...(groups ? { groups } : {}), ...ctx,
            keys: providerKeysFromEnv(env), chargeBudget: () => chargePersonAiBudget(store, 'exploration', actor),
          } as Parameters<typeof askWholeTranscripts>[0]);
        }
        case 'draftFollowupStudy': {
          const { crossCaseId, patternId, idempotencyKey } = fields;
          if (![crossCaseId, patternId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 200) ||
            typeof idempotencyKey !== 'string') return { status: 'invalid' };
          return await generateFollowupFromComparison({
            actor, studyId, methods, crossCaseId: crossCaseId as string, patternId: patternId as string, idempotencyKey,
            drafts: store.followupDraft(actor), keys: providerKeysFromEnv(env), chargeBudget: () => chargePersonAiBudget(store, 'followup', actor),
          });
        }
      }
    } catch (error) {
      // No raw exception from storage or a provider crosses the research surface.
      return { status: error instanceof WorkspaceStoreUnavailableError || !spec.writes ? 'unavailable' : 'ambiguous' };
    }
  };
}
