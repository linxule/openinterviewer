import { ENDING_WORDS } from '@/components/ui/words';
import { analysisCsvRow } from '@/lib/export/analysisFiles';
import { escapeMarkdownInline, quoteBlock } from '@/lib/export/transcriptsMarkdown';
import { LANGUAGE_ENGLISH_NAMES, LANGUAGE_TAGS } from '@/lib/i18n/languages';
import { DEFAULT_READING_META, keptPassages, type DemoStudy } from './records';
import type { DemoScript } from './script';
import { CONSENT_LABELS, type DemoModelSetting } from './study';

export const DEMO_FILES = [
  'transcripts.md',
  'interview-protocol.md',
  'analysis-protocol.md',
  'interviews.csv',
  'readings.csv',
  'passages.csv',
  'study.json',
  'consent-en.md',
] as const;
export type DemoFile = (typeof DEMO_FILES)[number];

function formatAnalysisModel({ provider, name, reasoning }: DemoModelSetting): string {
  return `${provider}:${name} (${reasoning} reasoning)`;
}

export function previewFile(file: DemoFile, { id, researcher, branches }: DemoScript, { protocol, version, collecting, interviews }: DemoStudy): string {
  switch (file) {
    case 'transcripts.md': {
      const sections = interviews.map((interview) => {
        const turns = interview.turns.map((turn, index) => {
          const speaker = turn.speaker === 'interviewer' ? 'Interviewer' : 'Participant';
          return `### Turn ${index + 1} · ${speaker}\n\n${quoteBlock(turn.text)}`;
        });
        const passages = keptPassages(interview).map((passage) => {
          const heading = `- Turn ${passage.turn} · ${escapeMarkdownInline(passage.code)} · ${researcher}`;
          return passage.source === 'person' ? `${heading}\n\n${quoteBlock(passage.memo)}` : heading;
        });
        const memos = interview.memos.map(({ text }) => `${researcher}:\n\n${quoteBlock(text)}`);
        return [
          `## Interview ${interview.number} · ${escapeMarkdownInline(interview.participant)}`,
          `Reference: ${interview.reference}\n\nEnding: ${ENDING_WORDS[interview.ending]}`,
          ...turns,
          ...(passages.length > 0 ? ['### Kept passages', ...passages] : []),
          ...(memos.length > 0 ? ['### Interview memos', ...memos] : []),
        ].join('\n\n');
      });
      return [`# ${escapeMarkdownInline(protocol.name)}`, ...sections].join('\n\n') + '\n';
    }
    case 'interview-protocol.md': {
      const languages = protocol.languages
        .map((lang) => `${LANGUAGE_ENGLISH_NAMES[lang]} (${LANGUAGE_TAGS[lang]})`)
        .join(', ');
      const guideLines = protocol.topicGuide.map(
        (question, index) => `${index + 1}. Question: ${escapeMarkdownInline(question)}`,
      );
      return [
        `# ${escapeMarkdownInline(protocol.name)} — interview protocol`,
        [
          `- Study ID: ${escapeMarkdownInline(id)}`,
          `- Version: ${version.number}`,
          `- Saved by: ${escapeMarkdownInline(researcher)}`,
        ].join('\n'),
        '## Research context',
        `- Research question: ${escapeMarkdownInline(protocol.researchQuestion)}`,
        '## Interview guide',
        guideLines.join('\n'),
        '## Live AI interviewer',
        [
          `- Languages: ${languages}`,
          `- Interviewer model: ${protocol.models.interview.provider}:${protocol.models.interview.name}`,
          `- Interviewer reasoning: ${protocol.models.interview.reasoning}`,
          `- Voice input: ${protocol.voice.toLowerCase()}`,
        ].join('\n'),
        '### Interviewer instructions',
        quoteBlock(protocol.instructions),
      ].join('\n\n') + '\n';
    }
    case 'analysis-protocol.md': {
      const activeCodes = protocol.codebook.map((label) => label.trim()).filter((label) => label.length > 0);
      const codes =
        activeCodes.length === 0
          ? 'No codes in this version.'
          : activeCodes
              .map((label) => `- **${escapeMarkdownInline(label)}** (added by ${escapeMarkdownInline(researcher)})`)
              .join('\n');
      return [
        `# ${escapeMarkdownInline(protocol.name)} — analysis protocol`,
        [
          `- Study ID: ${escapeMarkdownInline(id)}`,
          `- Version: ${version.number}`,
          `- Saved by: ${escapeMarkdownInline(researcher)}`,
        ].join('\n'),
        '## Research question',
        escapeMarkdownInline(protocol.researchQuestion),
        '## Reading focus and language',
        [
          `- Output language: ${LANGUAGE_ENGLISH_NAMES.en} (${LANGUAGE_TAGS.en})`,
          `- Focus: ${escapeMarkdownInline(protocol.readingFocus || 'none')}`,
        ].join('\n'),
        '## Analysis models',
        [
          `- Reading model: ${formatAnalysisModel(protocol.models.reading)}`,
          `- Comparison model: ${formatAnalysisModel(protocol.models.crossCase)}`,
          `- Explore model: ${formatAnalysisModel(protocol.models.explore)}`,
        ].join('\n'),
        '## Codebook',
        codes,
      ].join('\n\n') + '\n';
    }
    case 'interviews.csv':
      return analysisCsvRow(['interview', 'participant', 'reference', 'ending', 'consent_language', 'path', 'turns'])
        + interviews.map(({ number, participant, reference, ending, language, path, turns }) => analysisCsvRow([
          number, participant, reference, ENDING_WORDS[ending], language, path && branches[path].label, turns.length,
        ])).join('');
    case 'readings.csv':
      return analysisCsvRow([
        'interview',
        'reference',
        'source',
        'requested_provider',
        'requested_model',
        'requested_effort',
        'theme',
        'evidence_turn',
      ])
        + interviews.flatMap((interview) => {
          const source = interview.source ?? 'live';
          const rows: string[] = [];
          if (interview.reading) {
            const meta = interview.readingMeta ?? DEFAULT_READING_META;
            rows.push(analysisCsvRow([
              interview.number,
              interview.reference,
              source,
              meta.provider,
              meta.model,
              meta.effort,
              interview.reading.theme,
              interview.reading.evidenceTurn,
            ]));
          }
          if (interview.contrastingReading) {
            const contrast = interview.contrastingReading;
            rows.push(analysisCsvRow([
              interview.number,
              interview.reference,
              source,
              contrast.provider,
              contrast.model,
              contrast.effort,
              contrast.theme,
              contrast.evidenceTurn,
            ]));
          }
          return rows;
        }).join('');
    case 'passages.csv':
      return analysisCsvRow(['interview', 'reference', 'turn', 'code', 'marked_by', 'source', 'text', 'memo'])
        + interviews.flatMap((interview) => keptPassages(interview).map((passage) => analysisCsvRow([
          interview.number, interview.reference, passage.turn, passage.code, researcher, passage.source,
          interview.turns[passage.turn - 1].text, passage.source === 'person' ? passage.memo : '',
        ]))).join('');
    case 'study.json':
      return JSON.stringify({
        studyId: id,
        scripted: true,
        version: version.number,
        collecting,
        protocol,
        interviews: interviews.map((interview) => ({ ...interview, passages: keptPassages(interview) })),
      }, null, 2) + '\n';
    case 'consent-en.md':
      return [
        `# ${escapeMarkdownInline(protocol.name)}`,
        CONSENT_LABELS.en,
        ...protocol.consent.en.clauses,
        `Accept button: ${protocol.consent.en.acceptLabel}`,
      ].join('\n\n') + '\n';
  }
}
