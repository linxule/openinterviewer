'use client'

import { useState, type ChangeEvent } from 'react'
import { cn } from '@/lib/cn'
import type { AIProviderType } from '@/types'
import { Coordinate } from './Coordinate'
import { Field } from './Field'
import { Label } from './Label'
import { Facts } from './Lines'

export interface ModelOptionItem {
  id: string
  label: string
  desc?: string
}

export interface ModelProviderGroup {
  provider: AIProviderType
  label: string
  models: readonly ModelOptionItem[]
}

export interface EffortOptionItem<E extends string = string> {
  value: E
  label: string
}

export interface ModelEffortFieldProps<E extends string = string> {
  idPrefix: string
  modelLabel?: string
  effortLabel?: string
  provider: AIProviderType
  model: string
  effort: E
  groups: readonly ModelProviderGroup[]
  efforts: readonly EffortOptionItem<E>[]
  defaultModelForProvider?: (provider: AIProviderType) => string
  onModelChange: (next: { provider: AIProviderType; model: string }) => void
  onEffortChange: (effort: E) => void
  canEdit?: boolean
  customLabel?: string
  customProviderLabel?: string
  customModelIdLabel?: string
  unlistedLabel?: string
  className?: string
}

const CUSTOM_MODEL_VALUE = '__custom__'
const MODEL_KEY_SEPARATOR = '\u0000'

function encodeModelValue(provider: AIProviderType, modelId: string): string {
  return `${provider}${MODEL_KEY_SEPARATOR}${modelId}`
}

/**
 * Direct one-row choice of an AI model and its thinking effort, with inline
 * custom service and mono model identifier fields whenever `"Custom model ID…"`
 * or an unlisted identifier is active — zero nested `Change` or `Done` buttons
 * (Law 7). When `canEdit={false}`, renders read-only prose and `Facts` with
 * zero controls (Law 6).
 */
export function ModelEffortField<E extends string = string>({
  idPrefix,
  modelLabel = 'Model',
  effortLabel = 'Thinking',
  provider,
  model,
  effort,
  groups,
  efforts,
  defaultModelForProvider,
  onModelChange,
  onEffortChange,
  canEdit = true,
  customLabel = 'Custom model ID…',
  customProviderLabel = 'Service',
  customModelIdLabel = 'Model identifier',
  unlistedLabel,
  className,
}: ModelEffortFieldProps<E>) {
  // Pinned to the `(provider, model)` pair edited inside custom mode so typing a
  // listed slug or switching Service never unmounts the input mid-edit, while an
  // external reset (such as Discard changes) returns to listed mode cleanly.
  const [customPin, setCustomPin] = useState<{ provider: AIProviderType; model: string } | null>(null)

  const currentGroup = groups.find((group) => group.provider === provider)
  const listedModel = currentGroup?.models.find((item) => item.id === model)
  const isListed = Boolean(listedModel)
  const providerLabel = currentGroup?.label ?? provider

  const currentEffortOption = efforts.find((item) => item.value === effort)
  const currentEffortLabel = currentEffortOption?.label ?? effort

  if (!canEdit) {
    return (
      <div className={cn('space-y-1 font-sans', className)}>
        <Label className="block">{modelLabel}</Label>
        <p className="text-body text-ink-900">
          {listedModel?.label ?? unlistedLabel ?? model}
        </p>
        <p>
          <Facts
            items={[
              model ? <Coordinate key="model">{model}</Coordinate> : null,
              providerLabel,
              `${effortLabel}: ${currentEffortLabel}`,
            ]}
          />
        </p>
      </div>
    )
  }

  const isCustomPinned =
    customPin !== null && customPin.provider === provider && customPin.model === model
  const showCustom = !isListed || isCustomPinned

  const modelSelectId = `${idPrefix}-model`
  const effortSelectId = `${idPrefix}-effort`
  const customProviderId = `${idPrefix}-provider`
  const customModelInputId = `${idPrefix}-model-id`

  const handleModelSelect = (event: ChangeEvent<HTMLSelectElement>) => {
    const picked = event.target.value
    if (picked === CUSTOM_MODEL_VALUE) {
      setCustomPin({ provider, model })
      return
    }
    const sepIndex = picked.indexOf(MODEL_KEY_SEPARATOR)
    if (sepIndex <= 0) return
    const nextProvider = picked.slice(0, sepIndex) as AIProviderType
    const nextModel = picked.slice(sepIndex + 1)
    setCustomPin(null)
    onModelChange({ provider: nextProvider, model: nextModel })
  }

  const handleCustomProviderChange = (nextProvider: AIProviderType) => {
    const fallbackModel =
      defaultModelForProvider?.(nextProvider)
      ?? groups.find((group) => group.provider === nextProvider)?.models[0]?.id
      ?? ''
    const nextModel = defaultModelForProvider || isListed ? fallbackModel : model
    setCustomPin({ provider: nextProvider, model: nextModel })
    onModelChange({ provider: nextProvider, model: nextModel })
  }

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-start">
        <Field label={modelLabel} htmlFor={modelSelectId}>
          <select
            value={showCustom ? CUSTOM_MODEL_VALUE : encodeModelValue(provider, model)}
            onChange={handleModelSelect}
            className="min-h-11 w-full md:min-h-9"
          >
            {groups.map((group) => (
              <optgroup key={group.provider} label={group.label}>
                {group.models.map((item) => (
                  <option key={item.id} value={encodeModelValue(group.provider, item.id)}>
                    {item.label}
                  </option>
                ))}
              </optgroup>
            ))}
            <option value={CUSTOM_MODEL_VALUE}>{customLabel}</option>
          </select>
        </Field>

        <Field label={effortLabel} htmlFor={effortSelectId}>
          <select
            value={effort}
            onChange={(event) => onEffortChange(event.target.value as E)}
            className="min-h-11 w-full md:min-h-9"
          >
            {!currentEffortOption && effort ? (
              <option value={effort}>{effort}</option>
            ) : null}
            {efforts.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {showCustom ? (
        <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-start motion-safe:animate-settle">
          <Field label={customProviderLabel} htmlFor={customProviderId}>
            <select
              value={provider}
              onChange={(event) => handleCustomProviderChange(event.target.value as AIProviderType)}
              className="min-h-11 w-full md:min-h-9"
            >
              {!currentGroup ? <option value={provider}>{provider}</option> : null}
              {groups.map((group) => (
                <option key={group.provider} value={group.provider}>
                  {group.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label={customModelIdLabel} htmlFor={customModelInputId}>
            <input
              type="text"
              value={model}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                const nextModel = event.target.value
                setCustomPin({ provider, model: nextModel })
                onModelChange({ provider, model: nextModel })
              }}
              className="min-h-11 font-mono text-coord md:min-h-9"
            />
          </Field>
        </div>
      ) : null}

      <p>
        <Facts
          items={[
            model ? <Coordinate key="model">{model}</Coordinate> : null,
            providerLabel,
            listedModel ? listedModel.desc : unlistedLabel,
          ]}
        />
      </p>
    </div>
  )
}
