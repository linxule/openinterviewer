// Provider-neutral JSON Schemas for strict structured output. Every object is
// closed and every property is required. Domain-level optional values are
// represented as explicit nulls so adapters and final validators agree.

export type ProviderJsonSchema = Record<string, unknown>;

export const MAX_EXPLORATION_PAYLOAD_BYTES = 128 * 1024;
export const MAX_EXPLORATION_FINDINGS = 20;
export const MAX_EXPLORATION_CLAIMS = 10;
export const MAX_EXPLORATION_ANSWER_CHARS = 20_000;
export const MAX_EXPLORATION_INTERPRETATION_CHARS = 8_000;
export const MAX_EXPLORATION_LIMITATIONS = 20;

const stringArray = {
  type: 'array',
  items: { type: 'string' },
  maxItems: 100,
} as const;

/**
 * The interviewer's reply to one turn. Every adapter sends it in its
 * provider's dialect; `validateInterviewerReply` enforces every bound a
 * dialect drops.
 */
export const interviewerReplySchema = {
  type: 'object',
  additionalProperties: false,
  // `next` first: providers generate fields in schema order, so the decision comes before the words.
  properties: {
    next: { type: 'string', enum: ['continue', 'end'] },
    text: { type: 'string' },
    asks: { type: ['string', 'null'] },
    covered: stringArray,
    revisit: {
      type: 'array',
      maxItems: 100,
      items: { type: 'integer', minimum: 1 },
    },
    profile: {
      type: 'array',
      maxItems: 50,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fieldId: { type: 'string' },
          value: { type: ['string', 'null'] },
          status: { type: 'string', enum: ['extracted', 'vague', 'refused'] },
        },
        required: ['fieldId', 'value', 'status'],
      },
    },
  },
  required: ['next', 'text', 'asks', 'covered', 'revisit', 'profile'],
} as const satisfies ProviderJsonSchema;

export const followupStudyResponseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string' },
    researchQuestion: { type: 'string' },
    coreQuestions: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: 50,
    },
  },
  required: ['name', 'researchQuestion', 'coreQuestions'],
} as const satisfies ProviderJsonSchema;

const explorationQuoteClaims = {
  type: 'array',
  maxItems: MAX_EXPLORATION_CLAIMS,
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      interviewIndex: { type: 'integer', minimum: 1, maximum: 100 },
      turnIndex: { type: 'integer', minimum: 1, maximum: 100_000 },
      quote: { type: 'string', maxLength: 2_000 },
    },
    required: ['interviewIndex', 'turnIndex', 'quote'],
  },
} as const;

export const explorationResponseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    answer: { type: 'string', maxLength: MAX_EXPLORATION_ANSWER_CHARS },
    findings: {
      type: 'array',
      maxItems: MAX_EXPLORATION_FINDINGS,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          heading: { type: 'string', maxLength: 200 },
          interpretation: { type: 'string', maxLength: MAX_EXPLORATION_INTERPRETATION_CHARS },
          supporting: explorationQuoteClaims,
          challenging: explorationQuoteClaims,
          uncertain: explorationQuoteClaims,
        },
        required: ['heading', 'interpretation', 'supporting', 'challenging', 'uncertain'],
      },
    },
    limitations: {
      type: 'array',
      maxItems: MAX_EXPLORATION_LIMITATIONS,
      items: { type: 'string', maxLength: 2_000 },
    },
  },
  required: ['answer', 'findings', 'limitations'],
} as const satisfies ProviderJsonSchema;
