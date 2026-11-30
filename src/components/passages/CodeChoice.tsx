'use client';

import { useState } from 'react';
import { ChoiceList, Field } from '@/components/ui';
import type { Code } from '@/lib/protocol/types';
import { S } from './strings';

/** The codebook's code with this label, whatever its capitals; null for a label the codebook does not hold. */
export function matchCode(codebook: readonly Code[], label: string): Code | null {
  const wanted = label.trim().toLowerCase();
  return codebook.find((code) => code.label.trim().toLowerCase() === wanted) ?? null;
}

export interface CodeChoiceProps {
  codebook: readonly Code[];
  /** The label chosen or typed; empty for no code. */
  value: string;
  onChange: (label: string) => void;
  /** Enter in the box does what the button after it does. */
  onEnter: () => void;
}

const NONE = '';

/**
 * A code for a passage: none, one of the codebook's (each with its
 * definition), or a new one typed under them. A label the codebook does not
 * hold is said to be new before it is added.
 */
export function CodeChoice({ codebook, value, onChange, onEnter }: CodeChoiceProps) {
  const chosen = matchCode(codebook, value);
  // What the person typed stays in the box while they type, even where it spells a code the codebook holds.
  const [typed, setTyped] = useState(chosen ? '' : value);
  const isNew = value.trim() !== '' && !chosen;
  return (
    <ChoiceList
      legend={S.mark.code}
      value={chosen ? chosen.id : isNew ? null : NONE}
      onChange={(id) => {
        setTyped('');
        onChange(codebook.find((code) => code.id === id)?.label ?? '');
      }}
      groups={[{
        options: [
          { value: NONE, label: S.mark.noCode },
          ...codebook.map((code) => ({ value: code.id, label: code.label, description: code.definition })),
        ],
      }]}
    >
      <Field label={S.mark.newCodeField} hint={isNew ? S.mark.newCode(value.trim()) : undefined}>
        <input
          type="text"
          value={typed}
          autoComplete="off"
          onChange={(event) => {
            setTyped(event.target.value);
            onChange(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onEnter();
            }
          }}
        />
      </Field>
    </ChoiceList>
  );
}
