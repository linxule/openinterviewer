'use client';

import { useState } from 'react';
import { Button, ChoiceList, Coordinate, Facts } from '@/components/ui';
import { JOBS, type Job, type ModelChoice, type Protocol } from '@/lib/protocol/types';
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

const same = (a: ModelChoice, b: ModelChoice) => a.provider === b.provider && a.model === b.model;

/** True when every job uses one model, which is the ordinary case. */
export const oneModel = (draft: Protocol) => JOBS.every((job) => same(draft.models[job], draft.models.interview));

/** The model as a fact under its sentence: the identifier sent to the service, and the service. */
function ModelFact({ choice }: { choice: ModelChoice }) {
  return (
    <p><Facts items={[<Coordinate key="id">{choice.model}</Coordinate>, providerName(choice.provider)]} /></p>
  );
}

/**
 * Which model does what, in sentences: "The interviewer and every reading use
 * Gemini 4 Neon." The identifier is shown as a fact under the sentence. A
 * researcher changes it by choosing among named models, in place.
 */
export function Models({ draft, change, canEdit }: { draft: Protocol; change: Change; canEdit: boolean }) {
  const [perJob, setPerJob] = useState(() => !oneModel(draft));
  const [choosing, setChoosing] = useState<Job | 'all' | null>(null);
  const rows: { key: Job | 'all'; sentence: string; choice: ModelChoice }[] = perJob
    ? JOBS.map((job) => ({ key: job, sentence: S.models.one[job](modelName(draft.models[job])), choice: draft.models[job] }))
    : [{ key: 'all', sentence: S.models.allSame(modelName(draft.models.interview)), choice: draft.models.interview }];

  const choose = (key: Job | 'all', choice: ModelChoice) =>
    change((d) => ({
      ...d,
      models: key === 'all'
        ? Object.fromEntries(JOBS.map((job) => [job, choice])) as Protocol['models']
        : { ...d.models, [key]: choice },
    }));

  return (
    <div className="space-y-3">
      <h3 className="font-sans text-body font-semibold text-ink-900">{S.models.title}</h3>
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.key} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <p className="font-sans text-body text-ink-900">{row.sentence}</p>
              {canEdit && choosing !== row.key ? (
                <Button variant="text" aria-label={`${S.models.change}, ${S.models.chooseFor[row.key].toLowerCase()}`} onClick={() => setChoosing(row.key)}>
                  {S.models.change}
                </Button>
              ) : null}
            </div>
            <ModelFact choice={row.choice} />
            {canEdit && choosing === row.key ? (
              <ModelPicker
                legend={S.models.chooseFor[row.key]}
                value={row.choice}
                onChoose={(choice) => choose(row.key, choice)}
                onDone={() => setChoosing(null)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {canEdit && (!perJob || oneModel(draft)) ? (
        <Button variant="text" onClick={() => { setPerJob(!perJob); setChoosing(null); }}>
          {perJob ? S.models.oneForAll : S.models.eachPart}
        </Button>
      ) : null}
    </div>
  );
}

const OTHER = 'other';

/**
 * One model, chosen: the named models of each service as one radio group, then
 * a way to type an identifier the list lacks. The protocol's per-job rows and
 * a place that asks one model for one run (a new reading) use the same list.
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
            <TextField mono label={S.models.otherId} hint={S.models.otherIdHint} value={value.model} onChange={(model) => onChoose({ ...value, model })} />
          </div>
        ) : null}
      </ChoiceList>
      <Button variant="text" onClick={onDone}>{S.actions.done}</Button>
    </div>
  );
}
