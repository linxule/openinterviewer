// @vitest-environment node

// All four StructuredProvider adapters over their real SDKs through AI Gateway:
// only global fetch is stubbed. Verifies exact multimodal wire payloads with
// `images`, unchanged string payloads without `images`, exact cf-aig-* headers,
// and dryTransport's handling of multimodal request bodies.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { interviewerTurn } from '@/lib/ai';
import { ALL_ASKED } from '@/lib/prompts/interview';
import { providerFor } from '@/lib/providers';
import { providerEndpoint, type ProviderRoute } from '@/lib/providers/endpoint';
import { interviewerReplySchema } from '@/lib/providerSchemas';
import { validateInterviewerReply } from '@/lib/providerValidation';
import type { StimulusImage } from '@/lib/stimulus/image';
import type { AIProviderType } from '@/types';
import { makeProtocol } from '../fixtures/protocol';
import { CF_AIG_HEADERS, gatewayProviderOf, interviewerReplyText, syntheticBody } from '../fixtures/syntheticProvider';
import { dryTransport } from '../eval/dry';
import type { Persona } from '../eval/types';

const ROUTE: ProviderRoute = {
  accountId: '0123456789abcdef0123456789abcdef',
  gatewayId: 'vision-test',
  token: 'synthetic-ai-gateway-run-token-0123456789',
};
const BASE = `https://gateway.ai.cloudflare.com/v1/${ROUTE.accountId}/${ROUTE.gatewayId}`;

const KEYS = {
  geminiApiKey: 'synthetic-gemini-key',
  openaiApiKey: 'synthetic-openai-key',
  anthropicApiKey: 'synthetic-claude-key',
  openrouterApiKey: 'synthetic-openrouter-key',
  route: ROUTE,
};

const MODELS: Record<AIProviderType, string> = {
  gemini: 'gemini-3.8-flash',
  openai: 'gpt-6.2-sol',
  claude: 'claude-sonnet-5-5',
  openrouter: 'openai/gpt-6.2-sol',
};

const PROVIDERS: AIProviderType[] = ['gemini', 'openai', 'claude', 'openrouter'];

const IMAGE_ONE: StimulusImage = {
  mediaType: 'image/png',
  data: Buffer.from(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9])).toString('base64'),
};
const IMAGE_TWO: StimulusImage = {
  mediaType: 'image/jpeg',
  data: Buffer.from(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])).toString('base64'),
};

type Captured = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
let captured: Captured[] = [];

beforeEach(() => {
  captured = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    captured.push({
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body: JSON.parse(await request.text()),
    });
    const provider = gatewayProviderOf(request.url);
    return Response.json(syntheticBody(provider, interviewerReplyText('What happened next?'), {
      model: `served-${provider}`,
      upstream: provider === 'openrouter' ? 'OpenAI' : undefined,
    }));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function structuredRequest(images?: StimulusImage[]) {
  return {
    system: 'Interview system prompt',
    input: 'TRANSCRIPT: participant said something\n\nNOW: ask a question',
    ...(images !== undefined ? { images } : {}),
    schema: interviewerReplySchema,
    schemaName: 'interviewer_reply',
    effort: 'low' as const,
    maxOutputTokens: 4_096,
    deadlineMs: 10_000,
    operation: 'interviewer-turn',
  };
}

function expectGatewayHeaders(request: Captured) {
  expect(Object.keys(request.headers).filter((name) => name.startsWith('cf-aig-')).sort()).toEqual(CF_AIG_HEADERS);
  expect(request.headers['cf-aig-authorization']).toBe(`Bearer ${ROUTE.token}`);
  expect(request.headers['cf-aig-collect-log']).toBe('false');
  expect(request.headers['cf-aig-collect-log-payload']).toBe('false');
  expect(request.headers['cf-aig-skip-cache']).toBe('true');
  expect(request.headers['cf-aig-max-attempts']).toBe('1');
  expect(request.headers['cf-aig-no-wholesale']).toBe('true');
}

describe('StructuredProvider multimodal images over Cloudflare AI Gateway', () => {
  it('Gemini sends text and inline image parts in Interactions input, with exact cf-aig headers', async () => {
    const adapter = providerFor({ provider: 'gemini', model: MODELS.gemini }, KEYS);
    await adapter.structured(structuredRequest([IMAGE_ONE, IMAGE_TWO]), validateInterviewerReply);

    expect(captured).toHaveLength(1);
    expect(captured[0].url.split('?')[0]).toBe(`${BASE}/google-ai-studio/v1beta/interactions`);
    expectGatewayHeaders(captured[0]);
    expect(captured[0].body.input).toEqual([
      { type: 'text', text: structuredRequest().input },
      { type: 'image', mime_type: 'image/png', data: IMAGE_ONE.data },
      { type: 'image', mime_type: 'image/jpeg', data: IMAGE_TWO.data },
    ]);
    expect(captured[0].body.store).toBe(false);
  });

  it('OpenAI sends Responses input_text and input_image content parts, with exact cf-aig headers', async () => {
    const adapter = providerFor({ provider: 'openai', model: MODELS.openai }, KEYS);
    await adapter.structured(structuredRequest([IMAGE_ONE]), validateInterviewerReply);

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe(`${BASE}/openai/responses`);
    expectGatewayHeaders(captured[0]);
    expect(captured[0].body.input).toEqual([{
      role: 'user',
      content: [
        { type: 'input_text', text: structuredRequest().input },
        { type: 'input_image', image_url: `data:image/png;base64,${IMAGE_ONE.data}`, detail: 'auto' },
      ],
    }]);
    expect(captured[0].body.store).toBe(false);
  });

  it('Claude sends base64 image sources before text in Messages content, with exact cf-aig headers', async () => {
    const adapter = providerFor({ provider: 'claude', model: MODELS.claude }, KEYS);
    await adapter.structured(structuredRequest([IMAGE_ONE]), validateInterviewerReply);

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe(`${BASE}/anthropic/v1/messages`);
    expectGatewayHeaders(captured[0]);
    expect(captured[0].body.messages).toEqual([{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE_ONE.data } },
        { type: 'text', text: structuredRequest().input },
      ],
    }]);
  });

  it('OpenRouter serializes camelCase imageUrl to snake_case image_url on the wire, with exact cf-aig headers', async () => {
    const adapter = providerFor({ provider: 'openrouter', model: MODELS.openrouter }, KEYS);
    await adapter.structured(structuredRequest([IMAGE_TWO]), validateInterviewerReply);

    expect(captured).toHaveLength(1);
    expect(captured[0].url).toBe(`${BASE}/openrouter/chat/completions`);
    expectGatewayHeaders(captured[0]);
    const messages = captured[0].body.messages as Array<{ role: string; content: unknown }>;
    expect(messages[1]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: structuredRequest().input },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${IMAGE_TWO.data}` } },
      ],
    });
    expect(JSON.stringify(captured[0].body)).not.toContain('imageUrl');
  });

  it.each(PROVIDERS)('%s keeps string payloads unchanged when images is omitted or empty', async (provider) => {
    const adapter = providerFor({ provider, model: MODELS[provider] }, KEYS);
    await adapter.structured(structuredRequest(), validateInterviewerReply);
    await adapter.structured(structuredRequest([]), validateInterviewerReply);

    expect(captured).toHaveLength(2);
    for (const entry of captured) {
      expectGatewayHeaders(entry);
      if (provider === 'gemini' || provider === 'openai') {
        expect(entry.body.input).toBe(structuredRequest().input);
      } else if (provider === 'claude') {
        expect(entry.body.messages).toEqual([{ role: 'user', content: structuredRequest().input }]);
      } else {
        const messages = entry.body.messages as Array<{ role: string; content: unknown }>;
        expect(messages[1].content).toBe(structuredRequest().input);
      }
    }
  });

  it('interviewerTurn attaches stimulusImage as the single image on the multimodal call', async () => {
    const adapter = providerFor({ provider: 'gemini', model: MODELS.gemini }, KEYS);
    await interviewerTurn(adapter, {
      protocol: makeProtocol(),
      language: 'en',
      turns: [{ seq: 1, role: 'participant', text: 'Here is what I see.' }],
      minutesSinceConsent: 1,
      stimulusImage: IMAGE_ONE,
    });

    expect(captured).toHaveLength(1);
    const input = captured[0].body.input as Array<{ type: string; text?: string; data?: string }>;
    expect(Array.isArray(input)).toBe(true);
    expect(input[1]).toEqual({ type: 'image', mime_type: 'image/png', data: IMAGE_ONE.data });
    expect(input[0].text).toContain('STIMULUS SNAPSHOT');
    expect(input[0].text).toContain('Here is what I see.');
  });
});

describe('dryTransport with multimodal wire bodies', () => {
  const persona = { dryAnswers: [{ text: 'ok' }] } as unknown as Persona;
  const promptText = `[1] PARTICIPANT: I am done talking.\n\nNOW\n${ALL_ASKED}`;

  it('extracts text from array content blocks and input message arrays without crashing', async () => {
    const transport = dryTransport(persona);

    const claude = await transport.interviewer(new Request('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({
        model: 'dry-claude',
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE_ONE.data } },
          { type: 'text', text: promptText },
        ] }],
      }),
    }));
    expect(claude.status).toBe(200);
    expect(JSON.parse((await claude.json()).content[0].text)).toMatchObject({ next: 'end', text: 'Thank you for sharing your experience.' });

    const openai = await transport.interviewer(new Request('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: JSON.stringify({
        model: 'dry-openai',
        input: [{ role: 'user', content: [
          { type: 'input_text', text: promptText },
          { type: 'input_image', image_url: `data:image/png;base64,${IMAGE_ONE.data}` },
        ] }],
      }),
    }));
    expect(openai.status).toBe(200);
    const openaiText = (await openai.json()).output[0].content[0].text;
    expect(JSON.parse(openaiText)).toMatchObject({ next: 'end', text: 'Thank you for sharing your experience.' });

    const gemini = await transport.interviewer(new Request('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      body: JSON.stringify({
        model: 'dry-gemini',
        input: [
          { type: 'text', text: promptText },
          { type: 'image', mime_type: 'image/png', data: IMAGE_ONE.data },
        ],
      }),
    }));
    expect(gemini.status).toBe(200);
    const geminiText = (await gemini.json()).steps[0].content[0].text;
    expect(JSON.parse(geminiText)).toMatchObject({ next: 'end', text: 'Thank you for sharing your experience.' });
  });
});
