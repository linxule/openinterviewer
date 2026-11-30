import { describe, expect, it } from 'vitest';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import { renderConsentPage } from '@/lib/protocol/consentPage';
import { storedModelOf, upgradeProtocol, type V5Transport } from '@/lib/protocol/upgrade';
import { V5_MODEL_NAMES, V5_PROVIDER_NAMES } from '@/lib/protocol/v5Words';
import type { AIProviderType } from '@/types';
import released from './v548/consentPages.json';

// consentPages.json is generated from the v5.4.8 tag by ./v548/generate.mjs.

type Setting = { transport: V5Transport; provider: AIProviderType; model: string; commitment?: 'fixed' | 'may-change' };
const studies = released.studies as Record<string, Record<string, unknown>>;
const collapse = (words: string) => words.replace(/\s+/g, ' ').trim();
/** A default no fixture study stores: a page that names it took the wrong model. */
const NOT_STORED = { provider: 'gemini', model: 'gemini-4-argon' } as const;

describe('an upgraded 5.x study', () => {
  it('names providers and models as the released page did', () => {
    expect({ providers: V5_PROVIDER_NAMES, models: V5_MODEL_NAMES }).toEqual(released.names);
  });

  it.each(released.pages.map((page) => [page.study, page.setting.transport, page.setting.provider, page.setting.commitment ?? 'no commitment', page.language, page]))(
    'shows every sentence the released 5.4.8 page showed, apart from its untrue time estimate: %s over %s to %s, %s, in %s',
    (_study, _transport, _provider, _commitment, _language, { study, setting, language, text }) => {
      const { transport, provider, model, commitment } = setting as Setting;
      const stored = { ...studies[study], aiProvider: provider, aiModel: model, ...(commitment ? { aiProviderCommitment: commitment } : {}) };
      const page = renderConsentPage(upgradeProtocol(stored, { defaultModel: NOT_STORED, transport, readingLanguage: 'en' }), language as InterviewLanguage);
      expect(collapse([page.label, page.name, ...page.blocks, page.acceptLabel].join(' '))).toBe(text);
    },
  );

  it('counts a model as stored only when it names a 5.x provider and a model id', () => {
    expect(storedModelOf({ aiProvider: 'openrouter', aiModel: 'openai/gpt-6-luna' })).toEqual({ provider: 'openrouter', model: 'openai/gpt-6-luna' });
    expect(storedModelOf({ aiProvider: 'mistral', aiModel: 'large' })).toBeNull();
    expect(storedModelOf({ aiProvider: 'claude', aiModel: ' ' })).toBeNull();
    expect(storedModelOf({ aiModel: 'claude-sonnet-5' })).toBeNull();
  });

  it('makes no promise about a model the study never stored: it runs on the default, with no disclosure or commitment', () => {
    const page = released.pages.find((candidate) => candidate.study === 'allLanguages' && candidate.setting.commitment === 'fixed' && candidate.language === 'en')!;
    const stored = { ...studies[page.study], aiProviderCommitment: 'fixed' };
    const protocol = upgradeProtocol(stored, { defaultModel: NOT_STORED, transport: 'cloudflare-gateway', readingLanguage: 'en' });
    expect(Object.values(protocol.models)).toEqual(Array(4).fill(NOT_STORED));
    const words = collapse(renderConsentPage(protocol, 'en').blocks.join(' '));
    expect(words).not.toMatch(/Your responses are sent|The interview and any later analysis|Google Gemini|Gemini 4 Argon/);
    // The notice keeps its label before the rest of what the released page showed there.
    expect(words).toContain('Data notice: If you use the microphone, your recording is sent to Cloudflare');
  });

  it('converts a bare stored record without throwing: missing lists are empty and missing texts absent', () => {
    const protocol = upgradeProtocol({ id: 'bare', name: 'Bare' }, {
      defaultModel: { provider: 'claude', model: 'claude-sonnet-5' }, transport: 'cloudflare-gateway', readingLanguage: 'en',
    });
    expect(protocol).toMatchObject({ name: 'Bare', description: '', researchQuestion: '', topicAreas: [], languages: ['en'], voice: 'off' });
    expect(protocol.guide.map((item) => item.kind)).toEqual(['opening', 'closing', 'closing']);
    expect(protocol.instructions.map((instruction) => instruction.title)).toEqual(['How to ask', 'How far to follow up', 'Order of the interview']);
    expect(protocol).not.toHaveProperty('researcherContact');
    expect(protocol).not.toHaveProperty('parentStudyId');
    // No consent text of the researcher's: the page opens with the outline.
    expect(renderConsentPage(protocol, 'en').blocks[0]).toMatch(/^Interview Structure\n/);
  });

  it('reads a malformed stored record as far as it is well formed', () => {
    const protocol = upgradeProtocol({
      id: 'odd', name: 'Odd', coreQuestions: ['Kept?', 7, null], topicAreas: 'not a list', interviewLanguages: ['fr', 'xx', 'fr'],
      profileSchema: [{ id: 'role', label: 'Role', required: true }, { label: 'no id' }, 'junk'],
      aiBehavior: 'unknown', voiceInput: 'telepathy', consentText: 'Texte.', consentTextTranslations: { en: 5 },
    }, { defaultModel: { provider: 'openai', model: 'gpt-6-sol' }, transport: 'direct', readingLanguage: 'fr' });
    expect(protocol.languages).toEqual(['fr']);
    expect(protocol.topicAreas).toEqual([]);
    expect(protocol.voice).toBe('off');
    expect(protocol.guide.map((item) => item.id)).toEqual(['opening', 'role', 'question-1', 'closing-1', 'closing-2']);
    expect(protocol.guide[1]).toMatchObject({ kind: 'profile', field: { label: 'Role', extractionHint: '', required: true } });
  });
});
