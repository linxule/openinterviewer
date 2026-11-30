import { Coordinate, Field, Notice } from '@/components/ui';
import { cn } from '@/lib/cn';
import { AIModelOption, AIProviderType, ProviderCommitment } from '@/types';
import { Section } from './Section';
import type { ConfigStatus } from './providerStatus';
import type { StudyDraft } from './useStudyDraft';

export interface ProviderSectionProps {
  draft: StudyDraft;
  editing: boolean;
  onEdit: () => void;
  configStatus: ConfigStatus | null;
  configStatusError: string | null;
  isAuthenticated: boolean | null;
  selectedProviderConfigured: boolean;
  selectedModelValid: boolean;
  providerOptions: ReadonlyArray<{ id: AIProviderType; label: string; desc: string }>;
  selectedProviderName: string;
  selectedProviderModels: readonly AIModelOption[];
  isCustomOpenRouterModel: boolean;
  onOpenSelfHost: () => void;
}

/**
 * The consent notice's promise about the provider (lib/providerCommitment.ts).
 * Participants read the matching sentence in Consent.tsx.
 */
export const COMMITMENT_OPTIONS: ReadonlyArray<{ id: ProviderCommitment; label: string; desc: string; summary: string }> = [
  {
    id: 'fixed',
    label: 'Only this provider and model',
    desc: 'The consent notice names this provider and model. Interviews can be re-analyzed only with them; after a switch, set the study back to analyze earlier interviews.',
    summary: 'only this provider and model',
  },
  {
    id: 'may-change',
    label: 'The provider or model may change',
    desc: 'The consent notice names this provider and says you may later analyze responses with a different provider or model.',
    summary: 'the provider or model may change',
  },
];

function NoProviderConfiguredNotice({ providerOptions }: { providerOptions: ReadonlyArray<unknown> }) {
  if (providerOptions.length !== 0) return null;
  return (
    <Notice tone="error" eyebrow="No provider configured">
      <p className="mt-1 text-[13px] text-ink-700">
        No AI provider keys are configured for this installation.
      </p>
    </Notice>
  );
}

function InvalidModelNotice({ selectedModelValid, aiProvider, selectedProviderName }: {
  selectedModelValid: boolean;
  aiProvider: AIProviderType;
  selectedProviderName: string;
}) {
  if (selectedModelValid) return null;
  return (
    <Notice tone="error" role="alert">
      <p className="text-[13px] text-ink-700">
        {aiProvider === 'openrouter'
          ? 'Enter a valid OpenRouter provider/model slug. Automatic routing is not supported.'
          : `Choose a ${selectedProviderName} model.`}
      </p>
    </Notice>
  );
}

function CheckingProvidersNotice({ isAuthenticated, configStatus, configStatusError }: {
  isAuthenticated: boolean | null;
  configStatus: ConfigStatus | null;
  configStatusError: string | null;
}) {
  if (!(isAuthenticated === true && !configStatus && !configStatusError)) return null;
  return (
    <Notice tone="neutral" role="status">
      <p className="text-[13px] text-ink-700">Checking configured AI providers…</p>
    </Notice>
  );
}

function ProviderUnavailableNotice({
  isAuthenticated,
  configStatus,
  configStatusError,
  selectedProviderConfigured,
  selectedProviderId,
  selectedProviderName,
  onOpenSelfHost,
}: {
  isAuthenticated: boolean | null;
  configStatus: ConfigStatus | null;
  configStatusError: string | null;
  selectedProviderConfigured: boolean;
  selectedProviderId: AIProviderType;
  selectedProviderName: string;
  onOpenSelfHost: () => void;
}) {
  if (!(isAuthenticated === true && (configStatusError || (configStatus && !selectedProviderConfigured)))) return null;
  return (
    <Notice tone="error" role="alert">
      <h4 className="text-[13px] font-semibold text-ink-900">
        {configStatusError ? 'Provider availability could not be verified' : `${selectedProviderName} is not available`}
      </h4>
      <p className="mt-1 text-[13px] text-ink-700">
        {configStatusError
          ? configStatusError
          : <>This installation has no {selectedProviderName} key. The operator adds it with <code className="font-mono text-ink-900">npm run setup:cloudflare -- update --add-provider-key {selectedProviderId} --yes</code>; no redeploy is needed. Choose another provider meanwhile.</>}
      </p>
      {!configStatusError && configStatus && (
        <button
          type="button"
          onClick={onOpenSelfHost}
          className="mt-3 font-sans text-[13px] font-medium text-action underline underline-offset-2"
        >
          Open self-host setup guide
        </button>
      )}
    </Notice>
  );
}

export function ProviderSection({
  draft,
  editing,
  onEdit,
  configStatus,
  configStatusError,
  isAuthenticated,
  selectedProviderConfigured,
  selectedModelValid,
  providerOptions,
  selectedProviderName,
  selectedProviderModels,
  isCustomOpenRouterModel,
  onOpenSelfHost,
}: ProviderSectionProps) {
  // A study saved with a model this release does not list keeps it: the
  // provider, not this list, decides whether it is still served.
  const isUnlistedNativeModel = draft.aiProvider !== 'openrouter'
    && !!draft.aiModel
    && !selectedProviderModels.some(model => model.id === draft.aiModel);
  // The four fail-closed status blocks are not editing affordances: they
  // render byte-identically in both read and edit mode.
  const statusBlocks = (
    <>
      <NoProviderConfiguredNotice providerOptions={providerOptions} />
      <InvalidModelNotice
        selectedModelValid={selectedModelValid}
        aiProvider={draft.aiProvider}
        selectedProviderName={selectedProviderName}
      />
      <CheckingProvidersNotice
        isAuthenticated={isAuthenticated}
        configStatus={configStatus}
        configStatusError={configStatusError}
      />
      <ProviderUnavailableNotice
        isAuthenticated={isAuthenticated}
        configStatus={configStatus}
        configStatusError={configStatusError}
        selectedProviderConfigured={selectedProviderConfigured}
        selectedProviderId={draft.aiProvider}
        selectedProviderName={selectedProviderName}
        onOpenSelfHost={onOpenSelfHost}
      />
    </>
  );

  return (
    <Section
      id="ai-provider"
      label="AI Provider"
      editing={editing}
      onEdit={onEdit}
      description={
        <>
          Choose which AI model powers your interviews
          {configStatus?.aiTransport === 'cloudflare-gateway' ? ' through Cloudflare AI Gateway.' : '.'}
        </>
      }
      read={
        <div className="space-y-2">
          <Coordinate className="block">{selectedProviderName} · {draft.aiModel}</Coordinate>
          <Coordinate className="block">
            participants told: {COMMITMENT_OPTIONS.find(option => option.id === draft.aiProviderCommitment)?.summary}
          </Coordinate>
          <Coordinate className="block">interviewer reasoning: {draft.enableReasoning ? 'medium' : 'low'}</Coordinate>
          {statusBlocks}
        </div>
      }
    >
      <div className="space-y-2">
        <NoProviderConfiguredNotice providerOptions={providerOptions} />
        {providerOptions.map((option) => {
          const selected = draft.aiProvider === option.id;
          return (
            <label
              key={option.id}
              className={cn(
                'flex cursor-pointer items-start gap-3 border-l-2 py-3 pl-4',
                selected ? 'border-l-action bg-paper-2' : 'border-l-transparent hover:bg-paper-2/50'
              )}
            >
              <input
                type="radio"
                name="aiProvider"
                checked={selected}
                onChange={() => draft.selectProvider(option.id)}
                className="mt-1 accent-action"
              />
              <div>
                <div className="font-sans text-[15px] font-medium text-ink-900">{option.label}</div>
                <div className="font-sans text-[13px] text-ink-500">{option.desc}</div>
                {option.id === 'openrouter' ? (
                  <div className="mt-1 font-sans text-[13px] text-ink-500">
                    Requests go to OpenRouter and a ZDR-compatible upstream inference provider selected for the model.
                  </div>
                ) : null}
              </div>
            </label>
          );
        })}
      </div>

      {/* Model Selection */}
      <Field
        label="Model"
        htmlFor="study-ai-model"
        hint={
          selectedProviderModels.find(model => model.id === draft.aiModel)?.desc
            || (isCustomOpenRouterModel
              ? 'Custom OpenRouter model; privacy and structured-output requirements still fail closed at request time.'
              : '')
        }
      >
        <select
          value={isCustomOpenRouterModel ? '__custom__' : draft.aiModel}
          onChange={(event) => {
            draft.setAiModel(event.target.value === '__custom__' ? '' : event.target.value);
          }}
          className="w-full"
        >
          {isUnlistedNativeModel ? (
            <option value={draft.aiModel}>{draft.aiModel} (saved; not one of the listed models)</option>
          ) : null}
          {selectedProviderModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}
            </option>
          ))}
          {draft.aiProvider === 'openrouter' ? <option value="__custom__">Custom provider/model ID…</option> : null}
        </select>
      </Field>

      {draft.aiProvider === 'openrouter' && isCustomOpenRouterModel ? (
        <div className="space-y-1">
          <label
            htmlFor="study-openrouter-custom-model"
            className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-500"
          >
            OpenRouter model ID
          </label>
          <input
            id="study-openrouter-custom-model"
            type="text"
            value={draft.aiModel}
            maxLength={200}
            onChange={(event) => draft.setAiModel(event.target.value)}
            aria-invalid={!selectedModelValid}
            aria-describedby="study-openrouter-model-help"
            placeholder="provider/model"
            autoComplete="off"
            className="w-full bg-paper-2 border border-ink-300 rounded-sm px-3 py-2 text-ink-900 font-sans"
          />
          <p
            id="study-openrouter-model-help"
            className="text-[13px] text-ink-500"
          >
            Use a provider/model slug of at most 200 characters. Automatic routing is not supported.
          </p>
        </div>
      ) : null}

      <fieldset className="space-y-2">
        <legend className="font-sans text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-500">
          What participants are told
        </legend>
        {COMMITMENT_OPTIONS.map((option) => {
          const selected = draft.aiProviderCommitment === option.id;
          return (
            <label
              key={option.id}
              className={cn(
                'flex cursor-pointer items-start gap-3 border-l-2 py-3 pl-4',
                selected ? 'border-l-action bg-paper-2' : 'border-l-transparent hover:bg-paper-2/50'
              )}
            >
              <input
                type="radio"
                name="aiProviderCommitment"
                checked={selected}
                onChange={() => draft.setAiProviderCommitment(option.id)}
                className="mt-1 accent-action"
              />
              <div>
                <div className="font-sans text-[15px] font-medium text-ink-900">{option.label}</div>
                <div className="font-sans text-[13px] text-ink-500">{option.desc}</div>
              </div>
            </label>
          );
        })}
      </fieldset>

      <Field
        label="Interviewer reasoning"
        htmlFor="study-reasoning-mode"
        hint={`How much the AI reasons before each reply to a participant. Low keeps replies quick; medium can improve follow-up questions and makes each reply slower and costlier. Analysis always runs at medium.${isCustomOpenRouterModel ? ' This setting does not apply to a custom OpenRouter model, which runs at its own default.' : ''}`}
      >
        <select
          value={draft.enableReasoning ? 'medium' : 'low'}
          onChange={(e) => draft.setEnableReasoning(e.target.value === 'medium')}
          className="w-full"
        >
          <option value="low">Low (default)</option>
          <option value="medium">Medium</option>
        </select>
      </Field>

      <InvalidModelNotice
        selectedModelValid={selectedModelValid}
        aiProvider={draft.aiProvider}
        selectedProviderName={selectedProviderName}
      />
      <CheckingProvidersNotice
        isAuthenticated={isAuthenticated}
        configStatus={configStatus}
        configStatusError={configStatusError}
      />
      <ProviderUnavailableNotice
        isAuthenticated={isAuthenticated}
        configStatus={configStatus}
        configStatusError={configStatusError}
        selectedProviderConfigured={selectedProviderConfigured}
        selectedProviderId={draft.aiProvider}
        selectedProviderName={selectedProviderName}
        onOpenSelfHost={onOpenSelfHost}
      />
    </Section>
  );
}
