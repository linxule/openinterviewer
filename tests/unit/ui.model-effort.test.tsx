import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  ModelEffortField,
  type EffortOptionItem,
  type ModelProviderGroup,
} from '@/components/ui';
import type { AIProviderType } from '@/types';

type SpecimenEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

const GROUPS: readonly ModelProviderGroup[] = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', desc: 'Fastest Gemini 4 model' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', desc: 'Balanced Gemini 4 capability and speed' },
    ],
  },
  {
    provider: 'claude',
    label: 'Anthropic Claude',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', desc: 'Balanced capability and speed' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', desc: 'Highest capability' },
    ],
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    models: [
      { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', desc: 'Newest balanced quality and cost' },
    ],
  },
];

const EFFORTS: readonly EffortOptionItem<SpecimenEffort>[] = [
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' },
  { value: 'max', label: 'Max' },
];

const DEFAULT_BY_PROVIDER: Record<AIProviderType, string> = {
  gemini: 'gemini-4-neon',
  claude: 'claude-sonnet-5-5',
  openai: 'gpt-6.2-sol',
  openrouter: 'openai/gpt-6.2-sol',
};

describe('ModelEffortField', () => {
  it('changes listed model and thinking effort directly in one selection with zero Change or Done buttons', () => {
    const onModelChange = vi.fn();
    const onEffortChange = vi.fn();

    render(
      <ModelEffortField
        idPrefix="interviewer"
        modelLabel="Interviewer model"
        effortLabel="Thinking"
        provider="gemini"
        model="gemini-4-neon"
        effort="low"
        groups={GROUPS}
        efforts={EFFORTS}
        onModelChange={onModelChange}
        onEffortChange={onEffortChange}
      />
    );

    // Zero Change or Done buttons anywhere inside the control.
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    const modelSelect = screen.getByLabelText('Interviewer model') as HTMLSelectElement;
    const effortSelect = screen.getByLabelText('Thinking') as HTMLSelectElement;
    expect(modelSelect).toHaveAttribute('id', 'interviewer-model');
    expect(effortSelect).toHaveAttribute('id', 'interviewer-effort');
    expect(modelSelect.value).toBe('gemini\u0000gemini-4-neon');
    expect(effortSelect.value).toBe('low');

    // Coordinate, provider label, and model description render in Facts beneath the row.
    const coordinate = screen.getByText('gemini-4-neon');
    expect(coordinate).toHaveClass('font-mono');
    expect(coordinate.closest('p')).toHaveTextContent(
      'gemini-4-neon · Google Gemini · Balanced Gemini 4 capability and speed'
    );

    // 1-click listed model selection across optgroups.
    fireEvent.change(modelSelect, { target: { value: 'claude\u0000claude-opus-5-5' } });
    expect(onModelChange).toHaveBeenCalledOnce();
    expect(onModelChange).toHaveBeenCalledWith({ provider: 'claude', model: 'claude-opus-5-5' });

    // 1-click thinking effort selection.
    fireEvent.change(effortSelect, { target: { value: 'xhigh' } });
    expect(onEffortChange).toHaveBeenCalledOnce();
    expect(onEffortChange).toHaveBeenCalledWith('xhigh');
  });

  it('reveals inline Service and mono Model identifier fields for Custom model ID or unlisted models without unmounting mid-edit', () => {
    function Controlled() {
      const [choice, setChoice] = useState<{ provider: AIProviderType; model: string }>({
        provider: 'gemini',
        model: 'gemini-4-neon',
      });
      const [effort, setEffort] = useState<SpecimenEffort>('medium');

      return (
        <div>
          <button
            type="button"
            onClick={() => setChoice({ provider: 'gemini', model: 'gemini-4-neon' })}
          >
            Reset outside
          </button>
          <ModelEffortField
            idPrefix="reading"
            provider={choice.provider}
            model={choice.model}
            effort={effort}
            groups={GROUPS}
            efforts={EFFORTS}
            defaultModelForProvider={(p) => DEFAULT_BY_PROVIDER[p]}
            onModelChange={setChoice}
            onEffortChange={setEffort}
          />
        </div>
      );
    }

    render(<Controlled />);
    const modelSelect = screen.getByLabelText('Model') as HTMLSelectElement;
    expect(screen.queryByLabelText('Service')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Model identifier')).not.toBeInTheDocument();

    // Choosing "Custom model ID…" reveals inline Service + Model identifier without stealing focus from <select>.
    modelSelect.focus();
    fireEvent.change(modelSelect, { target: { value: '__custom__' } });
    expect(modelSelect).toHaveFocus();
    expect(modelSelect.value).toBe('__custom__');

    const serviceSelect = screen.getByLabelText('Service') as HTMLSelectElement;
    const modelIdInput = screen.getByLabelText('Model identifier') as HTMLInputElement;
    expect(serviceSelect).toHaveAttribute('id', 'reading-provider');
    expect(modelIdInput).toHaveAttribute('id', 'reading-model-id');
    expect(modelIdInput).toHaveClass('font-mono');

    // Switching Service in custom mode uses defaultModelForProvider and keeps custom fields open even when that default is listed.
    fireEvent.change(serviceSelect, { target: { value: 'claude' } });
    expect(serviceSelect.value).toBe('claude');
    expect(modelIdInput.value).toBe('claude-sonnet-5-5');
    expect(screen.getByLabelText('Model identifier')).toBeInTheDocument();

    // Typing a custom slug updates live; typing a listed ID mid-edit keeps custom fields mounted.
    fireEvent.change(modelIdInput, { target: { value: 'claude-opus-5-5' } });
    expect(screen.getByLabelText('Model identifier')).toBeInTheDocument();

    fireEvent.change(modelIdInput, { target: { value: 'claude-research-preview-2026' } });
    expect(modelIdInput.value).toBe('claude-research-preview-2026');
    expect(screen.getByText('claude-research-preview-2026')).toHaveClass('font-mono');

    // External reset (e.g. Discard changes) back to a listed model closes custom fields cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Reset outside' }));
    expect(screen.queryByLabelText('Model identifier')).not.toBeInTheDocument();
    expect(modelSelect.value).toBe('gemini\u0000gemini-4-neon');
  });

  it('starts with custom fields open when holding an unlisted model ID and closes them when picking a listed model', () => {
    function UnlistedStart() {
      const [choice, setChoice] = useState<{ provider: AIProviderType; model: string }>({
        provider: 'openrouter',
        model: 'deepseek/deepseek-r2',
      });
      return (
        <ModelEffortField
          idPrefix="explore"
          provider={choice.provider}
          model={choice.model}
          effort="high"
          groups={GROUPS}
          efforts={EFFORTS}
          unlistedLabel="Custom slug"
          onModelChange={setChoice}
          onEffortChange={vi.fn()}
        />
      );
    }

    render(<UnlistedStart />);
    const modelSelect = screen.getByLabelText('Model') as HTMLSelectElement;
    expect(modelSelect.value).toBe('__custom__');
    expect((screen.getByLabelText('Model identifier') as HTMLInputElement).value).toBe('deepseek/deepseek-r2');
    expect(screen.getByText('deepseek/deepseek-r2').closest('p')).toHaveTextContent(
      'deepseek/deepseek-r2 · OpenRouter · Custom slug'
    );

    // Selecting a listed model closes the custom inputs in 1 click.
    fireEvent.change(modelSelect, { target: { value: 'gemini\u0000gemini-4-hydrogen' } });
    expect(screen.queryByLabelText('Model identifier')).not.toBeInTheDocument();
    expect(modelSelect.value).toBe('gemini\u0000gemini-4-hydrogen');
  });

  it('renders Law 6 read-only prose and facts with zero interactive controls when canEdit is false', () => {
    const { rerender } = render(
      <ModelEffortField
        idPrefix="readonly"
        modelLabel="Interviewer model"
        effortLabel="Thinking"
        provider="claude"
        model="claude-sonnet-5-5"
        effort="high"
        groups={GROUPS}
        efforts={EFFORTS}
        canEdit={false}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />
    );

    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    expect(screen.getByText('Interviewer model')).toBeInTheDocument();
    expect(screen.getByText('Claude Sonnet 5.5')).toBeInTheDocument();
    const sonnetCoordinate = screen.getByText('claude-sonnet-5-5');
    expect(sonnetCoordinate).toHaveClass('font-mono');
    expect(sonnetCoordinate.closest('p')).toHaveTextContent(
      'claude-sonnet-5-5 · Anthropic Claude · Thinking: High'
    );

    // Unlisted model in read-only mode displays unlistedLabel + coordinate + provider + effort.
    rerender(
      <ModelEffortField
        idPrefix="readonly"
        modelLabel="Interviewer model"
        effortLabel="Thinking"
        provider="openrouter"
        model="meta-llama/llama-4-maverick"
        effort="medium"
        groups={GROUPS}
        efforts={EFFORTS}
        unlistedLabel="Unlisted model"
        canEdit={false}
        onModelChange={vi.fn()}
        onEffortChange={vi.fn()}
      />
    );

    expect(screen.getByText('Unlisted model')).toBeInTheDocument();
    const unlistedCoordinate = screen.getByText('meta-llama/llama-4-maverick');
    expect(unlistedCoordinate).toHaveClass('font-mono');
    expect(unlistedCoordinate.closest('p')).toHaveTextContent(
      'meta-llama/llama-4-maverick · OpenRouter · Thinking: Medium'
    );
  });

  it('preserves a custom slug across Service changes when defaultModelForProvider is omitted and keeps an unlisted effort option truthful', () => {
    const onModelChange = vi.fn();
    render(
      <ModelEffortField
        idPrefix="custom-labels"
        customLabel="A model not listed"
        customProviderLabel="Provider"
        customModelIdLabel="Slug"
        effortLabel="Reasoning"
        provider="openrouter"
        model="qwen/qwen-3-max"
        effort="minimal"
        groups={GROUPS}
        efforts={EFFORTS}
        onModelChange={onModelChange}
        onEffortChange={vi.fn()}
      />
    );

    const effortSelect = screen.getByLabelText('Reasoning') as HTMLSelectElement;
    expect(effortSelect.value).toBe('minimal');

    const providerSelect = screen.getByLabelText('Provider') as HTMLSelectElement;
    expect(screen.getByLabelText('Slug')).toHaveValue('qwen/qwen-3-max');

    fireEvent.change(providerSelect, { target: { value: 'gemini' } });
    expect(onModelChange).toHaveBeenCalledWith({ provider: 'gemini', model: 'qwen/qwen-3-max' });
  });
});
