'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import {
  Button,
  Citation,
  Code,
  Coordinate,
  Disclosure,
  Facts,
  Ground,
  Mark,
  MarkNote,
  Memo,
  Page,
  Section,
  Sheet,
  TextLink,
  Transcript,
  Turn,
  Verbatim,
  Wordmark,
  studyGround,
  useFocusNext,
  type MarkedBy,
} from '@/components/ui';

type DemoPath = 'project' | 'recommendation' | 'curiosity';
type DemoView = 'intro' | 'interview' | 'reading';
type FocusTarget =
  | 'intro-heading'
  | 'choices'
  | 'complete'
  | 'reading-heading'
  | 'evidence-turn'
  | 'suggestion-action';

interface DemoChoice {
  id: string;
  text: string;
  path?: DemoPath;
}

interface DemoBranch {
  label: string;
  followUp: string;
  secondChoices: DemoChoice[];
  deepProbe: string;
  thirdChoices: DemoChoice[];
  humanCode: string;
  memo: string;
  proposedCode: string;
  modelReason: string;
  theme: string;
  summary: string;
  interpretation: string;
  hypothesis: string;
  nuance: string;
}

interface TranscriptMessage {
  id: string;
  role: 'interviewer' | 'participant';
  content: string;
  evidence?: boolean;
}

const DEMO_STUDY_ID = 'demo-study-reading-lists';
const DEMO_GROUND = studyGround(DEMO_STUDY_ID, 'teal');
const DEMO_RESEARCHER = 'Ana Silva';
const DEMO_MEMO_AT = Date.UTC(2026, 11, 1, 10, 30);

const STUDY_NAME = 'Reading lists people actually return to';
const RESEARCH_QUESTION = 'Why do people save articles they intend to read but rarely revisit?';
const OPENING_QUESTION =
  'Think about the last article you saved but did not finish. What made you save it?';
const CLOSING_MESSAGE =
  'That distinction is clear. In a live study, the researcher would compare this account with other interviews. Switch to the researcher reading to see how human marks and model suggestions sit on these turns.';

const FIRST_CHOICES: DemoChoice[] = [
  {
    id: 'project',
    path: 'project',
    text: 'It looked useful for a work project, but I did not have time then.',
  },
  {
    id: 'recommendation',
    path: 'recommendation',
    text: 'A colleague I trust said it changed how they thought about the topic.',
  },
  {
    id: 'curiosity',
    path: 'curiosity',
    text: 'The headline made me curious, but I was not ready to give it twenty minutes.',
  },
];

const BRANCHES: Record<DemoPath, DemoBranch> = {
  project: {
    label: 'Project context',
    followUp:
      'You saved it for a specific future use. When you came back, what got in the way?',
    secondChoices: [
      {
        id: 'project-context-lost',
        text: 'I had forgotten which project it was for, so opening it felt like work before the reading even started.',
      },
      {
        id: 'project-moved-on',
        text: 'I could not remember why I had saved it, and by then the project had moved on, so it felt obsolete.',
      },
    ],
    deepProbe:
      'The reason for saving had faded. If the tool could preserve one thing from that moment, what would help most?',
    thirdChoices: [
      {
        id: 'project-own-note',
        text: 'A one-line note in my own words: why it mattered and what I hoped to use it for.',
      },
      {
        id: 'project-question',
        text: 'The project name and the question I was trying to answer when I saved it.',
      },
    ],
    humanCode: 'Re-entry cost',
    memo: 'Notice that the obstacle comes before a single paragraph is read: reconstructing why the link is there costs energy.',
    proposedCode: 'Intent at save time',
    modelReason: 'Participant asks for the original purpose to travel with the saved link rather than a later reminder.',
    theme: 'Lost context creates re-entry work',
    summary:
      'Returning fails when the reason for saving disappears; keeping intent beside the link matters more than sending another reminder.',
    interpretation:
      'Reconstructing purpose becomes part of the cost of reading, so the saved item feels like unfinished administrative work.',
    hypothesis:
      'Capture a one-line statement of intended use when an article is saved, and show that line above the title on return.',
    nuance:
      'Maya is not asking for urgency or push notifications. She wants her original context restored when she chooses to read.',
  },
  recommendation: {
    label: 'Borrowed relevance',
    followUp:
      'The recommendation carried someone else’s judgment. What changed when you returned without them there?',
    secondChoices: [
      {
        id: 'recommendation-why',
        text: 'I remembered that they valued it, but not why they thought it mattered to me.',
      },
      {
        id: 'recommendation-obligation',
        text: 'I could not remember why they thought it fit me, so it felt like an obligation rather than my own choice.',
      },
    ],
    deepProbe:
      'The social reason stayed, but the personal reason weakened. What would help you decide whether it still deserves attention?',
    thirdChoices: [
      {
        id: 'recommendation-specific-note',
        text: 'A note from them about the specific idea they wanted me to notice.',
      },
      {
        id: 'recommendation-dismiss',
        text: 'A quick way to say “not for me” without leaving it in the queue forever.',
      },
    ],
    humanCode: 'Borrowed obligation',
    memo: 'Social trust gets the link saved, then turns into quiet debt once the conversation around it is gone.',
    proposedCode: 'Permission to let go',
    modelReason: 'Participant separates respecting the colleague from keeping the article in a permanent queue.',
    theme: 'Borrowed relevance decays without a reason',
    summary:
      'A trusted colleague gets an article saved, yet without their specific reason the link later reads like an obligation.',
    interpretation:
      'Social trust creates initial relevance, while an unexplained recommendation can later feel like an obligation rather than a choice.',
    hypothesis:
      'Keep the recommender’s one-sentence reason attached to the link and offer a guilt-free way to set it aside.',
    nuance:
      'Maya values her colleague’s taste while resisting a reading list that turns collegiality into homework.',
  },
  curiosity: {
    label: 'Fading curiosity',
    followUp:
      'Curiosity was enough to save it, but not enough to read it. What happened when you saw it again?',
    secondChoices: [
      {
        id: 'curiosity-moment-passed',
        text: 'I could not remember the question that made the headline interesting once the original moment had passed.',
      },
      {
        id: 'curiosity-crowded-list',
        text: 'I had dozens of saved pieces, and nothing told me why this one had mattered.',
      },
    ],
    deepProbe:
      'The list kept the article but not the question behind it. What would make resurfacing feel useful instead of like backlog?',
    thirdChoices: [
      {
        id: 'curiosity-original-question',
        text: 'Show me the question I had when I saved it, not just the title.',
      },
      {
        id: 'curiosity-expire',
        text: 'Let older items quietly expire instead of asking me to clear them one by one.',
      },
    ],
    humanCode: 'Backlog drift',
    memo: 'A flat list treats fleeting curiosity and urgent work identically, so everything ages into maintenance.',
    proposedCode: 'Quiet expiry',
    modelReason: 'Participant prefers low-intent saves to fade out automatically rather than requiring manual triage.',
    theme: 'Saved curiosity becomes undifferentiated backlog',
    summary:
      'A reading list keeps the article title while losing the question that sparked interest, turning curiosity into cleanup.',
    interpretation:
      'The participant does not need more resurfacing; they need the original spark restored or permission for the item to disappear.',
    hypothesis:
      'Pair casual saves with the reader’s question or let unvisited curiosity links expire without inbox-style clearing.',
    nuance:
      'Extra reminders add guilt without recovering the moment that made the headline worth saving.',
  },
};

function buildTranscript(answers: string[], path: DemoPath | null): TranscriptMessage[] {
  const messages: TranscriptMessage[] = [
    {
      id: 'opening',
      role: 'interviewer',
      content: OPENING_QUESTION,
    },
  ];

  if (!path) return messages;

  const branch = BRANCHES[path];
  const interviewerReplies = [branch.followUp, branch.deepProbe, CLOSING_MESSAGE];

  answers.forEach((answer, index) => {
    messages.push({
      id: `participant-${index + 1}`,
      role: 'participant',
      content: answer,
      evidence: index === 1,
    });
    messages.push({
      id: `interviewer-${index + 2}`,
      role: 'interviewer',
      content: interviewerReplies[index],
    });
  });

  return messages;
}

const DemoSimulation: React.FC = () => {
  const [view, setView] = useState<DemoView>('intro');
  const [path, setPath] = useState<DemoPath | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [tracedTurn, setTracedTurn] = useState<number | null>(null);
  const [hasSeenReading, setHasSeenReading] = useState(false);
  const [suggestionKept, setSuggestionKept] = useState(false);
  const [traceOpen, setTraceOpen] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const introHeadingRef = useRef<HTMLHeadingElement>(null);
  const choiceGroupRef = useRef<HTMLFieldSetElement>(null);
  const completionButtonRef = useRef<HTMLButtonElement>(null);
  const readingHeadingRef = useRef<HTMLHeadingElement>(null);
  const suggestionButtonRef = useRef<HTMLButtonElement>(null);

  const focusNext = useFocusNext<FocusTarget>((target) => {
    switch (target) {
      case 'intro-heading':
        return introHeadingRef.current;
      case 'choices':
        return choiceGroupRef.current;
      case 'complete':
        return completionButtonRef.current;
      case 'reading-heading':
        return readingHeadingRef.current;
      case 'evidence-turn':
        return rootRef.current?.querySelector<HTMLElement>('[data-testid="demo-evidence-turn"]');
      case 'suggestion-action':
        return suggestionButtonRef.current;
    }
  });

  const branch = path ? BRANCHES[path] : null;
  const transcript = buildTranscript(answers, path);
  const interviewComplete = answers.length === 3;

  let choices: DemoChoice[] = FIRST_CHOICES;
  if (branch && answers.length === 1) choices = branch.secondChoices;
  if (branch && answers.length === 2) choices = branch.thirdChoices;
  if (interviewComplete) choices = [];

  const startInterview = () => {
    focusNext('choices');
    setView('interview');
  };

  const resetTo = (nextView: DemoView) => {
    focusNext(nextView === 'intro' ? 'intro-heading' : 'choices');
    setPath(null);
    setAnswers([]);
    setTracedTurn(null);
    setHasSeenReading(false);
    setSuggestionKept(false);
    setTraceOpen(true);
    setView(nextView);
  };

  const handleChoice = (choice: DemoChoice) => {
    if (answers.length === 0) {
      if (!choice.path) return;
      setPath(choice.path);
    }
    const nextCount = answers.length + 1;
    focusNext(nextCount === 3 ? 'complete' : 'choices');
    setTracedTurn(null);
    setAnswers((current) => [...current, choice.text]);
  };

  const openReading = () => {
    focusNext('reading-heading');
    setHasSeenReading(true);
    setTracedTurn(null);
    setView('reading');
  };

  const traceInTranscript = () => {
    focusNext('evidence-turn');
    setTracedTurn(4);
    setView('interview');
  };

  const toggleSuggestion = () => {
    focusNext('suggestion-action');
    setSuggestionKept((current) => !current);
  };

  const suggestionBy: MarkedBy = suggestionKept
    ? { kind: 'model', decision: { kind: 'kept', name: DEMO_RESEARCHER } }
    : { kind: 'model' };

  const coverMode = view === 'intro';

  return (
    <div ref={rootRef} className="flex min-h-dvh flex-col bg-paper-0 text-ink-700">
      <header className="font-sans">
        <Page className="flex min-h-14 flex-wrap items-center justify-between gap-4 py-1.5">
          <Link href="/" aria-label="OpenInterviewer" className="flex min-h-11 items-center md:min-h-10">
            <Wordmark />
          </Link>
          <nav aria-label="Demo links" className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <TextLink href="/studies">Researcher workspace</TextLink>
            <TextLink href="/self-host">Self-host</TextLink>
          </nav>
        </Page>
      </header>

      <main className="flex flex-1 flex-col">
        <Ground ground={DEMO_GROUND} className="flex flex-1 flex-col">
          <div className={coverMode ? 'py-7 sm:py-10' : 'py-4 sm:py-5'}>
            <Page className="font-sans">
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
                <p className="text-meta font-semibold">
                  {view === 'intro'
                    ? 'Synthetic study · In-browser walkthrough'
                    : view === 'interview'
                      ? 'Participant page · Maya (fictional)'
                      : 'Researcher reading · Interview 1'}
                </p>
                {view !== 'intro' ? (
                  <Button variant="text" onClick={() => resetTo('intro')}>
                    Back to start
                  </Button>
                ) : null}
              </div>

              {coverMode ? (
                <>
                  <Verbatim as="p" size="cover" className="mt-2 max-w-[18ch] text-balance">
                    {STUDY_NAME}
                  </Verbatim>
                  <p className="mt-4 max-w-measure text-body font-medium">
                    Research question: {RESEARCH_QUESTION}
                  </p>
                </>
              ) : (
                <div className="mt-1 flex flex-wrap items-end justify-between gap-x-8 gap-y-1">
                  <Verbatim as="p" size="running" className="max-w-[28ch] text-balance">
                    {STUDY_NAME}
                  </Verbatim>
                  <p className="text-meta font-medium">{RESEARCH_QUESTION}</p>
                </div>
              )}
            </Page>
          </div>

          <Sheet className="flex-1 py-8 md:py-12">
            <Page className="space-y-10">
              <aside aria-label="Demo disclosure">
                <Disclosure
                  title="Scripted demo"
                  data-testid={view === 'reading' ? 'demo-insight-disclosure' : undefined}
                >
                  {view === 'reading' && branch
                    ? `Maya is fictional, and this reading was authored in advance for the ${branch.label} path. No model analyzed Maya or generated this reading; nothing leaves this page.`
                    : 'Maya is fictional. Every question, answer, passage, and reading is pre-written in this browser. Nothing leaves this page or survives a refresh.'}
                </Disclosure>
              </aside>

              {view === 'intro' ? (
                <div className="space-y-12 font-sans">
                  <div className="space-y-5">
                    <h1
                      ref={introHeadingRef}
                      tabIndex={-1}
                      className="max-w-[22ch] font-sans text-title text-ink-900"
                    >
                      See an interview become a reading.
                    </h1>
                    <p className="max-w-measure text-prose text-ink-700">
                      Choose Maya’s fictional answers across three turns. Watch how follow-up questions stay on her thread, then switch to the researcher sheet to see a human mark and memo beside a model suggestion and citation.
                    </p>
                    <div>
                      <Button variant="primary" data-testid="demo-start" onClick={startInterview}>
                        Begin scripted interview
                      </Button>
                    </div>
                  </div>

                  <Section id="demo-steps" title="What this walkthrough shows">
                    <ol className="space-y-6 pt-2">
                      {[
                        [
                          '01',
                          'Follow a concrete episode',
                          'Start from one saved article Maya did not finish and probe what changed when she came back to it.',
                        ],
                        [
                          '02',
                          'Tell person and model apart without colour alone',
                          'A researcher’s passage fills with the study’s marking ink and names its author; a model’s suggestion stays open on a dashed bottom rail until someone keeps it.',
                        ],
                        [
                          '03',
                          'Trace a claim back to the exact turn',
                          'Unfold a citation to read the question and Maya’s words in place, or follow the trace back to the turn in the transcript.',
                        ],
                      ].map(([step, title, description]) => (
                        <li key={step} className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-baseline gap-4">
                          <Coordinate>{step}</Coordinate>
                          <div>
                            <h3 className="font-sans text-body font-bold text-ink-900">{title}</h3>
                            <p className="mt-1 max-w-measure font-sans text-body text-ink-700">{description}</p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </Section>
                </div>
              ) : null}

              {view === 'interview' ? (
                <div className="space-y-8 font-sans">
                  <div className="flex flex-wrap items-baseline justify-between gap-4">
                    <h1 className="font-sans text-place-heading text-ink-900">Scripted interview</h1>
                    <div role="status" data-testid="demo-progress">
                      <Facts
                        items={[
                          interviewComplete ? 'Interview complete' : `Question ${answers.length + 1} of 3`,
                          branch ? `Path: ${branch.label}` : 'Choose an opening answer',
                        ]}
                      />
                    </div>
                  </div>

                  <section aria-labelledby="transcript-heading">
                    <h2 id="transcript-heading" className="sr-only">
                      Scripted interview transcript
                    </h2>
                    <div role="log" aria-live="polite" aria-relevant="additions">
                      <Transcript>
                        {transcript.map((message, index) => {
                          const turnNumber = index + 1;
                          return (
                            <Turn
                              key={message.id}
                              id={`demo-turn-${turnNumber}`}
                              tabIndex={message.evidence ? -1 : undefined}
                              speaker={message.role}
                              speakerLabel={
                                message.role === 'interviewer'
                                  ? 'Scripted interviewer'
                                  : 'Maya, fictional participant'
                              }
                              turnIndex={turnNumber}
                              showCoordinate={tracedTurn !== null}
                              traced={tracedTurn === turnNumber}
                              onBlur={() =>
                                setTracedTurn((current) => (current === turnNumber ? null : current))
                              }
                              data-testid={
                                message.evidence
                                  ? 'demo-evidence-turn'
                                  : message.role === 'interviewer'
                                    ? 'demo-message-ai'
                                    : undefined
                              }
                              className="outline-offset-4"
                            >
                              {message.content}
                            </Turn>
                          );
                        })}
                      </Transcript>
                    </div>

                    {!interviewComplete ? (
                      <fieldset
                        ref={choiceGroupRef}
                        tabIndex={-1}
                        className="mt-12 border-0 p-0"
                      >
                        <legend className="font-sans text-heading text-ink-900">
                          Choose Maya’s answer
                        </legend>
                        <p className="mt-1 font-sans text-meta text-ink-500">
                          Every option is pre-written and stays in component memory.
                        </p>
                        <div className="mt-4 flex flex-col items-start gap-3">
                          {choices.map((choice) => (
                            <Button
                              variant="quiet"
                              key={choice.id}
                              data-testid={`demo-choice-${choice.id}`}
                              onClick={() => handleChoice(choice)}
                              className="justify-start text-left"
                            >
                              {choice.text}
                            </Button>
                          ))}
                        </div>
                      </fieldset>
                    ) : (
                      <div className="mt-12">
                        <Button
                          ref={completionButtonRef}
                          variant="primary"
                          data-testid="demo-view-insight"
                          onClick={openReading}
                        >
                          {hasSeenReading ? 'Return to researcher reading' : 'See researcher reading'}
                        </Button>
                      </div>
                    )}
                  </section>
                </div>
              ) : null}

              {view === 'reading' && branch ? (
                <div data-testid="demo-insight" className="space-y-10 font-sans">
                  <header className="space-y-2">
                    <h1
                      ref={readingHeadingRef}
                      tabIndex={-1}
                      className="font-sans text-place-heading text-ink-900"
                    >
                      Illustrative reading
                    </h1>
                    <p>
                      <Facts
                        items={[
                          'Interview 1',
                          'Complete',
                          `Path: ${branch.label}`,
                          'One fictional interview',
                        ]}
                      />
                    </p>
                  </header>

                  <Section
                    id="demo-marked-turns"
                    title="Passages on the transcript"
                    intro="A person’s mark fills with the study’s ink and names its author. A model’s suggestion stays open on a dashed bottom rail until someone keeps it."
                  >
                    <Transcript className="pt-2">
                      <Turn speaker="interviewer" turnIndex={3} showCoordinate>
                        {branch.followUp}
                      </Turn>
                      <Turn
                        speaker="participant"
                        turnIndex={4}
                        showCoordinate
                        notes={
                          <MarkNote
                            by={{ kind: 'person', name: DEMO_RESEARCHER }}
                            code={<Code label={branch.humanCode} />}
                          >
                            <Memo author={DEMO_RESEARCHER} at={DEMO_MEMO_AT}>
                              {branch.memo}
                            </Memo>
                          </MarkNote>
                        }
                      >
                        <Mark by={{ kind: 'person', name: DEMO_RESEARCHER }}>{answers[1]}</Mark>
                      </Turn>
                      <Turn speaker="interviewer" turnIndex={5} showCoordinate>
                        {branch.deepProbe}
                      </Turn>
                      <Turn
                        speaker="participant"
                        turnIndex={6}
                        showCoordinate
                        notes={
                          <MarkNote
                            by={suggestionBy}
                            code={<Code label={branch.proposedCode} proposed={!suggestionKept} />}
                            reason={branch.modelReason}
                            actions={
                              <Button
                                ref={suggestionButtonRef}
                                variant="text"
                                onClick={toggleSuggestion}
                              >
                                {suggestionKept ? 'Undo keep' : 'Keep suggestion'}
                              </Button>
                            }
                          />
                        }
                      >
                        <Mark by={suggestionBy}>{answers[2]}</Mark>
                      </Turn>
                    </Transcript>
                  </Section>

                  <Section
                    id="demo-reading-note"
                    title="Reading and citation trace"
                    intro="Based on one fictional interview. Claims stay in sans; citations open the interviewer’s question and the participant’s exact words."
                  >
                    <div className="max-w-measure space-y-6 pt-1">
                      <div>
                        <h3 className="font-sans text-heading text-ink-900">{branch.theme}</h3>
                        <p className="mt-2 font-sans text-prose text-ink-900">{branch.summary}</p>
                        <p className="mt-3 font-sans text-body text-ink-700">
                          {branch.interpretation}{' '}
                          <Citation
                            label="t.4"
                            question={branch.followUp}
                            open={traceOpen}
                            onOpenChange={setTraceOpen}
                          >
                            <span className="block text-prose text-ink-900">“{answers[1]}”</span>
                            <Coordinate className="mt-2 block">Maya · Interview 1 · turn 4</Coordinate>
                          </Citation>
                        </p>
                      </div>

                      <div>
                        <h3 className="font-sans text-body font-bold text-ink-900">
                          Follow-up question to test
                        </h3>
                        <p className="mt-1 font-sans text-body text-ink-700">{branch.hypothesis}</p>
                      </div>

                      <div>
                        <h3 className="font-sans text-body font-bold text-ink-900">
                          Nuance worth keeping
                        </h3>
                        <p className="mt-1 font-sans text-body text-ink-700">{branch.nuance}</p>
                      </div>
                    </div>
                  </Section>

                  <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-2">
                    <Button variant="quiet" onClick={traceInTranscript}>
                      Trace in transcript
                    </Button>
                    <Button variant="quiet" onClick={() => resetTo('interview')}>
                      Replay another path
                    </Button>
                    <Link
                      href="/self-host"
                      className="inline-flex min-h-11 items-center justify-center border-2 border-action bg-action px-5 font-sans text-body font-bold text-paper-1 transition-colors hover:bg-paper-1 hover:text-action md:min-h-10"
                    >
                      Set up your own installation
                    </Link>
                  </div>
                </div>
              ) : null}
            </Page>
          </Sheet>
        </Ground>
      </main>
    </div>
  );
};

export default DemoSimulation;
