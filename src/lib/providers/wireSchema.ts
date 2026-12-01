import type { ProviderJsonSchema } from '../providerSchemas';

export type SchemaDialect = 'strict' | 'claude' | 'gemini';
declare const dialectBrand: unique symbol;
/** A compile-time brand only: the provider receives plain JSON Schema. */
export type WireSchema<D extends SchemaDialect> = ProviderJsonSchema & { readonly [dialectBrand]: D };

// The final validators still enforce every bound omitted on the wire.
const unsupported = {
  claude: new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems']),
  gemini: new Set(['maxLength', 'minimum', 'maximum', 'minItems', 'maxItems']),
};

function convert(dialect: keyof typeof unsupported, node: unknown): unknown {
  if (Array.isArray(node)) return node.map(child => convert(dialect, child));
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (unsupported[dialect].has(key)) continue;
    // Claude keeps property names such as "minimum"; Gemini strips its unsupported keys throughout.
    out[key] = dialect === 'claude' && key === 'properties' && value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, convert(dialect, child)]))
      : convert(dialect, value);
  }
  if (dialect === 'claude' && Array.isArray(out.enum) && Array.isArray(out.type) && out.type.includes('null')) {
    const { type, enum: values, ...rest } = out;
    const nonNull = type.filter(entry => entry !== 'null');
    return {
      ...rest,
      anyOf: [
        { type: nonNull.length === 1 ? nonNull[0] : nonNull, enum: values.filter(value => value !== null) },
        { type: 'null' },
      ],
    };
  }
  return out;
}

const cache: Record<SchemaDialect, WeakMap<ProviderJsonSchema, ProviderJsonSchema>> = {
  strict: new WeakMap(), claude: new WeakMap(), gemini: new WeakMap(),
};

export function toWireSchema<D extends SchemaDialect>(dialect: D, schema: ProviderJsonSchema): WireSchema<D> {
  let wire = cache[dialect].get(schema);
  if (!wire) {
    wire = dialect === 'strict' ? schema : convert(dialect, schema) as ProviderJsonSchema;
    cache[dialect].set(schema, wire);
  }
  return wire as WireSchema<D>;
}

export function openRouterDialect(model: string): SchemaDialect {
  if (model.startsWith('google/')) return 'gemini';
  if (model.startsWith('anthropic/')) return 'claude';
  return 'strict';
}

export const claudeOutputSchema = (schema: ProviderJsonSchema): ProviderJsonSchema => toWireSchema('claude', schema);
export const toGeminiResponseSchema = (schema: ProviderJsonSchema): ProviderJsonSchema => toWireSchema('gemini', schema);
