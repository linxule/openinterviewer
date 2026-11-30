// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { aggregateSynthesisResponseSchema } from '@/lib/providerSchemas';
import { MAX_AGGREGATE_QUOTE_REFS } from '@/lib/prompts/synthesis';

describe('aggregate wire schema', () => {
  it('pins MAX_AGGREGATE_QUOTE_REFS equal to the wire schema\'s quoteRefs.maxItems', () => {
    const themeItemSchema = (
      aggregateSynthesisResponseSchema.properties.commonThemes as {
        items: { properties: { quoteRefs: { maxItems: number } } };
      }
    ).items;

    expect(themeItemSchema.properties.quoteRefs.maxItems).toBe(MAX_AGGREGATE_QUOTE_REFS);
  });
});
