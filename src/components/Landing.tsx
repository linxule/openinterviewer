'use client';

import Link from 'next/link';
import {
  Code, Disclosure, Ground, Mark, MarkNote, Page, PRIMARY_LINK, QUIET_LINK, QuoteMark, Sheet, Transcript, Turn, Verbatim, Wordmark, studyGround,
} from '@/components/ui';
import type { MarkedBy } from '@/components/ui/Mark';
import { READING_LISTS } from '@/components/demo/scripts/readingLists';

// One exchange from the scripted demo, shown the way a researcher reads it:
// the interviewer's follow-up, the participant's answer, a passage a person marked and a
// passage the model suggested.
const GROUND = studyGround(READING_LISTS.id, READING_LISTS.protocol.ground);
const QUESTION = READING_LISTS.branches.project.followUp;
const ANSWER = READING_LISTS.branches.project.secondChoices[0].text;
const PARTICIPANT = READING_LISTS.participant.name;
const PERSON: MarkedBy = { kind: 'person', name: READING_LISTS.researcher };
const MODEL: MarkedBy = { kind: 'model' };

const TILE = 'flex min-h-[26rem] flex-col justify-between gap-12 p-6 sm:p-8';

// Each kind of words is shown on the surface it has everywhere in the app: the
// tool's ink, the study's colour, and the wash people mark on.
const INKS = [
  {
    title: 'What the study asks',
    surface: (children: React.ReactNode) => <Ground ground={GROUND} tone="ink" className={TILE}>{children}</Ground>,
    specimen: (
      <p className="font-sans text-[1.375rem] font-medium leading-[1.3]">What was the last thing you saved to read later?</p>
    ),
    body: 'You write the consent page, the interview guide and the interviewer’s instructions as blocks you can read, change or remove. The interviewer asks from your guide and follows up on each answer.',
  },
  {
    title: 'What people say',
    surface: (children: React.ReactNode) => <Ground ground={GROUND} className={TILE}>{children}</Ground>,
    specimen: (
      <div>
        <QuoteMark size="block" className="text-[2.5rem]" />
        <Verbatim className="mt-6 text-[1.625rem] leading-[1.25]">A paper on attention, for a talk I never gave.</Verbatim>
      </div>
    ),
    body: 'Each answer is saved the moment it is sent, in the participant’s own words. They are the largest words on every page, and they stand in your study’s colour.',
  },
  {
    title: 'What you make of it',
    surface: (children: React.ReactNode) => <Ground ground={GROUND} tone="wash" className={TILE}>{children}</Ground>,
    specimen: (
      <Verbatim className="text-[1.625rem] leading-[1.4]">
        A paper on attention, <Mark by={PERSON}>for a talk</Mark> I <Mark by={MODEL}>never gave</Mark>.
      </Verbatim>
    ),
    body: 'You mark passages by hand. The model’s suggestions stay an open outline until a person keeps them, and every reading cites the exact turn it came from.',
  },
] as const;

const Landing: React.FC = () => (
  <main className="min-h-dvh bg-paper-0">
    <Ground as="section" ground={GROUND} aria-label="From the scripted demo">
      <Page className="flex flex-col py-8 md:min-h-[88svh] md:py-10">
        <header className="flex flex-wrap items-baseline justify-between gap-4">
          <Wordmark size="hero" />
          <span className="font-sans text-meta font-semibold">Open source · MIT</span>
        </header>
        <figure className="mt-auto pt-24">
          <QuoteMark size="block" className="text-[4rem] sm:text-[6rem] lg:text-[7rem]" />
          <blockquote className="mt-10 sm:mt-14">
            <Verbatim as="p" className="max-w-[22ch] text-[2rem] font-medium leading-[1.15] tracking-[-0.012em] text-ink-900 sm:text-[3.25rem] lg:text-[4rem]">
              {ANSWER}
            </Verbatim>
          </blockquote>
          <figcaption className="mt-8 font-sans text-meta font-semibold">{PARTICIPANT}, a fictional participant in the scripted demo</figcaption>
        </figure>
      </Page>
    </Ground>

    <Page className="py-10 md:py-14">
      <section aria-labelledby="landing-heading" className="pt-24 md:pt-36">
        <h1 id="landing-heading" className="max-w-[18ch] text-balance font-sans text-title text-ink-900">
          Follow the answer, not just the script.
        </h1>
        <p className="mt-5 max-w-measure font-sans text-[17px] leading-[28px] text-ink-700">
          OpenInterviewer turns your interview guide into a conversation that follows up on what people actually say. It keeps their words, your marks and the model&rsquo;s suggestions apart, so you can always see who said what.
        </p>
        <div className="mt-8 flex flex-col items-start gap-x-6 gap-y-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Link
            href="/demo"
            className={PRIMARY_LINK}
          >
            Try the scripted demo
          </Link>
          <Link href="/self-host" className={QUIET_LINK}>
            Run your own
          </Link>
        </div>
        <Disclosure title="Scripted demo" className="mt-8 max-w-[40rem]">
          Answer one interview as a fictional participant and see, beside it, what the researcher keeps: each turn as it is saved, then a reading that cites it, and the study from its protocol to its files. The questions and readings are written in advance. You can write the last answer yourself, and no model reads it. There is no sign-in, no AI request and nothing is saved.
        </Disclosure>
      </section>

      <Sheet role="region" ground={GROUND} aria-labelledby="read-heading" className="pt-24 md:pt-36">
        <h2 id="read-heading" className="max-w-[24ch] font-sans text-heading text-ink-900">The same words, as you read them</h2>
        <Transcript className="mt-12 [--text-words:1.5rem] [--text-words--line-height:1.35] md:[--text-words:1.875rem]">
          <Turn speaker="interviewer" speakerLabel="Interviewer" turnIndex={3} showCoordinate>{QUESTION}</Turn>
          <Turn
            speaker="participant"
            speakerLabel={`${PARTICIPANT}, fictional participant`}
            turnIndex={4}
            showCoordinate
            notes={(
              <>
                <MarkNote by={PERSON} code={<Code label="Lost context" />} />
                <MarkNote
                  by={MODEL}
                  reason="Reconstructing purpose becomes part of the cost of reading, so the saved item feels like unfinished work."
                />
              </>
            )}
          >
            <Mark by={PERSON}>I had forgotten which project it was for</Mark>, so opening it{' '}
            <Mark by={MODEL}>felt like work before the reading even started</Mark>.
          </Turn>
        </Transcript>
      </Sheet>

      <Sheet role="region" ground={GROUND} aria-labelledby="inks-heading" className="pt-24 md:pt-36">
        <h2 id="inks-heading" className="max-w-[24ch] font-sans text-heading text-ink-900">
          Three kinds of words, never mixed up
        </h2>
        <div className="mt-12 grid gap-1.5 md:grid-cols-3">
          {INKS.map((ink) => (
            <div key={ink.title} className="contents">
              {ink.surface(
                <>
                  {ink.specimen}
                  <div>
                    <h3 className="font-sans text-body font-bold">{ink.title}</h3>
                    <p className="mt-2 font-sans text-meta">{ink.body}</p>
                  </div>
                </>,
              )}
            </div>
          ))}
        </div>
      </Sheet>
    </Page>

    <Ground as="section" ground={GROUND} tone="wash" aria-label="Ways to run OpenInterviewer" className="mt-24 md:mt-36">
      <Page className="grid gap-12 py-16 md:grid-cols-2 md:py-24">
        <div>
          <h2 className="font-sans text-heading text-ink-900">Your workspace</h2>
          <p className="mt-2 max-w-measure font-sans text-body text-ink-700">
            Sign in with your email through Cloudflare Access to open your projects and studies on this installation.
          </p>
          <Link href="/studies" className={`${QUIET_LINK} mt-4`}>Open studies</Link>
        </div>
        <div>
          <h2 className="font-sans text-heading text-ink-900">Your own installation</h2>
          <p className="mt-2 max-w-measure font-sans text-body text-ink-700">
            Install the MIT-licensed app on your own Cloudflare account, with your own AI provider keys and your own AI Gateway. What you collect stays there.
          </p>
          <Link href="/self-host" className={`${QUIET_LINK} mt-4`}>See what you need</Link>
        </div>
      </Page>
    </Ground>
  </main>
);

export default Landing;
