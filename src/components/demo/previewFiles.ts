import { ENDING_WORDS } from '@/components/ui/words';
import { analysisCsvRow } from '@/lib/export/analysisFiles';
import { escapeMarkdownInline, quoteBlock } from '@/lib/export/transcriptsMarkdown';
import { BRANCHES } from './maya';
import { keptPassages, type DemoStudy } from './records';
import { CONSENT_LABELS, DEMO_RESEARCHER, DEMO_STUDY_ID } from './study';

export const DEMO_FILES = ['transcripts.md', 'interviews.csv', 'passages.csv', 'study.json', 'consent-en.md'] as const;
export type DemoFile = (typeof DEMO_FILES)[number];

export function previewFile(file: DemoFile, { protocol, version, collecting, interviews }: DemoStudy): string {
  switch (file) {
    case 'transcripts.md': {
      const sections = interviews.map((interview) => {
        const turns = interview.turns.map((turn, index) => {
          const speaker = turn.speaker === 'interviewer' ? 'Interviewer' : 'Participant';
          return `### Turn ${index + 1} · ${speaker}\n\n${quoteBlock(turn.text)}`;
        });
        const passages = keptPassages(interview).map((passage) => {
          const heading = `- Turn ${passage.turn} · ${escapeMarkdownInline(passage.code)} · ${DEMO_RESEARCHER}`;
          return passage.source === 'person' ? `${heading}\n\n${quoteBlock(passage.memo)}` : heading;
        });
        const memos = interview.memos.map(({ text }) => `${DEMO_RESEARCHER}:\n\n${quoteBlock(text)}`);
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
    case 'interviews.csv':
      return analysisCsvRow(['interview', 'participant', 'reference', 'ending', 'consent_language', 'path', 'turns'])
        + interviews.map(({ number, participant, reference, ending, language, path, turns }) => analysisCsvRow([
          number, participant, reference, ENDING_WORDS[ending], language, path && BRANCHES[path].label, turns.length,
        ])).join('');
    case 'passages.csv':
      return analysisCsvRow(['interview', 'reference', 'turn', 'code', 'marked_by', 'source', 'text', 'memo'])
        + interviews.flatMap((interview) => keptPassages(interview).map((passage) => analysisCsvRow([
          interview.number, interview.reference, passage.turn, passage.code, DEMO_RESEARCHER, passage.source,
          interview.turns[passage.turn - 1].text, passage.source === 'person' ? passage.memo : '',
        ]))).join('');
    case 'study.json':
      return JSON.stringify({
        studyId: DEMO_STUDY_ID,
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
