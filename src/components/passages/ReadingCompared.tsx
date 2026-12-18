'use client';

import type { ReactNode } from 'react';
import { Code as CodePart, Coordinate, Facts, Verbatim } from '@/components/ui';
import type { Code } from '@/lib/protocol/types';
import type { Passage } from '@/lib/reading/types';
import { compareReadings } from './compare';
import { codeLabel } from './shown';
import { S } from './strings';

/** One of the two readings as the comparison names it. */
export interface ReadingSide {
  id: string;
  /** `provider:model`, or null when the reading names none. */
  model: string | null;
  /** Its place among the interview's readings, set when its model alone would not tell the two apart. */
  nth: number | null;
}

type Named = ReturnType<typeof codeLabel> | null;

function Side({ side }: { side: ReadingSide }) {
  return (
    <>
      {side.model ? <Coordinate className="font-normal">{side.model}</Coordinate> : null}
      {side.model && side.nth ? ', ' : null}
      {side.nth ? S.reading.nth(side.nth) : null}
    </>
  );
}

const sameCode = (a: Named, b: Named) => (a === null || b === null ? a === b : a.label.trim().toLowerCase() === b.label.trim().toLowerCase());

function CodeName({ code }: { code: Named }) {
  return code ? <CodePart label={code.label} proposed={code.proposed} /> : <span className="text-ink-500">{S.index.noCode}</span>;
}

/** A code beside the reading that gave it, where the two readings gave different ones. */
function Given({ code, side }: { code: Named; side: ReadingSide }) {
  return <><CodeName code={code} /> <Side side={side} /></>;
}

function Group({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return (
    <div>
      <h4 className="font-sans text-body font-semibold text-ink-900">{heading}</h4>
      <ul className="mt-1">{children}</ul>
    </div>
  );
}

function Row({ passage, facts, lang }: { passage: { text: string; span: { turn: number } }; facts: ReactNode[]; lang?: string }) {
  return (
    <li className="py-2">
      <Verbatim size="prose" hang lang={lang} className="text-ink-900">{passage.text}</Verbatim>
      <p className="mt-1"><Facts items={[<Coordinate key="turn">t. {passage.span.turn}</Coordinate>, ...facts]} /></p>
    </li>
  );
}

export interface ReadingComparedProps {
  /** Every passage of the interview; the model's passages of the two readings are compared. */
  passages: readonly Passage[];
  codebook: readonly Code[];
  /** The reading shown in the transcript, and the one it is compared with. */
  first: ReadingSide;
  second: ReadingSide;
  lang?: string;
}

/**
 * Two readings of one interview: the words both marked, with the code each
 * gave when they differ, and the words only one of them marked. Neither is
 * the right one; a person decides on the passages in the transcript.
 */
export function ReadingCompared({ passages, codebook, first, second, lang }: ReadingComparedProps) {
  const { both, onlyFirst, onlySecond } = compareReadings(passages, first.id, second.id);
  if (both.length + onlyFirst.length + onlySecond.length === 0) return null;
  const named = (passage: { code: Passage['code'] }): Named => (passage.code ? codeLabel(passage.code, codebook) : null);

  return (
    <div className="max-w-measure space-y-6">
      <h3 className="font-sans text-body font-semibold text-ink-900">{S.reading.compare.title} <Side side={second} /></h3>
      {both.length > 0 ? (
        <Group heading={S.reading.compare.both}>
          {both.map(({ first: mine, second: theirs }) => {
            const code = named(mine);
            const others = theirs.map(named).filter((other, index, all) => all.findIndex((same) => sameCode(same, other)) === index);
            const agree = others.every((other) => sameCode(other, code));
            return (
              <Row
                key={mine.id}
                passage={mine}
                lang={lang}
                facts={agree ? [<CodeName key="code" code={code} />] : [<Given key="first" code={code} side={first} />, ...others.map((other, index) => <Given key={`second-${index}`} code={other} side={second} />)]}
              />
            );
          })}
        </Group>
      ) : null}
      {onlyFirst.length > 0 ? (
        <Group heading={<>{S.reading.compare.only} <Side side={first} /></>}>
          {onlyFirst.map((passage) => <Row key={passage.id} passage={passage} lang={lang} facts={[<CodeName key="code" code={named(passage)} />]} />)}
        </Group>
      ) : null}
      {onlySecond.length > 0 ? (
        <Group heading={<>{S.reading.compare.only} <Side side={second} /></>}>
          {onlySecond.map((passage) => <Row key={passage.id} passage={passage} lang={lang} facts={[<CodeName key="code" code={named(passage)} />]} />)}
        </Group>
      ) : null}
    </div>
  );
}
