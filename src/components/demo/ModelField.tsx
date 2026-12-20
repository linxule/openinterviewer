import { Button, Coordinate, ModelEffortField } from '@/components/ui';
import { DEFAULT_MODEL_BY_PROVIDER } from '@/lib/providerRegistry';
import {
  buildEffortOptions,
  buildModelGroupsWithCatalog,
  coerceEffortForModel,
  resolveSupportedEfforts,
} from '@/lib/providers/catalogTypes';
import { REASONING_EFFORT_LABELS, type ReasoningEffort } from '@/lib/providers/effort';
import { S as APS } from '@/components/analysisProtocol/strings';
import type { DemoModelSetting } from './study';

// Built from the curated provider lists alone: the demo reads no provider listing.
const DEMO_MODEL_GROUPS = buildModelGroupsWithCatalog(null);

/** A model and its thinking level, chosen in place; a new model keeps the thinking level when it supports it. */
export function DemoModelField({ idPrefix, modelLabel, setting, fallbackEffort, onChange }: {
  idPrefix: string;
  modelLabel: string;
  setting: DemoModelSetting;
  /** The thinking level a new model takes when it does not support the current one. */
  fallbackEffort: ReasoningEffort;
  onChange: (next: DemoModelSetting) => void;
}) {
  return (
    <ModelEffortField
      idPrefix={idPrefix}
      modelLabel={modelLabel}
      effortLabel="Thinking"
      provider={setting.provider}
      model={setting.name}
      effort={setting.reasoning}
      groups={DEMO_MODEL_GROUPS}
      efforts={buildEffortOptions(resolveSupportedEfforts(null, setting.provider, setting.name))}
      defaultModelForProvider={(provider) => DEFAULT_MODEL_BY_PROVIDER[provider]}
      onModelChange={({ provider, model }) => onChange({
        provider,
        name: model,
        reasoning: coerceEffortForModel(setting.reasoning, resolveSupportedEfforts(null, provider, model), fallbackEffort),
      })}
      onEffortChange={(reasoning) => onChange({ ...setting, reasoning })}
    />
  );
}

/**
 * A settled stage's model and thinking level, each a way straight to its
 * control: `onOpen` opens the stage with focus on the model (or thinking) select.
 */
export function ModelShortcuts({ task, setting, onOpen }: {
  /** What the model is for, in the controls' names: "interviewer", "interview readings". */
  task: string;
  setting: DemoModelSetting;
  onOpen: (control: 'model' | 'effort') => void;
}) {
  const thinking = `${REASONING_EFFORT_LABELS[setting.reasoning]} thinking`;
  return (
    <>
      <Button type="button" variant="text" aria-label={APS.models.editModelShortcut(task, setting.name)} onClick={() => onOpen('model')}>
        <Coordinate className="text-inherit">{setting.name}</Coordinate>
      </Button>
      {' · '}
      <Button type="button" variant="text" aria-label={APS.models.editThinkingShortcut(task, thinking)} onClick={() => onOpen('effort')}>
        {thinking}
      </Button>
    </>
  );
}
