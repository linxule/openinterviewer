import { INTERVIEWER_VOICE_MODES, VOICE_INPUT_MODES } from '@/types';
import { INTERVIEW_LANGUAGES, isInterviewLanguage, type InterviewLanguage } from '@/lib/i18n/languages';
import { REASONING_EFFORTS } from '@/lib/providers/effort';
import { isProviderType, isWellFormedModelId } from '@/lib/providerRegistry';
import { serializedBytes } from '@/lib/byteSize';
import { isSafeExternalStimulusUrl } from '@/lib/stimulus/bridge';
import { HEX64 } from '@/lib/wire/types';
import { isGround } from './ground';
import { projectProtocol } from './project';
import { GUIDE_PROMPT_KINDS, JOBS, UNFINISHED_RETENTION, type LocalizedText, type Protocol } from './types';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Characters per text and items per list, and the stored protocol's UTF-8 size. */
export const PROTOCOL_LIMITS = {
  name: 200,
  description: 10_000,
  researchQuestion: 4_000,
  topics: 50,
  topic: 500,
  consentLabel: 200,
  consentBlocks: 50,
  consentBlock: 20_000,
  acceptLabel: 200,
  guideItems: 200,
  guideId: 100,
  guideText: 4_000,
  probes: 20,
  probe: 1_000,
  profileLabel: 200,
  profileHint: 1_000,
  profileOptions: 20,
  profileOption: 500,
  instructions: 50,
  instructionTitle: 200,
  instructionText: 20_000,
  thankYou: 4_000,
  researcherContact: 200,
  focus: 10_000,
  codes: 500,
  codeId: 200,
  codeLabel: 200,
  codeDefinition: 2_000,
  personId: 200,
  studyId: 200,
  stimulusTitle: 200,
  stimulusTask: 4_000,
  stimulusId: 200,
  stimulusUrl: 4_096,
  bytes: 512 * 1024,
} as const;

/** Where in the protocol a problem is: field names and list positions, outermost first. */
export type ProtocolPath = (string | number)[];

export type ProtocolProblem =
  /** Participant text with no words in a language the study offers. */
  | { kind: 'missing-translation'; path: ProtocolPath; language: InterviewLanguage }
  | { kind: 'too-long'; path: ProtocolPath; max: number }
  | { kind: 'too-many'; path: ProtocolPath; max: number }
  | { kind: 'too-large'; max: number }
  | { kind: 'duplicate-id'; path: ProtocolPath }
  | { kind: 'no-languages' }
  /** Not a value this field can hold. Only a client that does not build protocols with these types sends one. */
  | { kind: 'invalid'; path: ProtocolPath };

export type ProtocolValidation = { ok: true; protocol: Protocol } | { ok: false; problems: ProtocolProblem[] };

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

function checkText(problems: ProtocolProblem[], value: unknown, path: ProtocolPath, max: number) {
  if (typeof value !== 'string') problems.push({ kind: 'invalid', path });
  else if (value.length > max) problems.push({ kind: 'too-long', path, max });
}

function checkId(problems: ProtocolProblem[], value: unknown, path: ProtocolPath, max: number, seen: Set<string>) {
  checkText(problems, value, path, max);
  if (typeof value !== 'string') return;
  if (!ID_PATTERN.test(value)) {
    problems.push({ kind: 'invalid', path });
    return;
  }
  if (seen.has(value)) problems.push({ kind: 'duplicate-id', path });
  seen.add(value);
}

/** Check one code, including its identity within the codebook it is entering. */
export function codeProblems(value: unknown, seen: Set<string>, path: ProtocolPath = []): ProtocolProblem[] {
  if (!isRecord(value)) return [{ kind: 'invalid', path }];
  const problems: ProtocolProblem[] = [];
  checkId(problems, value.id, [...path, 'id'], PROTOCOL_LIMITS.codeId, seen);
  checkText(problems, value.label, [...path, 'label'], PROTOCOL_LIMITS.codeLabel);
  if (value.definition !== undefined) checkText(problems, value.definition, [...path, 'definition'], PROTOCOL_LIMITS.codeDefinition);
  checkText(problems, value.addedBy, [...path, 'addedBy'], PROTOCOL_LIMITS.personId);
  return problems;
}

/**
 * What a save refuses: a value that is not a protocol, a size past its bound,
 * no language, an id used twice, and participant text missing in a language
 * the study offers (that participant would read an empty page). Everything a
 * researcher decides is theirs: which blocks the consent page has, whether
 * there is a guide, which model, what is kept. Words for a language the study
 * does not offer are not stored. Fields this version does not know are dropped.
 */
export function validateProtocol(value: unknown): ProtocolValidation {
  const problems: ProtocolProblem[] = [];
  const invalid = (path: ProtocolPath) => { problems.push({ kind: 'invalid', path }); };

  const text = checkText.bind(null, problems);
  const list = (v: unknown, path: ProtocolPath, max: number, item: (entry: unknown, path: ProtocolPath) => void) => {
    if (!Array.isArray(v)) return invalid(path);
    if (v.length > max) problems.push({ kind: 'too-many', path, max });
    v.forEach((entry, index) => item(entry, [...path, index]));
  };
  const record = (v: unknown, path: ProtocolPath, fields: (r: Record<string, unknown>) => void) => {
    if (!isRecord(v)) return invalid(path);
    fields(v);
  };
  const oneOf = (v: unknown, path: ProtocolPath, allowed: readonly string[]) => {
    if (typeof v !== 'string' || !allowed.includes(v)) invalid(path);
  };

  if (!isRecord(value)) return { ok: false, problems: [{ kind: 'invalid', path: [] }] };
  const p = value;

  let languages: InterviewLanguage[] = [];
  if (!Array.isArray(p.languages) || !p.languages.every(isInterviewLanguage) || new Set(p.languages).size !== p.languages.length) {
    invalid(['languages']);
  } else if (p.languages.length === 0) {
    problems.push({ kind: 'no-languages' });
  } else {
    languages = p.languages;
  }
  const localized = (v: unknown, path: ProtocolPath, max: number) => record(v, path, (r) => {
    for (const language of languages) {
      const words = r[language];
      if (words === undefined || (typeof words === 'string' && words.trim() === '')) {
        problems.push({ kind: 'missing-translation', path, language });
      } else {
        text(words, [...path, language], max);
      }
    }
  });

  text(p.name, ['name'], PROTOCOL_LIMITS.name);
  if (p.ground !== undefined && !isGround(p.ground)) invalid(['ground']);
  text(p.description, ['description'], PROTOCOL_LIMITS.description);
  text(p.researchQuestion, ['researchQuestion'], PROTOCOL_LIMITS.researchQuestion);
  list(p.topicAreas, ['topicAreas'], PROTOCOL_LIMITS.topics, (topic, path) => text(topic, path, PROTOCOL_LIMITS.topic));

  record(p.consent, ['consent'], (consent) => {
    localized(consent.label, ['consent', 'label'], PROTOCOL_LIMITS.consentLabel);
    list(consent.blocks, ['consent', 'blocks'], PROTOCOL_LIMITS.consentBlocks, (block, path) =>
      record(block, path, (b) => localized(b.text, [...path, 'text'], PROTOCOL_LIMITS.consentBlock)));
    localized(consent.acceptLabel, ['consent', 'acceptLabel'], PROTOCOL_LIMITS.acceptLabel);
  });

  const guideIds = new Set<string>();
  list(p.guide, ['guide'], PROTOCOL_LIMITS.guideItems, (item, path) => record(item, path, (g) => {
    checkId(problems, g.id, [...path, 'id'], PROTOCOL_LIMITS.guideId, guideIds);
    if (g.kind === 'profile') {
      record(g.field, [...path, 'field'], (f) => {
        text(f.label, [...path, 'field', 'label'], PROTOCOL_LIMITS.profileLabel);
        text(f.extractionHint, [...path, 'field', 'extractionHint'], PROTOCOL_LIMITS.profileHint);
        if (typeof f.required !== 'boolean') invalid([...path, 'field', 'required']);
        if (f.options !== undefined) {
          list(f.options, [...path, 'field', 'options'], PROTOCOL_LIMITS.profileOptions, (option, optionPath) =>
            text(option, optionPath, PROTOCOL_LIMITS.profileOption));
        }
      });
      return;
    }
    oneOf(g.kind, [...path, 'kind'], GUIDE_PROMPT_KINDS);
    text(g.text, [...path, 'text'], PROTOCOL_LIMITS.guideText);
    list(g.probes, [...path, 'probes'], PROTOCOL_LIMITS.probes, (probe, probePath) => text(probe, probePath, PROTOCOL_LIMITS.probe));
  }));

  list(p.instructions, ['instructions'], PROTOCOL_LIMITS.instructions, (block, path) => record(block, path, (b) => {
    text(b.title, [...path, 'title'], PROTOCOL_LIMITS.instructionTitle);
    text(b.text, [...path, 'text'], PROTOCOL_LIMITS.instructionText);
  }));

  localized(p.thankYou, ['thankYou'], PROTOCOL_LIMITS.thankYou);
  if (p.researcherContact !== undefined) text(p.researcherContact, ['researcherContact'], PROTOCOL_LIMITS.researcherContact);
  oneOf(p.voice, ['voice'], VOICE_INPUT_MODES);
  if (p.interviewerVoice !== undefined) {
    oneOf(p.interviewerVoice, ['interviewerVoice'], INTERVIEWER_VOICE_MODES);
  }
  oneOf(p.unfinished, ['unfinished'], UNFINISHED_RETENTION);
  record(p.models, ['models'], (models) => {
    for (const job of JOBS) {
      record(models[job], ['models', job], (choice) => {
        if (!isProviderType(choice.provider)) invalid(['models', job, 'provider']);
        else if (!isWellFormedModelId(choice.provider, choice.model)) invalid(['models', job, 'model']);
        if (choice.effort !== undefined) {
          oneOf(choice.effort, ['models', job, 'effort'], REASONING_EFFORTS);
        }
      });
    }
  });
  const hasValidInterviewModelEffort =
    isRecord(p.models)
    && isRecord(p.models.interview)
    && typeof p.models.interview.effort === 'string'
    && (REASONING_EFFORTS as readonly string[]).includes(p.models.interview.effort);
  if (p.conversationReasoning !== undefined || !hasValidInterviewModelEffort) {
    oneOf(p.conversationReasoning, ['conversationReasoning'], REASONING_EFFORTS);
  }

  const codeIds = new Set<string>();
  record(p.reading, ['reading'], (reading) => {
    text(reading.focus, ['reading', 'focus'], PROTOCOL_LIMITS.focus);
    oneOf(reading.language, ['reading', 'language'], INTERVIEW_LANGUAGES);
    list(reading.codebook, ['reading', 'codebook'], PROTOCOL_LIMITS.codes, (code, path) => {
      problems.push(...codeProblems(code, codeIds, path));
    });
  });
  if (p.stimulus !== undefined && p.stimulus !== null) {
    record(p.stimulus, ['stimulus'], (stim) => {
      text(stim.title, ['stimulus', 'title'], PROTOCOL_LIMITS.stimulusTitle);
      text(stim.task, ['stimulus', 'task'], PROTOCOL_LIMITS.stimulusTask);
      record(stim.source, ['stimulus', 'source'], (src) => {
        if (src.kind === 'url') {
          text(src.url, ['stimulus', 'source', 'url'], PROTOCOL_LIMITS.stimulusUrl);
          if (typeof src.url === 'string' && !isSafeExternalStimulusUrl(src.url)) {
            invalid(['stimulus', 'source', 'url']);
          }
          if (src.observeInteractions !== undefined && src.observeInteractions !== false) {
            invalid(['stimulus', 'source', 'observeInteractions']);
          }
        } else if (src.kind === 'html') {
          text(src.stimulusId, ['stimulus', 'source', 'stimulusId'], PROTOCOL_LIMITS.stimulusId);
          if (typeof src.stimulusId === 'string' && !ID_PATTERN.test(src.stimulusId)) {
            invalid(['stimulus', 'source', 'stimulusId']);
          }
          if (typeof src.sha256 !== 'string' || !HEX64.test(src.sha256)) {
            invalid(['stimulus', 'source', 'sha256']);
          }
          if (src.observeInteractions !== undefined && typeof src.observeInteractions !== 'boolean') {
            invalid(['stimulus', 'source', 'observeInteractions']);
          }
        } else {
          invalid(['stimulus', 'source', 'kind']);
        }
      });
    });
  }
  if (p.parentStudyId !== undefined) {
    text(p.parentStudyId, ['parentStudyId'], PROTOCOL_LIMITS.studyId);
    if (typeof p.parentStudyId === 'string' && !/^[A-Za-z0-9-]+$/.test(p.parentStudyId)) invalid(['parentStudyId']);
  }

  if (problems.length > 0) return { ok: false, problems };

  const protocol = projectProtocol(p);
  const offered = (words: LocalizedText): LocalizedText =>
    Object.fromEntries(languages.map((language) => [language, words[language]]));
  protocol.consent = {
    label: offered(protocol.consent.label),
    blocks: protocol.consent.blocks.map((block) => ({ text: offered(block.text) })),
    acceptLabel: offered(protocol.consent.acceptLabel),
  };
  protocol.thankYou = offered(protocol.thankYou);
  if (protocol.researcherContact?.trim() === '') delete protocol.researcherContact;
  if (protocol.stimulus?.source.kind === 'url') {
    protocol.stimulus = {
      ...protocol.stimulus,
      source: { kind: 'url', url: protocol.stimulus.source.url.trim() },
    };
  }

  return serializedBytes(protocol) > PROTOCOL_LIMITS.bytes
    ? { ok: false, problems: [{ kind: 'too-large', max: PROTOCOL_LIMITS.bytes }] }
    : { ok: true, protocol };
}
