import { Code, Coordinate, Facts, Section } from '@/components/ui';
import { EvidenceCitation } from './EvidenceCitation';
import { BRANCHES, MAYA_NUMBER } from './maya';
import { keptPassages, type DemoInterview } from './records';
import type { DemoSession } from './useDemo';

interface Finding {
  id: string;
  title: string;
  text: string;
  seedTurns: Partial<Record<number, number>>;
  mayaTurn: (interview: DemoInterview) => number | undefined;
}

const FINDINGS: readonly Finding[] = [
  {
    id: 'context',
    title: 'A title cannot tell you why you saved a link',
    text: 'The product lead had to search their notes. The engineer opened several similar links to recover the reason for saving.',
    seedTurns: { 1: 4, 3: 4 },
    mayaTurn: ({ path }) => path === 'project' || path === 'curiosity' ? 4 : undefined,
  },
  {
    id: 'obligation',
    title: 'A recommendation can start to feel like an assignment',
    text: 'A promise to a colleague and an expectation in a seminar both kept articles on the list after the reason to read had faded.',
    seedTurns: { 1: 6, 2: 4 },
    mayaTurn: ({ path }) => path === 'recommendation' ? 4 : undefined,
  },
  {
    id: 'expiry',
    title: 'Readers want different links to expire at different times',
    text: 'The seminar reader would keep what they cited. The engineer would keep links that still had a reason attached.',
    seedTurns: { 2: 6, 3: 6 },
    mayaTurn: ({ path, turns }) => path === 'curiosity' && turns[5]?.text === BRANCHES.curiosity.thirdChoices[1].text
      ? 6
      : undefined,
  },
];

export function DemoAnalysis({ demo }: { demo: DemoSession }) {
  const { interviews, protocol } = demo.study;

  return (
    <>
      <Section id="demo-comparison" title="Cross-interview comparison">
        <ol className="max-w-measure space-y-8">
          {FINDINGS.map((finding) => {
            const evidence = interviews.flatMap((interview) => {
              const turn = interview.number === MAYA_NUMBER ? finding.mayaTurn(interview) : finding.seedTurns[interview.number];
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
      <Section id="demo-matrix" title="Code-by-interview matrix" intro="Counts include passages marked by a person or kept from a suggestion.">
        <CodeMatrix interviews={interviews} codebook={protocol.codebook} />
      </Section>
    </>
  );
}

function CodeMatrix({ interviews, codebook }: {
  interviews: readonly DemoInterview[];
  codebook: readonly string[];
}) {
  const passages = interviews.map(keptPassages);
  const codes = new Set([...codebook, ...passages.flatMap((items) => items.map((passage) => passage.code))]);

  return (
    <div role="region" aria-label="Code counts by interview" tabIndex={0} className="overflow-x-auto">
      <table className="w-full border-collapse text-meta">
        <caption className="sr-only">Code-by-interview matrix</caption>
        <thead>
          <tr className="border-b border-ink-400 text-ink-900">
            <th scope="col" className="py-2 pr-6 text-left">Code</th>
            {interviews.map(({ number }) => (
              <th key={number} scope="col" className="whitespace-nowrap px-4 py-2 text-right">Interview {number}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from(codes, (code) => (
            <tr key={code} className="border-b border-ink-300">
              <th scope="row" className="whitespace-nowrap py-3 pr-6 text-left"><Code label={code} proposed={!codebook.includes(code)} /></th>
              {passages.map((items, index) => (
                <td key={interviews[index].number} className="px-4 py-3 text-right">
                  <Coordinate>{items.filter((passage) => passage.code === code).length}</Coordinate>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
