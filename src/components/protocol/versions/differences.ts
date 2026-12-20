// What a saved version and an Interview protocol draft say differently, as text,
// for the screen a researcher sees when someone else saved conflicting changes
// to the interview protocol slice first. Computed for display only, by position
// and text; non-interview slices (study framing and analysis protocol) are
// excluded because `saveInterviewProtocol` preserves the server's values for them.

import { languageName, LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import type { GuideItem, LocalizedText, ModelChoice, Protocol } from '@/lib/protocol/types';
import { PROVIDER_MODELS } from '@/lib/providerRegistry';
import { INTERVIEW_DEFAULT_EFFORT, REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { optionWords, S } from '../strings';

function modelName(choice: ModelChoice): string {
  return PROVIDER_MODELS[choice.provider].find((model) => model.id === choice.model)?.label ?? S.models.unlisted;
}

export interface DifferenceLine {
  /** 1-based position in its list, or null for a setting. */
  position: number | null;
  text: string;
}

export interface Difference {
  section: string;
  /** `words` where a participant reads the text: the consent and thank-you pages. */
  voice: 'words' | 'interface';
  /** The language tag of a participant's text. */
  lang?: string;
  /** What a numbered line is called in its section: "block 2", "item 4". */
  noun?: string;
  saved: DifferenceLine[];
  draft: DifferenceLine[];
}

interface Listed {
  section: string;
  lines: string[];
  position: (at: number) => number | null;
  language?: InterviewLanguage;
  noun?: string;
}

const words = (text: LocalizedText, language: keyof LocalizedText) => text[language]?.trim() || '';

export function guideItemText(item: GuideItem): string {
  if (item.kind === 'profile') return `${S.guide.kind.profile}: ${item.field.label}${item.field.extractionHint ? ` (${item.field.extractionHint})` : ''}`;
  const probes = item.probes.filter((probe) => probe.trim() !== '');
  return `${S.guide.kind[item.kind]}: ${item.text}${probes.length > 0 ? `\n${S.guide.probes}: ${probes.join(' · ')}` : ''}`;
}

const listed = (at: number) => at + 1;
const unlisted = () => null;

/** The interview protocol slice as named lists of text, in the order the 5 stages show them. */
function sections(protocol: Protocol, languages: Protocol['languages']): Listed[] {
  const consent = languages.map((language): Listed => ({
    section: `${S.consent.title} (${languageName(language)})`,
    language,
    noun: S.stale.noun.block,
    lines: [
      `${S.consent.label}: ${words(protocol.consent.label, language)}`,
      ...protocol.consent.blocks.map((block) => words(block.text, language)),
      `${S.consent.accept}: ${words(protocol.consent.acceptLabel, language)}`,
    ],
    // The label and the accept button are not numbered blocks.
    position: (at: number) => (at === 0 || at === protocol.consent.blocks.length + 1 ? null : at),
  }));
  const thankYou = languages.map((language): Listed => ({
    section: `${S.thankYou.title} (${languageName(language)})`,
    language,
    lines: [words(protocol.thankYou, language)],
    position: unlisted,
  }));
  const s = S.settings;
  return [
    { section: S.guide.title, lines: protocol.guide.map(guideItemText), position: listed, noun: S.stale.noun.item },
    {
      section: S.stimulus.title,
      lines: protocol.stimulus
        ? [
            `${S.stimulus.titleField}: ${protocol.stimulus.title}`,
            `${S.stimulus.taskField}: ${protocol.stimulus.task}`,
            ...(protocol.stimulus.source.kind === 'url'
              ? [`${S.stimulus.modeOption.url}: ${protocol.stimulus.source.url.trim()}`]
              : [
                  `${S.stimulus.modeOption.html}: ${protocol.stimulus.source.stimulusId} (${protocol.stimulus.source.sha256.slice(0, 12)})`,
                  `${S.stimulus.observeLabel}: ${S.stimulus.observeState[protocol.stimulus.source.observeInteractions ? 'on' : 'off']}`,
                ]),
          ]
        : [S.stimulus.none],
      position: unlisted,
    },
    { section: S.instructions.title, lines: protocol.instructions.map((block) => `${block.title}\n${block.text}`), position: listed, noun: S.stale.noun.item },
    {
      section: S.interviewerStage.title,
      lines: [
        S.models.one.interview(`${modelName(protocol.models.interview)} (${protocol.models.interview.model})`),
        `${s.reasoning}: ${REASONING_EFFORT_LABELS[protocol.models.interview.effort ?? protocol.conversationReasoning ?? INTERVIEW_DEFAULT_EFFORT]}`,
      ],
      position: unlisted,
    },
    {
      section: s.languages,
      lines: [`${s.languages}: ${protocol.languages.map(languageName).join(', ')}`],
      position: unlisted,
    },
    ...consent,
    ...thankYou,
    {
      section: S.thankYou.contact,
      lines: [`${S.thankYou.contact}: ${protocol.researcherContact?.trim() ?? ''}`],
      position: unlisted,
    },
    {
      section: S.voiceStage.title,
      lines: [
        `${s.voice}: ${optionWords(s.voiceMode[protocol.voice])}`,
        `${s.interviewerVoice}: ${optionWords(s.interviewerVoiceMode[protocol.interviewerVoice ?? 'off'])}`,
        `${s.unfinished}: ${optionWords(s.unfinishedMode[protocol.unfinished])}`,
      ],
      position: unlisted,
    },
  ];
}

/** Lines of `a` and `b` that are not in their longest common subsequence. */
function unmatched(a: string[], b: string[]): { a: number[]; b: number[] } {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const left: number[] = [];
  const right: number[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) left.push(i++);
    else right.push(j++);
  }
  while (i < a.length) left.push(i++);
  while (j < b.length) right.push(j++);
  return { a: left, b: right };
}

/** Each interview-protocol section where the saved version and the draft differ, with the lines that differ on each side. */
export function protocolDifferences(saved: Protocol, draft: Protocol): Difference[] {
  const languages = [...new Set([...saved.languages, ...draft.languages])] as Protocol['languages'];
  const before = sections(saved, languages);
  const after = sections(draft, languages);
  return before.flatMap((section, index) => {
    const { a, b } = unmatched(section.lines, after[index].lines);
    if (a.length === 0 && b.length === 0) return [];
    return [{
      section: section.section,
      voice: section.language ? 'words' as const : 'interface' as const,
      lang: section.language ? LANGUAGE_TAGS[section.language] : undefined,
      noun: section.noun,
      saved: a.map((at) => ({ position: section.position(at), text: section.lines[at] })),
      draft: b.map((at) => ({ position: after[index].position(at), text: after[index].lines[at] })),
    }];
  });
}
