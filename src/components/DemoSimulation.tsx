'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { Button, ThemeChoice, Page, TextLink, Wordmark, useFocusNext } from '@/components/ui';
import { DemoParticipant } from './demo/Participant';
import { DemoResearcher } from './demo/Researcher';
import { useDemo, type DemoFocus, type DemoSession, type DemoSide } from './demo/useDemo';

const SIDES = [
  { side: 'participant', label: 'Participant side' },
  { side: 'researcher', label: 'Researcher side' },
] as const satisfies readonly { side: DemoSide; label: string }[];

const FOCUS_TARGETS: Record<DemoFocus, string> = {
  heading: 'main h1',
  choices: '#demo-answer-choices',
  'kept-reading': '#demo-kept-reading-heading',
  'file-visitor': '#demo-file-visitor',
  'participant-row': '#demo-visitor-row',
  evidence: '[data-testid="demo-evidence-turn"]',
};

export default function DemoSimulation() {
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLElement>(null);
  const focusNext = useFocusNext((target: DemoFocus) => {
    const element = root.current?.querySelector<HTMLElement>(FOCUS_TARGETS[target]);
    if (!element) return element;
    // What the visitor came for comes to the top of its pane: the kept reading, their words in the transcripts.
    if (target === 'kept-reading' || target === 'file-visitor') {
      return {
        focus() {
          element.focus({ preventScroll: true });
          element.scrollIntoView?.({ block: 'start' });
        },
      };
    }
    if (target !== 'heading') return element;
    return {
      focus() {
        if (main.current) main.current.scrollTop = 0;
        if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
        element.focus({ preventScroll: true });
        element.scrollIntoView?.({ block: 'nearest' });
      },
    };
  });
  const demo = useDemo(focusNext);

  return (
    // The demo's bar is in the researcher's Night when that side is shown; a participant's side is always Paper.
    // On a phone the page scrolls, bar and all, so the bar takes no room from the interview; from 768 px the bar stays and the page under it scrolls.
    <div ref={root} data-theme={demo.side === 'researcher' ? demo.theme : 'paper'} className="flex min-h-dvh flex-col bg-paper-0 text-ink-700 md:h-dvh">
      <DemoBar demo={demo} />
      <main ref={main} className="flex-1 md:min-h-0 md:overflow-y-auto md:scroll-pt-12">
        {demo.side === 'researcher' ? <DemoResearcher demo={demo} /> : <DemoParticipant demo={demo} />}
      </main>
    </div>
  );
}

function DemoBar({ demo }: { demo: DemoSession }) {
  return (
    <header className="shrink-0 font-sans">
      <Page className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-0 py-1.5">
        <div className="flex flex-wrap items-center gap-x-4">
          <Link href="/" prefetch={false} aria-label="OpenInterviewer" className="flex min-h-11 items-center md:min-h-10">
            <Wordmark />
          </Link>
          <p className="text-meta text-ink-500">Scripted demo · nothing leaves this tab</p>
        </div>
        {/* How the visitor is looking (which side, which theme) is drawn as segments; what they can do, as links. */}
        <div className="flex flex-wrap items-center gap-x-6">
          {/* Until a study is picked there is no study to look at from either side. Each side is a view switched in place, like a study's places. */}
          {demo.participant.view === 'choose' && demo.side === 'participant' ? null : <div role="group" aria-label="Demo perspective" className="flex flex-wrap gap-x-4">
            {SIDES.map(({ side, label }) => (
              <button
                key={side}
                type="button"
                data-testid={`demo-side-${side}`}
                aria-current={demo.side === side ? 'true' : undefined}
                onClick={() => demo.selectSide(side)}
                className="segment px-0.5 font-sans text-meta font-semibold text-ink-900"
              >
                {label}
              </button>
            ))}
          </div>}
          {demo.side === 'researcher' ? <ThemeChoice theme={demo.theme} onChange={demo.setTheme} /> : null}
        </div>
        <nav aria-label="Demo controls" className="flex flex-wrap items-center gap-x-4">
          {demo.canReset ? <Button type="button" variant="text" onClick={demo.reset}>Reset demo</Button> : null}
          <TextLink href="/studies" prefetch={false}>Researcher sign-in</TextLink>
          <TextLink href="/self-host" prefetch={false}>Self-host</TextLink>
        </nav>
      </Page>
    </header>
  );
}
