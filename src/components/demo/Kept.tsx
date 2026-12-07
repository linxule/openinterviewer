import { useState, type ReactNode } from 'react';
import {
  Button, Coordinate, ENDING_WORDS, Facts, Ground, ResearcherScope, TextLink, Transcript, Turn, studyGround,
} from '@/components/ui';
import { InstallRequirements, REPOSITORY } from '@/components/InstallRequirements';
import { DemoReadingView } from './Reading';
import type { DemoTurn } from './records';
import { inOwnWords, runTurns } from './run';
import { LANGUAGE_CHOICES } from './study';
import type { DemoSession } from './useDemo';

/**
 * The researcher's record of the visitor's interview, written as the
 * participant side goes: beside the conversation from 1024 px, under it on a
 * narrower screen. It shows what the study stores and nothing it does not:
 * each turn as it is saved, where a question came from, and once the
 * interview is kept, its reading and the ways into the workspace. Under the
 * conversation the saved turns would repeat it, so there they wait behind a
 * button.
 */
export function DemoKept({ demo }: { demo: DemoSession }) {
  const { kept, script, study } = demo;
  const { view, run, language } = demo.participant;
  const name = script.participant.name;
  // On the consent page nothing is kept yet: agreeing replaces any earlier interview, so its record is not shown.
  const turns = view === 'consent' ? undefined : view === 'interview' ? run && runTurns(run) : kept?.turns;
  const recordLanguage = view === 'interview' ? language : kept?.language;
  const languageLabel = LANGUAGE_CHOICES.find((choice) => choice.value === recordLanguage)?.label;

  return (
    <ResearcherScope theme={demo.theme} className="min-h-0 lg:relative lg:overflow-y-auto">
      <Ground
        as="section"
        ground={studyGround(script.id, study.protocol.ground)}
        tone="wash"
        aria-labelledby="demo-kept-heading"
        data-testid="demo-kept"
        className="min-h-full px-5 py-8 sm:px-10 sm:py-12 lg:px-12 lg:py-14"
      >
        <div className="max-w-[44rem] space-y-8">
          <div className="space-y-2">
            <h2 id="demo-kept-heading" className="text-place-heading text-ink-900">What the researcher keeps</h2>
            {turns ? (
              <p>
                <Facts items={[
                  `Interview ${script.participant.number}`,
                  <Coordinate key="reference">{script.participant.reference}</Coordinate>,
                  languageLabel && `Consent in ${languageLabel}`,
                  `${turns.length} ${turns.length === 1 ? 'turn' : 'turns'} saved`,
                  kept && ENDING_WORDS[kept.ending],
                ]} />
              </p>
            ) : null}
          </div>
          {view === 'consent' ? (
            <p>Nothing is kept yet. The record starts when {name} agrees on the consent page.</p>
          ) : null}
          {view === 'deleted' ? (
            <p>{name}’s answers were deleted. The study keeps nothing from this interview.</p>
          ) : null}
          {turns ? <KeptTurns demo={demo} turns={turns} /> : null}
          {kept && view !== 'consent' ? <AfterInterview demo={demo} /> : null}
        </div>
      </Ground>
    </ResearcherScope>
  );
}

function KeptTurns({ demo, turns }: { demo: DemoSession; turns: readonly DemoTurn[] }) {
  const [shown, setShown] = useState(false);
  return (
    <div>
      <Button type="button" variant="text" aria-expanded={shown} aria-controls="demo-kept-turns" onClick={() => setShown(!shown)} className="lg:hidden">
        {shown ? 'Hide the saved turns' : 'Show the saved turns'}
      </Button>
      <div id="demo-kept-turns" className={shown ? 'mt-6 lg:mt-0' : 'hidden lg:block'}>
        <Transcript>
          {turns.map((turn, index) => {
            // Where an asked question differs from the guide question it came from, as the guide read then.
            const source = turn.speaker === 'interviewer' && turn.guide && turn.guide.text !== turn.text ? turn.guide : undefined;
            return (
              <Turn
                key={index}
                speaker={turn.speaker}
                turnIndex={index + 1}
                showCoordinate
                speakerLabel={turn.speaker === 'interviewer' ? 'Interviewer' : demo.script.participant.name}
                data-testid={`demo-kept-turn-${index + 1}`}
              >
                {turn.text}
                {source ? (
                  <span className="mt-2 block text-meta font-normal text-ink-500">
                    Guide question {source.number}: {source.text}
                  </span>
                ) : null}
              </Turn>
            );
          })}
        </Transcript>
      </div>
    </div>
  );
}

function AfterInterview({ demo }: { demo: DemoSession }) {
  const { kept, script } = demo;
  if (!kept) return null;
  const { reading } = kept;
  const name = script.participant.name;

  return (
    <>
      <KeptSection id="demo-kept-reading" title="Reading" focusable>
        {inOwnWords(script, kept) ? (
          <p data-testid="demo-own-words-note">
            In a live study the reading would cover {name}’s last answer too, but in this demo no model reads what you type.
          </p>
        ) : null}
        {reading ? (
          <DemoReadingView interview={kept} reading={reading} visitor={kept.number} initiallyOpen heading="h4" />
        ) : (
          <p>No reading: the interview ended before {name}’s second answer.</p>
        )}
      </KeptSection>
      <KeptSection id="demo-kept-follow" title="Follow it into the workspace">
        <ul className="flex flex-col items-start gap-y-3">
          {reading ? (
            <li>
              <Button
                type="button"
                variant="quiet"
                data-testid="demo-moment-trace"
                onClick={() => demo.openInterview(kept.number, reading.evidenceTurn)}
                className="justify-start text-left"
              >
                Trace the quotation to turn {reading.evidenceTurn}
              </Button>
            </li>
          ) : null}
          <li>
            <Button
              type="button"
              variant="quiet"
              data-testid="demo-moment-analysis"
              onClick={() => demo.selectPlace('analysis')}
              className="justify-start text-left"
            >
              Compare this interview with the others in Analysis
            </Button>
          </li>
          <li>
            <Button
              type="button"
              variant="quiet"
              data-testid="demo-moment-files"
              onClick={demo.openTranscripts}
              className="justify-start text-left"
            >
              Find {name}’s words in transcripts.md
            </Button>
          </li>
        </ul>
        <Button type="button" variant="primary" data-testid="demo-explore" onClick={() => demo.selectPlace('overview')}>
          Explore the whole workspace
        </Button>
      </KeptSection>
      <KeptSection id="demo-run-it" title="Run it for your study">
        <p>
          You install OpenInterviewer on your own Cloudflare account. Every stored study, interview and secret stays
          there, and interview and analysis requests go through your installation’s Cloudflare AI Gateway to the AI
          provider you choose.
        </p>
        <p>To install it, you need:</p>
        <InstallRequirements />
        <p>
          Cloudflare charges for the Workers Paid plan. Your AI provider charges your key for each interview turn and
          each analysis. You do not need to be a developer, but you do need to copy commands into a terminal and keep a
          few secrets safe.
        </p>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <TextLink href="/self-host" prefetch={false}>Self-host OpenInterviewer</TextLink>
          <TextLink href={REPOSITORY}>OpenInterviewer on GitHub</TextLink>
        </div>
      </KeptSection>
    </>
  );
}

function KeptSection({ id, title, focusable = false, children }: {
  id: string;
  title: string;
  /** The section focus moves to when the interview is kept. */
  focusable?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-4">
      <h3 id={`${id}-heading`} tabIndex={focusable ? -1 : undefined} className="text-heading text-ink-900">{title}</h3>
      {children}
    </section>
  );
}
