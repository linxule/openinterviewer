// Regenerates consentPages.json: the text the released 5.4.8 consent page
// showed for each fixture study, setting and language, built from the tag's
// own message tables and model lists by the tag's page logic (Consent.tsx).
// Run from the repository root with the tag fetched:
//   git fetch origin tag v5.4.8 && node tests/unit/protocol/v548/generate.mjs
// The time estimate the tag showed is left out on purpose; see the test.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TAG = 'v5.4.8';
const LANGUAGES = ['en', 'zh', 'fr', 'ja', 'ko', 'es'];
const show = (path) => execFileSync('git', ['show', `${TAG}:${path}`], { encoding: 'utf8' });
const dir = mkdtempSync(join(tmpdir(), 'oi-v548-'));
const copy = (path, name) => writeFileSync(join(dir, name), show(path)
  // Every alias import these files make is type-only, so any module that loads will do.
  .replace(/from '@\/[^']+'/g, "from './types.ts'")
  .replace(/from '\.\/en'/g, "from './en.ts'"));
copy('src/types.ts', 'types.ts');
copy('src/lib/providerRegistry.ts', 'providerRegistry.ts');
// The registry imports a type in a value import, which type stripping cannot drop.
const registry = join(dir, 'providerRegistry.ts');
writeFileSync(registry, `type AIProviderType = import('./types.ts').AIProviderType;\n${readFileSync(registry, 'utf8').replace(/^\s*AIProviderType,\n/m, '')}`);
for (const language of LANGUAGES) copy(`src/lib/i18n/messages/${language}.ts`, `${language}.ts`);

const { PROVIDER_MODELS, PROVIDER_OPTIONS } = await import(join(dir, 'providerRegistry.ts'));
const messages = Object.fromEntries(await Promise.all(LANGUAGES.map(async (language) =>
  [language, (await import(join(dir, `${language}.ts`)))[language].consent])));

const STUDIES = {
  allLanguages: {
    id: 'study-all', name: 'Classroom AI, spring',
    consentText: 'English consent text.\n\nYou may stop at any time.',
    interviewLanguages: LANGUAGES,
    consentTextTranslations: { zh: '中文同意文本。', fr: 'Texte de consentement.', ja: '日本語の同意文です。', ko: '한국어 동의문입니다.', es: 'Texto de consentimiento.' },
    coreQuestions: ['One?', 'Two?', 'Three?'], voiceInput: 'installation', researcherContact: 'a.silva@uni.edu',
  },
  englishOnly: { id: 'study-en', name: 'Plain study', consentText: 'Plain consent.', coreQuestions: ['Only one?'] },
  frenchFirst: {
    id: 'study-fr', name: 'Étude', consentText: 'Texte en premier.', interviewLanguages: ['fr', 'en'],
    consentTextTranslations: { en: 'English second.' }, coreQuestions: ['Un ?', 'Deux ?'], voiceInput: 'device', researcherContact: 'Équipe de recherche',
  },
  threeLanguages: {
    id: 'study-jke', name: 'ブラウザ', consentText: 'ブラウザの研究です。', interviewLanguages: ['ja', 'ko', 'es'],
    consentTextTranslations: { ko: '브라우저 연구입니다.', es: 'Estudio del navegador.' }, coreQuestions: ['一?'], voiceInput: 'browser',
  },
};

// Every branch of the tag's disclosure and commitment logic.
const SETTINGS = [
  { transport: 'cloudflare-gateway', provider: 'claude', model: 'claude-sonnet-5' },
  { transport: 'cloudflare-gateway', provider: 'openrouter', model: 'anthropic/claude-sonnet-5', commitment: 'fixed' },
  { transport: 'cloudflare-gateway', provider: 'gemini', model: 'a-model-the-list-lacks', commitment: 'fixed' },
  { transport: 'gateway', provider: 'gemini', model: 'gemini-3.8-flash', commitment: 'may-change' },
  { transport: 'direct', provider: 'openai', model: 'gpt-6-sol', commitment: 'fixed' },
  { transport: 'direct', provider: 'openrouter', model: 'openai/gpt-6-luna', commitment: 'may-change' },
];

STUDIES.allLanguagesDeviceVoice = { ...STUDIES.allLanguages, voiceInput: 'device' };
STUDIES.allLanguagesBrowserVoice = { ...STUDIES.allLanguages, voiceInput: 'browser', researcherContact: undefined };

const CASES = [
  ...SETTINGS.map((setting) => ['allLanguages', setting]),
  ['englishOnly', SETTINGS[0]],
  ['frenchFirst', SETTINGS[1]],
  ['threeLanguages', SETTINGS[3]],
  ['allLanguagesDeviceVoice', SETTINGS[4]],
  ['allLanguagesBrowserVoice', SETTINGS[5]],
];

/** The tag's Consent.tsx, as words: label, name, consent text, outline, data notice, button. */
function page(study, setting, language) {
  const m = messages[language];
  const languages = study.interviewLanguages?.length ? study.interviewLanguages : ['en'];
  const consentText = language === languages[0] ? study.consentText || '' : study.consentTextTranslations?.[language] ?? '';
  const providerName = PROVIDER_OPTIONS.find((option) => option.id === setting.provider).label;
  const modelName = PROVIDER_MODELS[setting.provider].find((model) => model.id === setting.model)?.label ?? setting.model;
  const commitment = setting.commitment === 'fixed'
    ? setting.provider === 'openrouter' ? m.commitment.fixedOpenRouter(modelName) : m.commitment.fixed(modelName, providerName)
    : setting.commitment === 'may-change' ? m.commitment.mayChange : null;
  const disclosure = setting.transport === 'cloudflare-gateway'
    ? setting.provider === 'openrouter' ? m.transport.cloudflareGatewayOpenRouter : m.transport.cloudflareGateway(providerName)
    : setting.transport === 'gateway' ? m.transport.vercelGateway(providerName)
    : setting.provider === 'openrouter' ? m.transport.directOpenRouter : m.transport.direct(providerName);
  const voice = ['installation', 'browser', 'device'].includes(study.voiceInput) ? m.voice[study.voiceInput] : null;
  return [
    m.label, study.name, consentText,
    m.structureTitle,
    '1.', m.background, m.backgroundHint,
    '2.', m.coreQuestions(study.coreQuestions.length), m.coreHint,
    '3.', m.followUps, m.followUpsHint,
    '4.', m.feedback, m.feedbackHint,
    m.dataNoticeLabel, disclosure, commitment, voice, m.controller,
    study.researcherContact ? `${m.researcherContact} ${study.researcherContact}` : null,
    m.accept,
  ].filter((part) => part !== null).join(' ').replace(/\s+/g, ' ').trim();
}

const commit = execFileSync('git', ['rev-list', '-n', '1', TAG], { encoding: 'utf8' }).trim();
const pages = CASES.flatMap(([name, setting]) => {
  const study = STUDIES[name];
  const languages = study.interviewLanguages?.length ? study.interviewLanguages : ['en'];
  return languages.map((language) => ({ study: name, setting, language, text: page(study, setting, language) }));
});
const names = {
  providers: Object.fromEntries(PROVIDER_OPTIONS.map((option) => [option.id, option.label])),
  models: Object.fromEntries(Object.entries(PROVIDER_MODELS).map(([provider, models]) =>
    [provider, Object.fromEntries(models.map((model) => [model.id, model.label]))])),
};
writeFileSync(new URL('./consentPages.json', import.meta.url), `${JSON.stringify({ tag: TAG, commit, names, studies: STUDIES, pages }, null, 2)}\n`);
console.log(`wrote ${pages.length} pages from ${TAG} (${commit})`);
