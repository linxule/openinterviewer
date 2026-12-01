// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { toGeminiResponseSchema } from '@/lib/providers/gemini';
import {
  explorationResponseSchema,
  followupStudyResponseSchema,
  interviewerReplySchema,
  type ProviderJsonSchema,
} from '@/lib/providerSchemas';
import { crossCaseResponseSchema, readingResponseSchema } from '@/lib/reading/schemas';

// Gemini's Interactions API rejects response_format schemas containing these
// JSON Schema keywords with a 400. They are re-enforced server-side by
// src/lib/providerValidation.ts and src/lib/reading/validate.ts, so stripping
// them from the Gemini-bound wire schema loses no safety.
const REJECTED_KEYWORDS = ['maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'] as const;

const SCHEMAS: Record<string, ProviderJsonSchema> = {
  interviewerReplySchema,
  readingResponseSchema: readingResponseSchema([{ id: 'workload', label: 'Workload', definition: 'Time and tasks', addedBy: 'person-ada' }]),
  crossCaseResponseSchema,
  explorationResponseSchema,
  followupStudyResponseSchema,
};

function collectKeys(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, keys);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      keys.add(key);
      collectKeys(entry, keys);
    }
  }
}

function stripExpected(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripExpected);
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if ((REJECTED_KEYWORDS as readonly string[]).includes(key)) continue;
      result[key] = stripExpected(entry);
    }
    return result;
  }
  return value;
}

describe('toGeminiResponseSchema', () => {
  for (const [name, schema] of Object.entries(SCHEMAS)) {
    describe(name, () => {
      it('strips every rejected keyword at every nesting level', () => {
        const sanitized = toGeminiResponseSchema(schema);
        const keys = new Set<string>();
        collectKeys(sanitized, keys);
        for (const rejected of REJECTED_KEYWORDS) {
          expect(keys.has(rejected)).toBe(false);
        }
      });

      it('deep-equals the source once the rejected keys are stripped', () => {
        const sanitized = toGeminiResponseSchema(schema);
        expect(sanitized).toEqual(stripExpected(schema));
      });

      it('does not mutate the source schema', () => {
        const before = JSON.parse(JSON.stringify(schema));
        toGeminiResponseSchema(schema);
        expect(schema).toEqual(before);
      });
    });
  }

  it('preserves additionalProperties: false, required, and enum on interviewerReplySchema', () => {
    const sanitized = toGeminiResponseSchema(interviewerReplySchema) as {
      additionalProperties: boolean;
      required: string[];
      properties: {
        next: { enum: unknown[] };
        profile: { maxItems?: number; items: { required: unknown[] } };
      };
    };
    expect(sanitized.additionalProperties).toBe(false);
    expect(sanitized.required).toEqual(['next', 'text', 'asks', 'covered', 'revisit', 'profile']);
    expect(sanitized.properties.next.enum).toEqual(['continue', 'end']);
    expect(sanitized.properties.profile.maxItems).toBeUndefined();
    expect(sanitized.properties.profile.items.required).toEqual(['fieldId', 'value', 'status']);
  });

  it('confirms the source schemas actually contain rejected keywords (sanity check)', () => {
    const keys = new Set<string>();
    for (const schema of Object.values(SCHEMAS)) collectKeys(schema, keys);
    for (const rejected of REJECTED_KEYWORDS) {
      expect(keys.has(rejected)).toBe(true);
    }
  });
});
