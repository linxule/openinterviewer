// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  explorationResponseSchema,
  followupStudyResponseSchema,
  interviewerReplySchema,
} from '@/lib/providerSchemas';
import { crossCaseResponseSchema, readingResponseSchema } from '@/lib/reading/schemas';

function expectStrictObjects(schema: unknown): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
  const node = schema as Record<string, unknown>;
  if (node.type === 'object') {
    expect(node.additionalProperties).toBe(false);
    const properties = node.properties as Record<string, unknown>;
    expect(new Set(node.required as string[])).toEqual(new Set(Object.keys(properties)));
  }
  Object.values(node).forEach(expectStrictObjects);
}

describe('provider-neutral structured output schemas', () => {
  it('closes every object and requires every declared field', () => {
    for (const schema of [
      interviewerReplySchema,
      readingResponseSchema([]),
      readingResponseSchema([{ id: 'workload', label: 'Workload', definition: 'Time and tasks', addedBy: 'person-ada' }]),
      crossCaseResponseSchema,
      explorationResponseSchema,
      followupStudyResponseSchema,
    ]) {
      expectStrictObjects(schema);
    }
  });

  it('represents optional interviewer values as explicit nullable fields', () => {
    expect(interviewerReplySchema.properties.asks.type).toEqual(['string', 'null']);
    expect(interviewerReplySchema.properties.profile.items.properties.value.type).toEqual(['string', 'null']);
  });
});
