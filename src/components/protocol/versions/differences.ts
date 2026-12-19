// What a saved version and a draft say differently, as text, for the screen a
// researcher sees when someone else saved first. Computed for display only,
// by position and text: there is no block id, so a block that was moved, or
// moved and edited, shows as removed from one place and added at another.
// Nothing here merges.

import { languageName, LANGUAGE_TAGS, type InterviewLanguage } from '@/lib/i18n/languages';
import { JOBS, type GuideItem, type LocalizedText, type Protocol } from '@/lib/protocol/types';
import { modelName } from '../Models';
import { optionWords, S } from '../strings';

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

/** The protocol as named lists of text, in the order the place shows them. */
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
    {
      section: S.about.title,
      lines: [
        `${S.about.name}: ${protocol.name}`,
        `${S.about.researchQuestion}: ${protocol.researchQuestion}`,
        `${S.about.description}: ${protocol.description}`,
        `${S.about.topics}: ${protocol.topicAreas.join(' · ')}`,
      ],
      position: unlisted,
    },
    {
      section: S.stimulus.title,
      lines: protocol.stimulus
        ? [
            `${S.stimulus.titleField}: ${protocol.stimulus.title}`,
            `${S.stimulus.taskField}: ${protocol.stimulus.task}`,
            ...(protocol.stimulus.source.kind === 'url'
              ? [`${S.stimulus.modeOption.url}: ${protocol.stimulus.source.url}`]
              : [
                  `${S.stimulus.modeOption.html}: ${protocol.stimulus.source.stimulusId} (${protocol.stimulus.source.sha256.slice(0, 12)})`,
                  `${S.stimulus.observeLabel}: ${S.stimulus.observeState[protocol.stimulus.source.observeInteractions ? 'on' : 'off']}`,
                ]),
          ]
        : [S.stimulus.none],
      position: unlisted,
    },
    ...consent,
    { section: S.guide.title, lines: protocol.guide.map(guideItemText), position: listed, noun: S.stale.noun.item },
    { section: S.instructions.title, lines: protocol.instructions.map((block) => `${block.title}\n${block.text}`), position: listed, noun: S.stale.noun.item },
    ...thankYou,
    {
      section: S.codebook.title,
      lines: protocol.reading.codebook.map((code) => `${code.label}${code.definition ? `: ${code.definition}` : ''}`),
      position: listed,
      noun: S.stale.noun.code,
    },
    {
      section: s.title,
      lines: [
        `${s.languages}: ${protocol.languages.map(languageName).join(', ')}`,
        ...JOBS.map((job) => S.models.one[job](`${modelName(protocol.models[job])} (${protocol.models[job].model})`)),
        `${s.reasoning}: ${optionWords(s.reasoningLevel[protocol.conversationReasoning])}`,
        `${s.voice}: ${optionWords(s.voiceMode[protocol.voice])}`,
        `${s.interviewerVoice}: ${optionWords(s.interviewerVoiceMode[protocol.interviewerVoice ?? 'off'])}`,
        `${s.unfinished}: ${optionWords(s.unfinishedMode[protocol.unfinished])}`,
        `${S.thankYou.contact}: ${protocol.researcherContact ?? ''}`,
        `${s.focus}: ${protocol.reading.focus}`,
        `${s.readingLanguage}: ${languageName(protocol.reading.language)}`,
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

/** Each section where the saved version and the draft differ, with the lines that differ on each side. */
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
