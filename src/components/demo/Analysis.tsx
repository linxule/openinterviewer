import { useRef } from 'react';
import { Button, Choice, Code, Coordinate, Facts, Section, useFocusNext } from '@/components/ui';
import { S as AS } from '@/components/studyAnalysis/strings';
import { REASONING_EFFORT_LABELS } from '@/lib/providers/effort';
import { EvidenceCitation } from './EvidenceCitation';
import { keptPassages, type DemoInterview } from './records';
import type { DemoTranscriptQuestion } from './script';
import type { DemoAnalysisMode, DemoSession } from './useDemo';

const MODES: readonly { value: DemoAnalysisMode; label: string }[] = [
  { value: 'compare', label: 'Compare marked passages' },
  { value: 'ask', label: 'Ask about whole transcripts' },
];

export function DemoAnalysis({ demo }: { demo: DemoSession }) {
  const { script } = demo;
  const { interviews, protocol } = demo.study;
  const visitor = script.participant.number;
  const mode = demo.workspace.analysisMode;

  return (
    <>
      <Choice legend="Across interviews" value={mode} options={MODES} onChange={(value) => demo.changeWorkspace('analysisMode', value)} className="mt-4" />
      {mode === 'ask' ? <AskTranscripts demo={demo} /> : (
        <>
          <Section id="demo-comparison" title="Cross-interview comparison">
            <ol className="max-w-measure space-y-8">
              {script.findings.map((finding) => {
                const evidence = interviews.flatMap((interview) => {
                  const turn = interview.number === visitor ? finding.participantTurn(interview) : finding.seedTurns[interview.number];
                  return turn && interview.turns[turn - 1]?.speaker === 'participant' ? [{ interview, turn }] : [];
                });
                return (
                  <li key={finding.id} className="space-y-2">
                    <h3 className="text-heading text-ink-900">{finding.title}</h3>
                    <p>{finding.text}</p>
                    <p><Facts items={[`Supporting passages from ${evidence.length} of ${interviews.length} interviews`]} /></p>
                    <ul className="space-y-2" aria-label={`Citations: ${finding.title}`}>
                      {evidence.map(({ interview, turn }) => (
                        <li key={interview.number}>
                          <EvidenceCitation
                            interview={interview}
                            visitor={visitor}
                            turn={turn}
                            label={`Interview ${interview.number} · t.${turn}`}
                            onTrace={() => demo.openInterview(interview.number, turn)}
                          />
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ol>
          </Section>
          <Section id="demo-matrix" title={AS.matrix.title} intro="Counts include passages marked by a person or kept from a suggestion.">
            <CodeMatrix interviews={interviews} codebook={protocol.codebook} />
          </Section>
        </>
      )}
    </>
  );
}

/**
 * Questions about whole transcripts. The demo offers only questions it holds
 * a pre-written answer for, so nothing claims to have answered what the
 * visitor typed; every cited turn traces to its interview.
 */
function AskTranscripts({ demo }: { demo: DemoSession }) {
  const { script } = demo;
  const { interviews, savedProtocol } = demo.study;
  const asked = script.transcriptQuestions.find((question) => question.id === demo.workspace.askedQuestionId);
  const answerHeading = useRef<HTMLHeadingElement>(null);
  const focusAnswer = useFocusNext(() => answerHeading.current);
  const explore = savedProtocol.models.explore;

  return (
    <Section id="demo-ask" title="Ask about whole transcripts" intro={`An answer rests on the whole transcripts, not on their readings: here, all ${interviews.length} interviews.`}>
      <div className="max-w-measure space-y-8">
        <ul aria-label="Questions" className="space-y-2">
          {script.transcriptQuestions.map((question) => (
            <li key={question.id}>
              <Button
                type="button"
                variant="text"
                className="text-left"
                aria-pressed={question.id === asked?.id}
                onClick={() => {
                  focusAnswer(null);
                  demo.changeWorkspace('askedQuestionId', question.id);
                }}
              >
                {question.question}
              </Button>
            </li>
          ))}
        </ul>
        {asked ? (
          <section aria-labelledby="demo-answer-heading" className="space-y-4">
            <h3 ref={answerHeading} id="demo-answer-heading" tabIndex={-1} className="text-heading text-ink-900">{asked.question}</h3>
            <p>
              <Facts items={[
                <Coordinate key="model">{explore.name}</Coordinate>,
                `${REASONING_EFFORT_LABELS[explore.reasoning]} thinking`,
                'Pre-written for this demo. No model answered this question.',
              ]} />
            </p>
            <p className="text-prose text-ink-900">{asked.answer}</p>
            <ul aria-label={`Citations: ${asked.question}`} className="space-y-4">
              {answerCitations(asked, interviews, script.participant.number, script.sampleImport.number).map(({ interview, turn, note }) => (
                <li key={`${asked.id}-${interview.number}-${turn}`} className="space-y-1">
                  <p>{note}</p>
                  <EvidenceCitation
                    interview={interview}
                    visitor={script.participant.number}
                    turn={turn}
                    label={`Interview ${interview.number} · t.${turn}`}
                    onTrace={() => demo.openInterview(interview.number, turn)}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Section>
  );
}

/** The turns an answer cites in the interviews the study holds now: the seeded ones, the visitor's, an imported one. */
function answerCitations(question: DemoTranscriptQuestion, interviews: readonly DemoInterview[], visitor: number, imported: number) {
  return interviews.flatMap((interview) => {
    if (interview.number === visitor) {
      const cited = question.visitorCitation?.(interview);
      return cited ? [{ interview, ...cited }] : [];
    }
    if (interview.number === imported) {
      return question.importedCitation ? [{ interview, ...question.importedCitation }] : [];
    }
    return question.seedCitations.filter((cited) => cited.number === interview.number).map(({ turn, note }) => ({ interview, turn, note }));
  });
}

function CodeMatrix({ interviews, codebook }: {
  interviews: readonly DemoInterview[];
  codebook: readonly string[];
}) {
  const activeCodebook = codebook.map((code) => code.trim()).filter((code) => code.length > 0);
  const passages = interviews.map(keptPassages);
  const codes = new Set([...activeCodebook, ...passages.flatMap((items) => items.map((passage) => passage.code))]);

  return (
    <div role="region" aria-label="Code counts by interview" tabIndex={0} className="overflow-x-auto">
      <table className="w-full border-collapse text-meta">
        <caption className="sr-only">{AS.matrix.title}</caption>
        <thead>
          <tr className="text-ink-900">
            <th scope="col" className="py-2 pr-6 text-left">{AS.matrix.codeColumn}</th>
            {interviews.map(({ number }) => (
              <th key={number} scope="col" className="whitespace-nowrap px-4 py-2 text-right">{AS.interviewName(number)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from(codes, (code) => (
            <tr key={code}>
              <th scope="row" className="whitespace-nowrap py-3 pr-6 text-left"><Code label={code} proposed={!activeCodebook.includes(code)} /></th>
              {passages.map((items, index) => (
                <td key={interviews[index].number} className="px-4 py-3 text-right tabular-nums text-ink-700">
                  {items.filter((passage) => passage.code === code).length}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
