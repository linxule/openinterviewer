// @vitest-environment node

// Request and response shapes the live providers impose: Claude refuses schema
// bounds and nullable enums in output_config, and OpenRouter omits `attempts`
// on a single-endpoint route.
import { describe, expect, it, vi } from 'vitest';
import { ClaudeProvider, OpenRouterProvider } from '@/lib/providers';
import { claudeOutputSchema } from '@/lib/providers/claude';
import { upstreamProvider } from '@/lib/providers/openrouter';
import { ProviderFailure } from '@/lib/providerErrors';
import {
  explorationResponseSchema,
  followupStudyResponseSchema,
  interviewerReplySchema,
} from '@/lib/providerSchemas';
import { validateInterviewerReply } from '@/lib/providerValidation';
import { crossCaseResponseSchema, readingResponseSchema } from '@/lib/reading/schemas';
import { DEFAULT_CLAUDE_MODEL, DEFAULT_OPENROUTER_MODEL } from '@/types';
import { directEndpoint } from './directEndpoint';
import { makeStoredInterview, makeStudyConfig } from '../fixtures/models';

const providerRequest = vi.hoisted(() => vi.fn());

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: providerRequest };
  },
}));
vi.mock('@openrouter/sdk', () => ({
  HTTPClient: class { addHook() { return this; } },
  OpenRouter: class {
    chat = { send: providerRequest };
  },
}));

const REFUSED_BY_CLAUDE = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems'];
const SCHEMAS = {
  interviewerReplySchema,
  readingResponseSchema: readingResponseSchema([{ id: 'workload', label: 'Workload', definition: 'Time and tasks', addedBy: 'person-ada' }]),
  crossCaseResponseSchema,
  explorationResponseSchema,
  followupStudyResponseSchema,
};

/** Every schema node (not property names) of `schema`, with its path. */
function nodes(schema: unknown, path = '$'): Array<{ path: string; node: Record<string, unknown> }> {
  if (Array.isArray(schema)) return schema.flatMap((item, i) => nodes(item, `${path}[${i}]`));
  if (!schema || typeof schema !== 'object') return [];
  const node = schema as Record<string, unknown>;
  const found = [{ path, node }];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties' && value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) found.push(...nodes(child, `${path}.${name}`));
    } else if (typeof value === 'object') {
      found.push(...nodes(value, `${path}/${key}`));
    }
  }
  return found;
}

describe('claudeOutputSchema', () => {
  it.each(Object.entries(SCHEMAS))('%s carries no keyword Claude refuses and no nullable enum', (_name, schema) => {
    const converted = claudeOutputSchema(schema);
    for (const { path, node } of nodes(converted)) {
      for (const keyword of REFUSED_BY_CLAUDE) expect(node, `${path} keeps ${keyword}`).not.toHaveProperty(keyword);
      if ('enum' in node && Array.isArray(node.type)) {
        expect(node.type, `${path} is a nullable enum`).not.toContain('null');
      }
      if (Array.isArray(node.enum)) expect(node.enum, `${path} enum lists null`).not.toContain(null);
    }
  });

  it('rewrites a nullable enum as anyOf of the enum values and null, and keeps everything else', () => {
    const schemaWithNullableEnum = {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: ['string', 'null'], enum: ['workload', 'trust', null] },
        turn: { type: ['integer', 'null'] },
      },
      required: ['code', 'turn'],
    };
    const converted = claudeOutputSchema(schemaWithNullableEnum) as {
      properties: Record<string, Record<string, unknown>>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(converted.properties.code).toEqual({
      anyOf: [
        { type: 'string', enum: ['workload', 'trust'] },
        { type: 'null' },
      ],
    });
    expect(converted.properties.turn).toEqual({ type: ['integer', 'null'] });
    expect(converted.required).toEqual(['code', 'turn']);
    expect(converted.additionalProperties).toBe(false);
  });

  it('leaves the provider-neutral schema unchanged and removes keywords only, not properties of that name', () => {
    const before = JSON.stringify(explorationResponseSchema);
    claudeOutputSchema(explorationResponseSchema);
    expect(JSON.stringify(explorationResponseSchema)).toBe(before);

    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: { minimum: { type: 'integer', minimum: 0 }, maxItems: { type: 'array', items: { type: 'string' }, maxItems: 2 } },
      required: ['minimum', 'maxItems'],
    };
    expect(claudeOutputSchema(schema)).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: { minimum: { type: 'integer' }, maxItems: { type: 'array', items: { type: 'string' } } },
      required: ['minimum', 'maxItems'],
    });
  });

  it('is what the Claude adapter sends', async () => {
    providerRequest.mockReset();
    providerRequest.mockResolvedValue({
      model: DEFAULT_CLAUDE_MODEL,
      content: [{ type: 'text', text: JSON.stringify({ next: 'continue', text: 'Tell me more.', asks: null, covered: [], revisit: [], profile: [] }) }],
    });
    const provider = new ClaudeProvider(DEFAULT_CLAUDE_MODEL, 'synthetic-test-key', directEndpoint('claude'));
    await provider.structured({
      system: 'System',
      input: 'Input',
      schema: interviewerReplySchema,
      schemaName: 'interviewer_reply',
      effort: 'low',
      maxOutputTokens: 4_096,
      deadlineMs: 30_000,
      operation: 'interviewer-turn',
    }, validateInterviewerReply);
    expect(providerRequest.mock.calls[0][0].output_config.format.schema).toEqual(claudeOutputSchema(interviewerReplySchema));
  });
});

describe('upstreamProvider (OpenRouter provenance)', () => {
  const live = {
    attempt: 1,
    strategy: 'direct',
    endpoints: { available: [{ model: 'openai/gpt-5.6-terra-20260709', provider: 'Azure', selected: true }], total: 7 },
  };
  const studyConfig = makeStudyConfig({ aiProvider: 'openrouter', aiModel: DEFAULT_OPENROUTER_MODEL });
  const interview = makeStoredInterview({ studyId: studyConfig.id, collectionConfig: studyConfig });

  it('reads the selected endpoint when OpenRouter reports no attempts (the live single-endpoint shape)', () => {
    expect(upstreamProvider(live)).toBe('Azure');
  });

  it('prefers the last successful attempt when attempts are reported', () => {
    expect(upstreamProvider({ ...live, attempts: [{ provider: 'OpenAI', status: 503 }, { provider: 'Azure', status: 200 }] })).toBe('Azure');
  });

  it('identifies nothing when every reported attempt failed, even with a selected endpoint', () => {
    expect(upstreamProvider({ ...live, attempts: [{ provider: 'OpenAI', status: 503 }] })).toBeNull();
  });

  it.each([
    ['no metadata', undefined],
    ['no endpoints', { attempt: 1 }],
    ['none selected', { endpoints: { available: [{ provider: 'Azure', selected: false }] } }],
    ['two selected', { endpoints: { available: [{ provider: 'Azure', selected: true }, { provider: 'OpenAI', selected: true }] } }],
    ['blank provider', { endpoints: { available: [{ provider: '  ', selected: true }] } }],
    ['truthy but not true', { endpoints: { available: [{ provider: 'Azure', selected: 'yes' }] } }],
  ])('identifies nothing with %s', (_label, metadata) => {
    expect(upstreamProvider(metadata as never)).toBeNull();
  });

  it('records the selected endpoint as the routed provider of an exploration', async () => {
    providerRequest.mockReset();
    providerRequest.mockResolvedValue({
      model: DEFAULT_OPENROUTER_MODEL,
      choices: [{ message: { content: JSON.stringify({
        answer: 'A synthetic answer.', findings: [], limitations: ['One interview.'],
      }) } }],
      openrouterMetadata: live,
    });
    const result = await new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'synthetic-test-key', directEndpoint('openrouter')).exploreStudy({
      question: 'What happened?',
      studyConfig,
      interviews: [interview],
    });
    expect(result.execution).toMatchObject({ provider: 'openrouter', routedProvider: 'Azure' });
  });

  it('refuses an exploration whose upstream is not identified', async () => {
    providerRequest.mockReset();
    providerRequest.mockResolvedValue({
      model: DEFAULT_OPENROUTER_MODEL,
      choices: [{ message: { content: JSON.stringify({
        answer: 'A synthetic answer.', findings: [], limitations: ['One interview.'],
      }) } }],
      openrouterMetadata: { attempt: 1, endpoints: { available: [] } },
    });
    const result = new OpenRouterProvider(DEFAULT_OPENROUTER_MODEL, 'synthetic-test-key', directEndpoint('openrouter')).exploreStudy({
      question: 'What happened?',
      studyConfig,
      interviews: [interview],
    });
    await expect(result).rejects.toBeInstanceOf(ProviderFailure);
    await expect(result).rejects.toThrow('did not identify the upstream provider');
  });
});
