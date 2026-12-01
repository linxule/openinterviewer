import { expect, expectTypeOf, it } from 'vitest';
import { openRouterDialect, toWireSchema, type WireSchema } from '@/lib/providers/wireSchema';

it('selects the upstream dialect, caching each conversion without changing the neutral schema', () => {
  const schema = {
    type: 'object',
    properties: {
      choice: { type: ['string', 'null'], enum: ['a', null], maxLength: 20 },
      items: { type: 'array', minItems: 1, maxItems: 10 },
    },
  };
  const claude = toWireSchema(openRouterDialect('anthropic/claude-test'), schema);
  const gemini = toWireSchema(openRouterDialect('google/gemini-test'), schema);
  expect(claude).toBe(toWireSchema('claude', schema));
  expect(gemini).toBe(toWireSchema('gemini', schema));
  expect(toWireSchema(openRouterDialect('other/model'), schema)).toBe(schema);
  expect(claude.properties).toEqual({
    choice: { anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }], maxLength: 20 },
    items: { type: 'array', minItems: 1 },
  });
  expect(gemini.properties).toEqual({
    choice: { type: ['string', 'null'], enum: ['a', null] },
    items: { type: 'array' },
  });
  expect(schema.properties.items.maxItems).toBe(10);
  expectTypeOf(toWireSchema('strict', schema)).toEqualTypeOf<WireSchema<'strict'>>();
  expectTypeOf<WireSchema<'claude'>>().not.toExtend<WireSchema<'gemini'>>();
  expectTypeOf(schema).not.toExtend<WireSchema<'strict'>>();
});
