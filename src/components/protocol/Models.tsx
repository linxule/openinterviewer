'use client';

import { useState } from 'react';
import { Button, ChoiceList, Coordinate, Facts, useFocusNext } from '@/components/ui';
import type { ModelChoice, Protocol } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER, PROVIDER_MODELS, PROVIDER_OPTIONS } from '@/lib/providerRegistry';
import type { AIProviderType } from '@/types';
import { Select, TextField } from './controls';
import type { Change } from './sections';
import { S } from './strings';

/** A model as a researcher reads it: its name, or "a model not in this list" for an identifier typed in. */
export function modelName(choice: ModelChoice): string {
  return PROVIDER_MODELS[choice.provider].find((model) => model.id === choice.model)?.label ?? S.models.unlisted;
}

const providerName = (provider: AIProviderType) => PROVIDER_OPTIONS.find((option) => option.id === provider)?.label ?? provider;

/** The model as a fact under its sentence: the identifier sent to the service, and the service. */
function ModelFact({ choice }: { choice: ModelChoice }) {
  return (
    <p><Facts items={[<Coordinate key="id">{choice.model}</Coordinate>, providerName(choice.provider)]} /></p>
  );
}

/**
 * Which model conducts the live interview, in a plain sentence: "The interviewer
 * uses Gemini 4 Neon." The identifier is shown as a fact under the sentence. A
 * researcher changes it by choosing among named models, in place. Analysis
 * models belong to Analysis protocol.
 */
export function Models({ draft, change, canEdit }: { draft: Protocol; change: Change; canEdit: boolean }) {
  const [choosing, setChoosing] = useState(false);
  const focusChange = useFocusNext<'change'>(() => document.getElementById('interviewer-model-change'));
  const choice = draft.models.interview;
  const sentence = S.models.one.interview(modelName(choice));

  const choose = (next: ModelChoice) =>
    change((d) => ({
      ...d,
      models: { ...d.models, interview: next },
    }));

  return (
    <div className="space-y-2">
      <h3 className="font-sans text-body font-semibold text-ink-900">{S.models.title}</h3>
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <p className="font-sans text-body text-ink-900">{sentence}</p>
          {canEdit && !choosing ? (
            <Button
              id="interviewer-model-change"
              variant="text"
              aria-label={`${S.models.change}, ${S.models.chooseFor.interview.toLowerCase()}`}
              onClick={() => setChoosing(true)}
            >
              {S.models.change}
            </Button>
          ) : null}
        </div>
        <ModelFact choice={choice} />
        {canEdit && choosing ? (
          <ModelPicker
            legend={S.models.chooseFor.interview}
            value={choice}
            onChoose={choose}
            onDone={() => {
              focusChange('change');
              setChoosing(false);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

const OTHER = 'other';

/**
 * One model, chosen: the named models of each service as one radio group, then
 * a way to type an identifier the list lacks. The protocol's interviewer model
 * and a place that asks one model for one run (a new reading) use the same list.
 */
export function ModelPicker({ legend, value, onChoose, onDone }: {
  legend: string;
  value: ModelChoice;
  onChoose: (choice: ModelChoice) => void;
  onDone: () => void;
}) {
  const listed = PROVIDER_MODELS[value.provider].some((model) => model.id === value.model);
  const [other, setOther] = useState(!listed);
  const key = (choice: ModelChoice) => `${choice.provider}\u0000${choice.model}`;
  const choose = (picked: string) => {
    if (picked === OTHER) return setOther(true);
    const [provider, model] = picked.split('\u0000') as [AIProviderType, string];
    setOther(false);
    onChoose({ provider, model });
  };
  return (
    <div className="mt-2 space-y-3 pl-4">
      <ChoiceList
        legend={legend}
        hideLegend
        value={other ? OTHER : key(value)}
        onChange={choose}
        groups={[
          ...PROVIDER_OPTIONS.map((provider) => ({
            label: provider.label,
            options: PROVIDER_MODELS[provider.id].map((model) => ({
              value: key({ provider: provider.id, model: model.id }),
              label: model.label,
              description: model.desc,
            })),
          })),
          { options: [{ value: OTHER, label: S.models.other }] },
        ]}
      >
        {other ? (
          <div className="grid gap-3 pl-7 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Select
              label={S.models.otherProvider}
              value={value.provider}
              options={PROVIDER_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
              onChange={(provider) => onChoose({ provider, model: DEFAULT_MODEL_BY_PROVIDER[provider] })}
            />
            <TextField id="interviewer-model-id" mono label={S.models.otherId} value={value.model} onChange={(model) => onChoose({ ...value, model })} />
          </div>
        ) : null}
      </ChoiceList>
      <Button variant="text" onClick={onDone}>{S.actions.done}</Button>
    </div>
  );
}
