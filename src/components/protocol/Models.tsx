'use client';

import { useState } from 'react';
import { Button, ChoiceList } from '@/components/ui';
import type { ModelChoice } from '@/lib/protocol/types';
import { DEFAULT_MODEL_BY_PROVIDER, PROVIDER_MODELS, PROVIDER_OPTIONS } from '@/lib/providerRegistry';
import type { AIProviderType } from '@/types';
import { Select, TextField } from './controls';
import { S } from './strings';

/** A model as a researcher reads it: its name, or "a model not in this list" for an identifier typed in. */
export function modelName(choice: ModelChoice): string {
  return PROVIDER_MODELS[choice.provider].find((model) => model.id === choice.model)?.label ?? S.models.unlisted;
}

const OTHER = 'other';

/**
 * One model, chosen: the named models of each service as one radio group, then
 * a way to type an identifier the list lacks. Used by places that ask a
 * contrasting model for a single reading run (`ReadingSection`).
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
