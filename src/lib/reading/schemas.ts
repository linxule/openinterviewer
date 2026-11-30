// The reading and cross-case formats, provider-neutral in the same dialect as
// providerSchemas.ts: every object closed, every property required, absence as
// an explicit null. Adapters strip the bounds a provider refuses; the reply
// readers in passages.ts and crossCase.ts enforce the same bounds from here.

import type { Code } from '@/lib/protocol/types';
import type { ProviderJsonSchema } from '@/lib/providerSchemas';

export const READING_BOUNDS = {
  summaryChars: 8_000,
  passages: 200,
  /** One participant answer is at most 20,000 characters, so no exact quote is longer. */
  quoteChars: 20_000,
  codeLabelChars: 200,
  reasonChars: 2_000,
} as const;

export const CROSS_CASE_BOUNDS = {
  patterns: 50,
  refsPerList: 500,
  refChars: 20,
  headingChars: 300,
  textChars: 8_000,
  divergences: 50,
  positions: 20,
  limitations: 20,
} as const;

/** A codebook makes `codeId` an enum of its ids, so a strict provider cannot return an id the codebook does not hold. */
export function readingResponseSchema(codebook: readonly Code[]): ProviderJsonSchema {
  const codeId = codebook.length > 0
    ? { type: ['string', 'null'], enum: [...codebook.map((code) => code.id), null] }
    : { type: ['string', 'null'] };
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: ['string', 'null'], maxLength: READING_BOUNDS.summaryChars },
      passages: {
        type: 'array',
        maxItems: READING_BOUNDS.passages,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            turn: { type: 'integer', minimum: 1 },
            quote: { type: 'string', maxLength: READING_BOUNDS.quoteChars },
            codeId,
            proposedCode: { type: ['string', 'null'], maxLength: READING_BOUNDS.codeLabelChars },
            reason: { type: 'string', maxLength: READING_BOUNDS.reasonChars },
          },
          required: ['turn', 'quote', 'codeId', 'proposedCode', 'reason'],
        },
      },
    },
    required: ['summary', 'passages'],
  };
}

const refList = {
  type: 'array',
  maxItems: CROSS_CASE_BOUNDS.refsPerList,
  items: { type: 'string', maxLength: CROSS_CASE_BOUNDS.refChars },
} as const;

export const crossCaseResponseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    patterns: {
      type: 'array',
      maxItems: CROSS_CASE_BOUNDS.patterns,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          heading: { type: 'string', maxLength: CROSS_CASE_BOUNDS.headingChars },
          centralIdea: { type: 'string', maxLength: CROSS_CASE_BOUNDS.textChars },
          supporting: refList,
          challenging: refList,
        },
        required: ['heading', 'centralIdea', 'supporting', 'challenging'],
      },
    },
    divergences: {
      type: 'array',
      maxItems: CROSS_CASE_BOUNDS.divergences,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          topic: { type: 'string', maxLength: CROSS_CASE_BOUNDS.headingChars },
          positions: {
            type: 'array',
            maxItems: CROSS_CASE_BOUNDS.positions,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                description: { type: 'string', maxLength: CROSS_CASE_BOUNDS.textChars },
                passages: refList,
              },
              required: ['description', 'passages'],
            },
          },
        },
        required: ['topic', 'positions'],
      },
    },
    limitations: {
      type: 'array',
      maxItems: CROSS_CASE_BOUNDS.limitations,
      items: { type: 'string', maxLength: CROSS_CASE_BOUNDS.textChars },
    },
  },
  required: ['patterns', 'divergences', 'limitations'],
} as const satisfies ProviderJsonSchema;
