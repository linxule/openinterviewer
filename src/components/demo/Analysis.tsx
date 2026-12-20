import { Code, Facts, Section } from '@/components/ui';
import { S as AS } from '@/components/studyAnalysis/strings';
import { EvidenceCitation } from './EvidenceCitation';
import { keptPassages, type DemoInterview } from './records';
import type { DemoSession } from './useDemo';

export function DemoAnalysis({ demo }: { demo: DemoSession }) {
  const { script } = demo;
  const { interviews, protocol } = demo.study;
  const visitor = script.participant.number;

  return (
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
  );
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
