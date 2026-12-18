'use client';

// Development only: the specimen of a turn's place in a recording, shown on
// /dev/system after the rest of the specimen. It is a client component of its
// own because the page that renders it exports its title and cannot be one.
// The names and words are invented.

import { useState } from 'react';
import { Code, GroundHost, Mark, MarkNote, Page, ResearcherScope, Transcript, Turn } from '@/components/ui';

const TURNS = [
  { turn: 1, speaker: 'interviewer', at: '0:12', words: 'Thanks for letting me record this. Could you start with how the department decides what goes on the shared drive?' },
  { turn: 2, speaker: 'participant', at: '0:31', words: 'Nobody decides, really. Someone puts a worksheet there and if it gets used twice it stays.' },
] as const;

const PLAYED = [
  { turn: 3, speaker: 'interviewer', at: '14:32', words: 'How did people find out?' },
  { turn: 4, speaker: 'participant', at: '14:51', words: null },
  { turn: 7, speaker: 'interviewer', at: '1:04:32', words: 'Is there anything you would want the school to say?' },
  { turn: 8, speaker: 'participant', at: '1:04:58', words: 'Something short. That it is allowed, and that nobody will be marked down for asking.' },
] as const;

export function TimedTurnSpecimen() {
  const [seeking, setSeeking] = useState<number | null>(4);

  return (
    <ResearcherScope className="min-h-0">
      <GroundHost as="section" id="recording" aria-label="Turns in a recording" className="bg-paper-0 pb-24 pt-6 text-ink-900">
        <Page>
          <p className="mb-6 font-sans text-meta font-semibold">
            Composed · A recorded interview: where each turn starts in the recording, and, once audio is attached from this computer, the action that plays from there
          </p>
          <p className="mb-8 max-w-measure font-sans text-meta text-ink-500">
            Without audio the offset is a plain coordinate under the turn’s. With audio it is mono, underlined, and the one that is playing is bold over a bar.
          </p>
          <Transcript>
            {TURNS.map((entry) => (
              <Turn key={entry.turn} speaker={entry.speaker} turnIndex={entry.turn} showCoordinate timestamp={entry.at} notes={null}>
                {entry.words}
              </Turn>
            ))}
          </Transcript>
          <Transcript className="mt-12">
            {PLAYED.map((entry) => (
              <Turn
                key={entry.turn}
                speaker={entry.speaker}
                turnIndex={entry.turn}
                showCoordinate
                timestamp={entry.at}
                onSeekTimestamp={() => setSeeking(entry.turn)}
                seekLabel={`Play from ${entry.at}, turn ${entry.turn}`}
                seeking={seeking === entry.turn}
                notes={entry.words === null
                  ? <MarkNote by={{ kind: 'model' }} code={<Code label="Telling people" proposed />} reason="How the tool’s use showed." />
                  : null}
              >
                {entry.words ?? (
                  <>
                    The date format was American, and <Mark by={{ kind: 'model' }}>the answers had a tidy summary at the bottom that none of us would write</Mark>.
                  </>
                )}
              </Turn>
            ))}
          </Transcript>
        </Page>
      </GroundHost>
    </ResearcherScope>
  );
}
