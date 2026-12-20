'use client'

// Every part with synthetic content, then three composed screens. The names,
// studies and words are invented.

import { useRef, useState, type ReactNode } from 'react'
import {
  ActionBar,
  AnswerChoice,
  Block,
  BlockList,
  Button,
  Changes,
  Choice,
  ChoiceList,
  Citation,
  Code,
  ConfirmInPlace,
  Coordinate,
  Disclosure,
  EditRow,
  Empty,
  ENDING_WORDS,
  Facts,
  LinkLine,
  LinkMade,
  PageHeading,
  READING_WORDS,
  SearchField,
  Field,
  Gap,
  Ground,
  GroundHost,
  GROUNDS,
  Label,
  Mark,
  MarkNote,
  Memo,
  ModelEffortField,
  ThemeChoice,
  Notice,
  Outcome,
  Page,
  PaperFrame,
  ParticipantPage,
  PersonLine,
  Register,
  TextLink,
  RegisterRow,
  ResearcherScope,
  Section,
  Stage,
  Sheet,
  StudyFrame,
  STUDY_STATE_WORDS,
  Shelf,
  StudyRow,
  Transcript,
  Turn,
  useFocusNext,
  Verbatim,
  VersionLine,
  Wordmark,
  QuoteMark,
  GroundChoice,
  studyGround,
  type EffortOptionItem,
  type GroundName,
  type ModelProviderGroup,
} from '@/components/ui'
import type { AIProviderType } from '@/types'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 2, 15, 20)
const PROJECT = { name: 'Teachers and AI', href: '#' }
// Three studies of one project, each on its own colour. The first is the study the Overview and
// Protocol pages show, on the colour its id is assigned; the other two hold a stored choice.
const STUDY = { studyId: 'study-classroom', studyName: 'Classroom AI, spring', project: PROJECT }
const MARKING = { studyId: 'study-marking', studyName: 'Marking with machines', project: PROJECT, ground: 'forest' } as const
const STAFFROOM = { studyId: 'study-staffroom', studyName: 'Staffroom talk', project: PROJECT, ground: 'marigold' } as const
const noop = () => {}

export function Specimen() {
  return (
    <ResearcherScope>
      <div>
        <Page className="flex min-h-12 items-center justify-between gap-4 font-sans">
          <Wordmark />
          <span className="flex items-center gap-4 text-meta text-ink-500">
            <span>Ana Silva</span>
            <ThemeChoice />
          </span>
        </Page>
      </div>
      <div className="pb-24">
        <Parts />
        <Composed id="studies" title="The studies in a project: each on its own colour">
          <StudiesExample />
        </Composed>
        <Composed id="protocol" title="A protocol, beside the participant’s page">
          <ProtocolExample />
        </Composed>
        <Composed id="interview" title="An interview, marked by a person and by the model">
          <InterviewExample />
        </Composed>
        <Composed
          id="recording"
          title="A recorded interview: where each turn starts in the recording, and, once audio is attached from this computer, the action that plays from there"
        >
          <RecordingExample />
        </Composed>
        <Composed id="overview" title="A study’s overview on day 10">
          <OverviewExample />
        </Composed>
        <Composed id="participant" title="What a participant sees on a phone: the consent page, and the interview">
          <ParticipantExample />
        </Composed>
      </div>
    </ResearcherScope>
  )
}

// Each study's colour comes from studyGround, as the frames below take it, so a study is one colour on every example.
const STUDIES = [
  { ...STUDY, ground: undefined, facts: ['Taking participants', '41 interviews', 'version 5'] },
  { ...MARKING, facts: ['Taking participants', '12 interviews', 'version 2'] },
  { ...STAFFROOM, facts: ['Paused', '63 interviews', 'version 9'] },
  { studyId: 'study-head', studyName: 'What the head of department said', ground: 'cobalt', facts: ['No participant link yet', 'version 1'] },
  { studyId: 'study-homework', studyName: 'Homework, after', ground: 'pink', facts: ['Not saved yet'] },
] as const
const CLASSROOM = studyGround(STUDY.studyId)

function StudiesExample() {
  return (
    <div>
      <PageHeading title="Teachers and AI" actions={<Button variant="primary">New study</Button>} />
      <p className="mt-3"><Facts items={['5 studies', 'You own this project', '3 people']} /></p>
      <Shelf label="Studies" className="mt-8">
        {STUDIES.map((study) => (
          <StudyRow key={study.studyId} href="#" name={study.studyName} ground={studyGround(study.studyId, study.ground)} facts={study.facts} />
        ))}
      </Shelf>
    </div>
  )
}

function ParticipantExample() {
  return (
    <div className="grid gap-10 sm:grid-cols-2 lg:max-w-[52rem]">
      <ParticipantPage ground={CLASSROOM} className="min-h-0 sm:px-0 sm:pt-10">
        <div className="space-y-6">
          <div className="space-y-2">
            <Label>Research consent</Label>
            <Verbatim as="h2" size="display" className="text-ink-900">Classroom AI, spring</Verbatim>
          </div>
          <Verbatim size="prose">This study asks secondary teachers how they decide to use AI tools in their lessons. It is run by the School of Education.</Verbatim>
          <Verbatim size="prose">The interview takes about twenty minutes. You can skip any question, and you can stop at any time.</Verbatim>
          <Button variant="primary" className="w-full whitespace-normal">I consent — begin the interview</Button>
        </div>
      </ParticipantPage>
      <ParticipantPage ground={CLASSROOM} className="min-h-0 sm:px-0 sm:pt-10">
        <div className="space-y-7">
          <Turn speaker="interviewer">How did you first come to use an AI tool in a lesson?</Turn>
          <Turn speaker="participant">It was for marking essays, honestly. I hadn’t planned it at all. My colleague showed me on a Friday afternoon.</Turn>
          <Turn speaker="interviewer">What happened when you handed those essays back?</Turn>
          <Field label="Your answer" voice="words">
            <textarea rows={3} placeholder="Write your answer here" />
          </Field>
          <div className="flex flex-wrap justify-between gap-3">
            <Button>Finish</Button>
            <Button variant="primary">Send</Button>
          </div>
        </div>
      </ParticipantPage>
    </div>
  )
}

function Composed({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <GroundHost as="section" id={id} aria-label={title} className="bg-paper-0 pb-12 pt-6 text-ink-900">
      <Page>
        <p className="mb-6 font-sans text-meta font-semibold">Composed · {title}</p>
        {children}
      </Page>
    </GroundHost>
  )
}

function Part({ name, use, wide = false, children }: { name: string; use: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={wide ? 'py-10' : 'py-10 lg:grid lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-12'}>
      <div className="mb-4 font-sans lg:mb-0">
        <p className="text-heading text-ink-900">{name}</p>
        <p className="mt-1 text-meta text-ink-500">{use}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

const SWATCHES = [
  ['paper-0', 'bg-paper-0', 'The sheet: where people read and write'],
  ['paper-2', 'bg-paper-2', 'A flat grey field: somewhere to write, a row under the pointer'],
  ['ink-900', 'bg-ink-900', 'Headings, a participant’s words, everything that acts'],
  ['ink-700', 'bg-ink-700', 'Body'],
  ['ink-500', 'bg-ink-500', 'Facts, the interviewer’s voice'],
  ['ink-400', 'bg-ink-400', 'A control that is “not now”'],
] as const

const SHELF = [
  'Classroom AI, spring',
  'Night shifts',
  'Leaving the field',
  'First-year writers',
  'Care work, counted',
  'The repair café',
  'Who reviews the reviewers',
  'After the merger',
  'Borrowed languages',
  'Allotment politics',
  'Teaching with ghosts',
  'What the lab remembers',
] as const

function GroundChoiceDemo() {
  const [ground, setGround] = useState<GroundName>(CLASSROOM)
  return <GroundChoice legend="Color" value={ground} onChange={setGround} className="mt-6" />
}

function Parts() {
  return (
    <section id="parts" aria-label="Parts" className="py-10">
      <Page>
      <h1 className="font-sans text-title text-ink-900">The design system</h1>
      <p className="mt-3 max-w-measure font-sans text-body text-ink-700">
        Their study, their reading. The tool has no colour of its own, only its quote. A study’s colour is a family
        of tones from one hue, and its bold colour is a block a person finds their way by; the page where people read
        and write is printed black on white, and the only colour on it is what a person marked, in the same study’s
        hue. What the model suggests is open: a dashed rail, a mark not yet made.
      </p>

      <div className="mt-6">
        <Part wide name="A study’s colour" use="Twelve colours, handed out in this order so a project’s studies differ. Each is a family from one hue: the field (a block to find your way by, with the quote in the colour’s deep tone or its wash), the wash (a block people write on), and on the white sheet the marking ink, so every mark reads on white and in Night.">
          <ul className="mt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
            {GROUNDS.map((ground, index) => (
              <li key={ground} className="flex flex-col">
                <Ground ground={ground} className="flex min-h-40 flex-1 flex-col justify-between gap-6 p-4">
                  <QuoteMark size="block" className="text-[2rem]" />
                  <span>
                    <Verbatim as="span" className="block text-heading">{SHELF[index]}</Verbatim>
                    <span className="mt-2 block font-sans text-meta font-semibold">{ground}</span>
                  </span>
                </Ground>
                <Ground ground={ground} tone="wash" className="px-4 py-3">
                  <Verbatim as="span" size="prose"><QuoteMark />being written</Verbatim>
                </Ground>
                <Sheet ground={ground} className="px-4 py-3">
                  <Verbatim as="span" size="prose" className="text-ink-900">
                    <Mark by={{ kind: 'person', name: 'Ana Silva' }}>marked</Mark> and <Mark by={{ kind: 'model' }}>open</Mark>
                  </Verbatim>
                </Sheet>
              </li>
            ))}
          </ul>
          <GroundChoiceDemo />
        </Part>

        <Part name="The tool’s ink" use="No hue of its own: black and white, a grey field to write on, and red only for what failed or deletes. With no study on screen a mark is grey.">
          <ul className="grid grid-cols-2 gap-x-6 gap-y-4 font-sans sm:grid-cols-3">
            {SWATCHES.map(([token, swatch, job]) => (
              <li key={token} className="flex items-start gap-3">
                <span className={`mt-0.5 size-10 shrink-0 outline-1 outline-ink-900 ${swatch}`} />
                <span>
                  <span className="block text-meta font-bold text-ink-900">{token}</span>
                  <span className="block text-meta text-ink-500">{job}</span>
                </span>
              </li>
            ))}
          </ul>
        </Part>

        <Part name="Type" use="Each size has one job. Serif is a person’s words: the study’s name, a participant’s answer, a memo. The model never speaks in serif.">
          <div className="space-y-5">
            <Verbatim size="cover" className="text-ink-900">Classroom AI, spring</Verbatim>
            <Verbatim size="display" className="text-ink-900">Classroom AI, spring</Verbatim>
            <p className="font-sans text-title text-ink-900">Interview 12</p>
            <p className="font-sans text-heading text-ink-900">Consent page</p>
            <Verbatim size="words" className="max-w-measure text-ink-900">
              It was for marking essays. Honestly, I hadn’t planned it; my colleague showed me on a Friday.
            </Verbatim>
            <p className="max-w-measure font-sans text-question font-medium text-ink-500">
              What happened the first time you used it with a class?
            </p>
            <Verbatim size="prose" className="max-w-measure text-ink-700">
              You can stop at any time. If you stop partway, what you said is deleted.
            </Verbatim>
            <p className="max-w-measure font-sans text-body text-ink-700">
              The interface, and every word the model writes about the interviews.
            </p>
            <p className="font-sans text-meta text-ink-500">Version 5 · saved by Ana Silva · Dec 2, 2026</p>
            <div className="flex flex-wrap items-baseline gap-6">
              <Label>Accept button</Label>
              <Coordinate>claude-haiku-5-5-20261001 · t. 14</Coordinate>
            </div>
          </div>
        </Part>

        <Part name="Button" use="Primary is the only solid button slab; quiet and destructive are bold underlined ink; text sits inside rows; cell is a compact tabular count in a matrix (un-underlined at rest, bold over a bar when chosen); disabled (not now) and pending (its request is running, in the words that say so) drop emphasis without dashes; pending keeps focus.">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <Button variant="primary">Save</Button>
            <Button>Try it</Button>
            <Button variant="text">Move up</Button>
            <Button variant="cell" aria-pressed={false}>4</Button>
            <Button variant="cell" aria-pressed={true}>7</Button>
            <Button variant="primary" disabled>Save</Button>
            <Button variant="primary" pending="Saving…">Save</Button>
            <Button variant="destructive">Delete interview 12</Button>
          </div>
        </Part>

        <Part name="Field and Choice" use="Words a participant will read keep their serif while they are edited. Focus thickens the baseline rule; what is wrong with a field is said under it, in the error ink, and its baseline rule turns the same. Native file inputs sit unboxed as a quiet action.">
          <div className="grid max-w-measure gap-5">
            <Field label="Study name">
              <input defaultValue="Classroom AI, spring" />
            </Field>
            <Field label="Contact" error="Add an address a participant can write to.">
              <input defaultValue="" />
            </Field>
            <Field label="Block text (French)" voice="words">
              <textarea rows={3} lang="fr" defaultValue="Vous pouvez arrêter à tout moment. Si vous arrêtez en cours de route, ce que vous avez dit est supprimé." />
            </Field>
            <Field label="Transcript file">
              <input type="file" />
            </Field>
            <ChoiceDemo />
            <ChoiceListDemo />
            <div className="space-y-2">
              <Label>AnswerChoice</Label>
              <AnswerChoice onClick={noop}>
                It was for marking essays, honestly. My colleague showed me on a Friday afternoon.
              </AnswerChoice>
            </div>
          </div>
        </Part>

        <Part wide name="Transcript, Mark and MarkNote" use="Who marked what, at a glance: filled with the study’s marker is a person, an empty dashed outline is a suggestion.">
          <Transcript>
            <Turn speaker="interviewer" turnIndex={3} showCoordinate notes={null}>
              How did you first come to use an AI tool in a lesson?
            </Turn>
            <Turn
              speaker="participant"
              turnIndex={4}
              showCoordinate
              notes={
                <>
                  <MarkNote by={{ kind: 'person', name: 'Ana Silva' }} code={<Code label="Origin of use" />} />
                  <MarkNote
                    by={{ kind: 'model' }}
                    code={<Code label="Collegial route" proposed />}
                    reason="Names a colleague as the way in."
                  />
                </>
              }
            >
              <Mark by={{ kind: 'person', name: 'Ana Silva' }}>It was for marking essays.</Mark> Honestly, I hadn’t
              planned it; <Mark by={{ kind: 'model' }}>my colleague showed me on a Friday</Mark>.
            </Turn>
          </Transcript>
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:max-w-[40rem]">
            <MarkNote
              by={{ kind: 'model', decision: { kind: 'kept', name: 'Ben Okafor' } }}
              code={<Code label="Trust in colleagues" />}
              reason="The participant defers to a peer’s judgement."
            />
            <MarkNote
              by={{ kind: 'model', decision: { kind: 'removed', name: 'Ana Silva' } }}
              code={<Code label="Time pressure" />}
              actions={<Button variant="text">Restore</Button>}
            />
            <MarkNote by={{ kind: 'model' }} code={<Code label="Origin of use" />} unlocated="my colleague told me to try it" />
          </div>
        </Part>

        <Part name="Citation" use="From a claim to the exact words, and the question that drew them out.">
          <p className="max-w-measure font-sans text-body text-ink-700">
            Several teachers came to the tools through a colleague rather than through training
            <Citation
              label="t.4"
              question="How did you first come to use an AI tool in a lesson?"
              words="My colleague showed me on a Friday."
              where="Interview 12 · turn 4"
              open
              onOpenChange={noop}
              className="ml-1"
            />
          </p>
        </Part>

        <Part name="Memo" use="A person’s note, with their name. Serif: a person writing for people.">
          <Memo author="Ben Okafor" at={NOW - 2 * DAY} editedAt={NOW - DAY} actions={<><Button variant="text">Edit</Button><Button variant="text">Delete</Button></>}>
            Over to you for coding 13 to 20. I’ve done 1 to 12, and added “Trust in colleagues”.
          </Memo>
        </Part>

        <Part name="PageHeading" use="A page’s one h1, focused on arrival, with its actions. StudyFrame uses it; pages outside a study use it directly.">
          <PageHeadingDemo />
        </Part>

        <Part name="SearchField" use="A search a person submits. It says what matched and never picks one match.">
          <SearchField
            label="Search interviews"
            hint="A number, a participant’s reference, or words"
            defaultValue="P-7Q4"
            onSearch={noop}
            status="2 interviews match P-7Q4: interview 12 and interview 31."
            className="max-w-measure"
          />
        </Part>

        <Part name="Lines" use="Facts, a version, a person and their role, a participant link, a register row that is a link, an empty state.">
          <div className="space-y-6">
            <p><Facts items={[ENDING_WORDS.lapsed, 'Dec 1, 2026', '21 minutes', 'French']} /></p>
            <VersionLine version={5} by="Ana Silva" at={NOW - 3 * DAY}>3 in progress on version 4</VersionLine>
            <VersionLine version={1} by="upgrade" at={NOW - 30 * DAY} />
            <ul>
              <PersonLine name="Ana Silva" email="ana@uni.example" role="owner" />
              <PersonLine name="Ben Okafor" email="ben@uni.example" role="write" controls={<><Button variant="text">Change to Can read</Button><Button variant="text">Remove</Button></>} />
              <PersonLine name={null} email="dana@uni.example" role="read" controls={<Button variant="text">Remove</Button>} />
            </ul>
            <Register label="Latest interviews">
              <RegisterRow href="#" title="Interview 41" markedBy={['Ana Silva', 'Ben Okafor']} facts={['Dec 2, 2026', ENDING_WORDS.concluded]} />
              <RegisterRow href="#" title="Interview 40" facts={['Dec 1, 2026', ENDING_WORDS.finished]} />
            </Register>
            <ul aria-label="Participant links (specimen)">
              <LinkLine
                name="Panel A"
                facts={['Made Nov 20', 'no expiry', '31 interviews']}
                controls={
                  <ConfirmInPlace trigger="Revoke" triggerVariant="text" question="Revoke Panel A?" confirm="Revoke Panel A" cancel="Keep it" onConfirm={noop} defaultOpen>
                    Anyone opening it from now on is turned away. Interviews already started end as “Link revoked”.
                  </ConfirmInPlace>
                }
              />
            </ul>
            <Empty action={<Button variant="text">Make a link</Button>}>No participant link yet.</Empty>
            <Empty action={<Button variant="text">{READING_WORDS.get}</Button>}>{READING_WORDS.none}.</Empty>
          </div>
        </Part>

        <Part name="BlockList, Block and EditRow" use="A paragraph with a handle, or a single editable row outside a numbered list. Controls open on the active row only.">
          <div className="space-y-6">
            <EditRowDemo />
            <BlockList label="Consent page (specimen)" status="Moved to position 2 of 3.">
              <Block position={1} count={3} onOpen={noop}>
                <Verbatim size="prose" className="text-ink-900">This study asks secondary teachers how they decide to use AI tools in their lessons.</Verbatim>
              </Block>
              <Block
                position={2}
                count={3}
                open
                onOpen={noop}
                controls={<><Button variant="text">Move up</Button><Button variant="text">Move down</Button><Button variant="text">Remove</Button><Button variant="text" className="ml-auto">Done</Button></>}
              >
                <Field label="Block text" voice="words">
                  <textarea rows={2} defaultValue="You can stop at any time. If you stop partway, what you said is deleted." />
                </Field>
              </Block>
              <Block position={3} count={3} onOpen={noop}>
                <Gap>No French text for this block</Gap>
              </Block>
            </BlockList>
          </div>
        </Part>

        <Part name="Section" use="A section of a place. Folded, it says what it holds in one line and opens in place.">
          <SectionDemo />
        </Part>

        <Part name="ModelEffortField" use="Direct one-row choice of a model and its thinking effort, with inline Service and mono Model identifier fields when Custom model ID is chosen, and read-only prose and facts for a reader.">
          <ModelEffortFieldDemo />
        </Part>

        <Part wide name="Stage" use="A progressive stage on a single protocol sheet: open with its live preview beside it while edited, settled into the researcher’s own choices when closed (with Changed beside a settled stage holding unsaved edits, and Escape settling the open stage). Continue hands focus synchronously to the next stage’s heading; no boxes, hairlines or progress dots.">
          <StageDemo />
        </Part>

        <Part name="Notice" use="One per screen, for the thing that stops the person, with what they can do.">
          <div className="max-w-measure space-y-4">
            <Notice actions={<><Button>Use saved version</Button><Button variant="primary">Save my draft as the next version</Button></>}>
              <p className="font-medium">Ben Okafor saved version 4 while you were editing; your draft is still here.</p>
              <div className="mt-4 space-y-5 pt-2">
                <div>
                  <Label>Consent page, block 1</Label>
                  <Changes
                    voice="words"
                    before={{ label: 'Saved version (4)', text: 'The interview takes about twenty minutes. You can skip any question. Recordings are not kept.' }}
                    after={{ label: 'My draft', text: 'The interview takes about twenty minutes. You can skip any question.' }}
                  />
                </div>
                <div>
                  <Label>Interview guide, line 4</Label>
                  <Changes
                    before={{ label: 'Saved version (4)', text: 'How did you first come to use an AI tool in a lesson?' }}
                    after={{ label: 'My draft', text: 'When did an AI tool first come into one of your lessons?' }}
                  />
                </div>
              </div>
            </Notice>
            <Notice tone="error" actions={<Button>Check</Button>}>
              We couldn’t confirm whether that was saved.
            </Notice>
          </div>
        </Part>

        <Part name="Outcome" use="What happened after the person acted, said once where they acted. It takes focus and is never also spoken by a live region. A failure carries the alert sign in the error ink.">
          <div className="space-y-3">
            <Outcome>Created the project Teachers and AI.</Outcome>
            <Outcome failed>Your role in this project no longer lets you change this study. Nothing was changed.</Outcome>
            <Outcome size="meta" failed>The memo was not saved. <Button variant="text">Check</Button></Outcome>
          </div>
        </Part>

        <Part name="ConfirmInPlace" use="A consequential action, said where it was asked for. Never a browser dialog.">
          <ConfirmInPlace
            trigger="End all interviews now"
            question="End 3 interviews in progress now?"
            confirm="End them now"
            cancel="Keep them going"
            onConfirm={noop}
            defaultOpen
          >
            They end mid-conversation. Versions 4 and 5 discard unfinished interviews, so what these participants said
            so far will be deleted.
          </ConfirmInPlace>
        </Part>

        <Part name="Disclosure and PaperFrame" use="The participant’s page inside a researcher’s screen stays Paper, in a frame of the study’s colour. What a participant is told about the interview is said beside a heavy dashed margin bar: nobody has stood behind it yet.">
          <Sheet ground={CLASSROOM} className="max-w-[28rem] space-y-4">
            <Disclosure>This is a practice interview. It uses the study’s model and won’t appear in Interviews.</Disclosure>
            <PaperFrame label="What a participant reads" aside="English">
              <Verbatim size="prose" className="text-ink-900">Thank you for your time. If you want to add anything later, write to a.silva@uni.example.</Verbatim>
            </PaperFrame>
          </Sheet>
        </Part>
      </div>
      </Page>
    </section>
  )
}

function EditRowDemo() {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('Research consent')
  return (
    <EditRow
      label="Page label"
      open={open}
      onOpen={() => setOpen(true)}
      controls={<Button variant="text" onClick={() => setOpen(false)}>Done</Button>}
    >
      {open ? (
        <Field label="Page label">
          <input value={value} onChange={(event) => setValue(event.target.value)} />
        </Field>
      ) : (
        <>
          <Label className="block">Page label</Label>
          <span className="block font-sans text-body text-ink-900">{value}</span>
        </>
      )}
    </EditRow>
  )
}

function PageHeadingDemo() {
  // The specimen already has its h1; this one sits in its own labelled region.
  return (
    <section aria-label="PageHeading (specimen)">
      <PageHeading title="Studies" actions={<Button variant="primary">New study</Button>} />
    </section>
  )
}

function ChoiceListDemo() {
  const [value, setValue] = useState<string>('neon')
  return (
    <ChoiceList
      legend="Interviewer model"
      value={value}
      onChange={setValue}
      groups={[
        {
          label: 'Google Gemini',
          options: [
            { value: 'hydrogen', label: 'Gemini 4 Hydrogen', description: 'Fastest Gemini 4 model' },
            { value: 'neon', label: 'Gemini 4 Neon', description: 'Balanced capability and speed' },
          ],
        },
        {
          label: 'Anthropic Claude',
          options: [
            { value: 'sonnet', label: 'Claude Sonnet 5.5', description: 'Balanced capability and speed' },
            { value: 'haiku', label: 'Claude Haiku 5.5', description: 'Fastest and lowest cost' },
          ],
        },
      ]}
    />
  )
}

function SectionDemo() {
  const [open, setOpen] = useState(false)
  return (
    <Section
      id="specimen-settings"
      title="Settings"
      fold={{ open, onToggle: () => setOpen(!open), summary: 'English and French · Gemini 4 Neon · unfinished interviews discarded' }}
      className="pt-0"
    >
      <ChoiceDemo />
    </Section>
  )
}

const SPECIMEN_CODES = [
  ['Origin of use', 'How an AI tool first entered the teacher’s classroom or marking workflow.'],
  ['Trust in colleagues', 'Checking a tool against a peer’s judgement before relying on it.'],
  ['Time pressure', 'Workload or turnaround pressure cited as the reason for trying the tool.'],
] as const

type SpecimenEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

const SPECIMEN_MODEL_GROUPS: readonly ModelProviderGroup[] = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', desc: 'Fastest Gemini 4 model' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', desc: 'Balanced Gemini 4 capability and speed' },
    ],
  },
  {
    provider: 'claude',
    label: 'Anthropic Claude',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', desc: 'Balanced capability and speed' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', desc: 'Highest capability' },
    ],
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', desc: 'Newest balanced quality and cost' },
    ],
  },
]

const SPECIMEN_EFFORTS: readonly EffortOptionItem<SpecimenEffort>[] = [
  { value: 'none', label: 'None' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'XHigh' },
  { value: 'max', label: 'Max' },
]

const SPECIMEN_DEFAULT_MODELS: Record<AIProviderType, string> = {
  gemini: 'gemini-4-neon',
  claude: 'claude-sonnet-5-5',
  openai: 'gpt-6.2-sol',
  openrouter: 'openai/gpt-6.2-sol',
}

function specimenModelSummary(provider: AIProviderType, model: string, effort: SpecimenEffort): string[] {
  const group = SPECIMEN_MODEL_GROUPS.find((entry) => entry.provider === provider)
  const listed = group?.models.find((entry) => entry.id === model)
  const effortLabel = SPECIMEN_EFFORTS.find((entry) => entry.value === effort)?.label ?? effort
  return [listed?.label ?? model, `Thinking: ${effortLabel}`]
}

function ModelEffortFieldDemo() {
  const [choice, setChoice] = useState<{ provider: AIProviderType; model: string }>({
    provider: 'gemini',
    model: 'gemini-4-neon',
  })
  const [effort, setEffort] = useState<SpecimenEffort>('low')

  return (
    <div className="max-w-[44rem] space-y-6">
      <ModelEffortField
        idPrefix="specimen-interviewer"
        modelLabel="Interviewer model"
        effortLabel="Thinking"
        provider={choice.provider}
        model={choice.model}
        effort={effort}
        groups={SPECIMEN_MODEL_GROUPS}
        efforts={SPECIMEN_EFFORTS}
        defaultModelForProvider={(nextProvider) => SPECIMEN_DEFAULT_MODELS[nextProvider]}
        onModelChange={setChoice}
        onEffortChange={setEffort}
      />
      <ModelEffortField
        idPrefix="specimen-interviewer-reader"
        modelLabel="Reader view"
        effortLabel="Thinking"
        provider={choice.provider}
        model={choice.model}
        effort={effort}
        groups={SPECIMEN_MODEL_GROUPS}
        efforts={SPECIMEN_EFFORTS}
        canEdit={false}
        unlistedLabel="Unlisted model"
        onModelChange={noop}
        onEffortChange={noop}
      />
    </div>
  )
}

const INITIAL_SPECIMEN_FOCUS = 'Attend to how teachers verify AI output with colleagues before trusting it.'

function StageDemo() {
  const [openStage, setOpenStage] = useState<1 | 2 | 3 | null>(1)
  const [focusText, setFocusText] = useState(INITIAL_SPECIMEN_FOCUS)
  const [noteLanguage, setNoteLanguage] = useState<'en' | 'fr'>('en')
  const [modelChoice, setModelChoice] = useState<{ provider: AIProviderType; model: string }>({
    provider: 'gemini',
    model: 'gemini-4-neon',
  })
  const [effort, setEffort] = useState<SpecimenEffort>('medium')
  const stageRefs = useRef<Record<1 | 2 | 3, HTMLHeadingElement | null>>({ 1: null, 2: null, 3: null })
  const focusStage = useFocusNext<1 | 2 | 3>((stage) => stageRefs.current[stage])

  const advanceTo = (stage: 1 | 2 | 3) => {
    focusStage(stage)
    setOpenStage(stage)
  }

  return (
    <div>
      <Stage
        id="specimen-stage-focus"
        step={1}
        title="Reading focus and output language"
        intro="What a model attends to when reading one interview, and the language it writes its notes in."
        open={openStage === 1}
        dirty={focusText !== INITIAL_SPECIMEN_FOCUS || noteLanguage !== 'en'}
        onOpen={() => setOpenStage(1)}
        onClose={() => setOpenStage(null)}
        onContinue={() => advanceTo(2)}
        headingRef={(node) => {
          stageRefs.current[1] = node
        }}
        summary={<Facts items={[noteLanguage === 'fr' ? 'Notes in French' : 'Notes in English', focusText]} />}
        aside={
          <Ground ground={CLASSROOM} tone="wash" className="space-y-2 p-5 font-sans">
            <Label>Analysis protocol preview</Label>
            <p className="text-body text-ink-900">{focusText}</p>
            <p><Facts items={[noteLanguage === 'fr' ? 'Notes in French' : 'Notes in English', `${SPECIMEN_CODES.length} codes`]} /></p>
          </Ground>
        }
      >
        <Field label="Reading focus">
          <textarea rows={2} value={focusText} onChange={(event) => setFocusText(event.target.value)} />
        </Field>
        <Choice
          legend="Output language"
          value={noteLanguage}
          onChange={setNoteLanguage}
          options={[
            { value: 'en', label: 'English' },
            { value: 'fr', label: 'Français', lang: 'fr' },
          ]}
        />
      </Stage>

      <Stage
        id="specimen-stage-codebook"
        step={2}
        title="Codebook"
        intro="Codes a person or a model can mark passages with."
        open={openStage === 2}
        dirty
        onOpen={() => setOpenStage(2)}
        onClose={() => setOpenStage(null)}
        onContinue={() => advanceTo(3)}
        headingRef={(node) => {
          stageRefs.current[2] = node
        }}
        summary={<Facts items={[`${SPECIMEN_CODES.length} codes`, SPECIMEN_CODES.map(([name]) => name).join(', ')]} />}
      >
        <BlockList label="Codebook (specimen)">
          {SPECIMEN_CODES.map(([name, definition], index) => (
            <Block key={name} position={index + 1} count={SPECIMEN_CODES.length} onOpen={noop}>
              <Code label={name} />
              <span className="mt-1 block font-sans text-body text-ink-700">{definition}</span>
            </Block>
          ))}
        </BlockList>
      </Stage>

      <Stage
        id="specimen-stage-models"
        step={3}
        title="Analysis models"
        intro="Which model reads individual transcripts and compares across interviews."
        open={openStage === 3}
        dirty={modelChoice.provider !== 'gemini' || modelChoice.model !== 'gemini-4-neon' || effort !== 'medium'}
        onOpen={() => setOpenStage(3)}
        onClose={() => setOpenStage(null)}
        headingRef={(node) => {
          stageRefs.current[3] = node
        }}
        summary={<Facts items={specimenModelSummary(modelChoice.provider, modelChoice.model, effort)} />}
      >
        <ModelEffortField
          idPrefix="specimen-stage-analysis"
          modelLabel="Reading and comparison model"
          effortLabel="Thinking"
          provider={modelChoice.provider}
          model={modelChoice.model}
          effort={effort}
          groups={SPECIMEN_MODEL_GROUPS}
          efforts={SPECIMEN_EFFORTS}
          defaultModelForProvider={(nextProvider) => SPECIMEN_DEFAULT_MODELS[nextProvider]}
          onModelChange={setModelChoice}
          onEffortChange={setEffort}
        />
      </Stage>
    </div>
  )
}

function ChoiceDemo() {
  const [value, setValue] = useState<'discard' | 'keep'>('discard')
  return (
    <Choice
      legend="Unfinished interviews"
      value={value}
      onChange={setValue}
      options={[
        { value: 'discard', label: 'Discard what was said' },
        { value: 'keep', label: 'Keep it, marked Unfinished' },
      ]}
    />
  )
}

const CONSENT_FR = [
  'Cette étude demande à des enseignants du secondaire comment ils décident d’utiliser des outils d’IA en classe. Elle est menée par la School of Education.',
  'L’entretien est mené par une IA. Vos réponses sont traitées par les services d’IA choisis par la chercheuse.',
  'Vous pouvez arrêter à tout moment. Si vous arrêtez en cours de route, ce que vous avez dit est supprimé.',
  'Contact : a.silva@uni.example',
]

const GUIDE = [
  ['Opening', 'Invite them to describe their own situation.'],
  ['Question', 'How did you first come to use an AI tool in a lesson?'],
  ['Question', 'Tell me about a lesson where it went differently from what you planned.'],
  ['Closing', 'Ask whether there is anything else they want to add.'],
] as const

function ProtocolExample() {
  const [language, setLanguage] = useState<'en' | 'fr'>('fr')
  return (
    <StudyFrame
      {...STUDY}
      place="interview-protocol"
      heading="Interview protocol"
      role="write"
      state={STUDY_STATE_WORDS.open}
    >
      <VersionLine version={5} by="Ana Silva" at={NOW - 3 * DAY}>3 in progress on version 4</VersionLine>

      <section aria-labelledby="ex-consent" className="mt-10 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-12">
        <div className="min-w-0 space-y-4">
          <div>
            <h2 id="ex-consent" className="font-sans text-heading text-ink-900">Consent page</h2>
            <p className="mt-1 max-w-measure font-sans text-body text-ink-500">What a participant reads and accepts before the interview starts.</p>
          </div>
          <Choice
            legend="Showing"
            value={language}
            onChange={setLanguage}
            options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'Français', lang: 'fr' }]}
          />
          <BlockList label="Consent page">
            {CONSENT_FR.map((text, index) =>
              index === 2 ? (
                <Block
                  key={index}
                  position={index + 1}
                  count={CONSENT_FR.length + 1}
                  open
                  onOpen={noop}
                  controls={<><Button variant="text">Move up</Button><Button variant="text">Move down</Button><Button variant="text">Remove</Button><Button variant="text" className="ml-auto">Done</Button></>}
                >
                  <Field label="Block text (Français)" voice="words">
                    <textarea lang="fr" rows={3} defaultValue={text} />
                  </Field>
                </Block>
              ) : (
                <Block key={index} position={index + 1} count={CONSENT_FR.length + 1} onOpen={noop}>
                  <Verbatim size="prose" lang="fr" className="text-ink-900">{text}</Verbatim>
                </Block>
              )
            )}
            <Block position={5} count={5} onOpen={noop}>
              <Gap>No French text for this block</Gap>
            </Block>
          </BlockList>
          <div className="flex flex-wrap gap-x-5">
            <Button variant="text">+ Add a block</Button>
            <Button variant="text">Paste your consent text</Button>
          </div>
        </div>
        <div className="mt-8 lg:sticky lg:top-6 lg:mt-0 lg:self-start">
          <PaperFrame label="What a participant reads" aside="Français">
            <div lang="fr" className="space-y-4">
              <Label>Consentement à la recherche</Label>
              <Verbatim as="h1" size="display" className="text-ink-900">Classroom AI, spring</Verbatim>
              {CONSENT_FR.map((text) => (
                <Verbatim key={text} size="prose" className="text-ink-700">{text}</Verbatim>
              ))}
              <Button variant="primary" className="w-full">J’accepte — commencer l’entretien</Button>
            </div>
          </PaperFrame>
        </div>
      </section>

      <section aria-labelledby="ex-guide" className="mt-16">
        <h2 id="ex-guide" className="font-sans text-heading text-ink-900">Interview guide</h2>
        <p className="mt-1 max-w-measure font-sans text-body text-ink-500">
          Given to the interviewer as what to ask, in this order. The interviewer words each question in the conversation.
        </p>
        <BlockList label="Interview guide" className="mt-4 max-w-[44rem]">
          {GUIDE.map(([kind, text], index) => (
            <Block key={text} position={index + 1} count={GUIDE.length} onOpen={noop}>
              <Label className="block">{kind}</Label>
              <span className="block font-sans text-body text-ink-900">{text}</span>
            </Block>
          ))}
        </BlockList>
        <Button variant="text" className="mt-2">+ Add to the guide</Button>
      </section>

      <div className="mt-12">
        <ActionBar status="Changes to 1 block, not saved">
          <Button>Try it</Button>
          <Button variant="primary">Save</Button>
        </ActionBar>
      </div>
    </StudyFrame>
  )
}

function InterviewExample() {
  return (
    <StudyFrame
      {...MARKING}
      place="interviews"
      heading="Interview 12"
      role="write"
      state={STUDY_STATE_WORDS.open}
      actions={<><Button>Previous</Button><Button>Next</Button></>}
    >
      <div className="space-y-1">
        <p><Facts items={[ENDING_WORDS.concluded, 'Dec 2, 2026', '34 minutes', 'English', 'version 5']} /></p>
        <p>
          <Facts
            items={[
              <>Interviewer <Coordinate>claude-haiku-5-5-20261001</Coordinate></>,
              <>{READING_WORDS.by} <Coordinate>claude-sonnet-5-5-20261015</Coordinate>, Dec 2, 2026</>,
            ]}
          />
          <Button variant="text" className="ml-2">{READING_WORDS.get}</Button>
        </p>
      </div>

      <Transcript className="mt-10">
        <Turn speaker="interviewer" turnIndex={3} showCoordinate notes={null}>
          How did you first come to use an AI tool in a lesson?
        </Turn>
        <Turn
          speaker="participant"
          turnIndex={4}
          showCoordinate
          notes={
            <>
              <MarkNote by={{ kind: 'person', name: 'Ana Silva' }} code={<Code label="Origin of use" />}>
                <Memo author="Ana Silva" at={NOW - DAY}>She names the head of department twice; compare with interview 19.</Memo>
              </MarkNote>
              <MarkNote
                by={{ kind: 'model' }}
                code={<Code label="Collegial route" proposed />}
                reason="Names a colleague as the way in, not training."
                actions={<><Button variant="text">Keep</Button><Button variant="text">Change</Button><Button variant="text">Remove</Button></>}
              />
            </>
          }
        >
          <Mark by={{ kind: 'person', name: 'Ana Silva' }}>It was for marking essays, honestly. I hadn’t planned it at all.</Mark>{' '}
          The head of department had asked us to cut our turnaround, and <Mark by={{ kind: 'model' }}>my colleague showed me on a
          Friday afternoon how she fed the rubric in first</Mark>. By Monday I’d tried it on a set of thirty.
        </Turn>
        <Turn speaker="interviewer" turnIndex={5} showCoordinate notes={null}>
          What happened when you handed those essays back?
        </Turn>
        <Turn
          speaker="participant"
          turnIndex={6}
          showCoordinate
          traced
          notes={
            <MarkNote
              by={{ kind: 'model', decision: { kind: 'kept', name: 'Ben Okafor' } }}
              code={<Code label="Trust in colleagues" />}
              reason="Checks the tool against a peer’s judgement before trusting it."
            />
          }
        >
          Two students asked who had written the comments. I said I had, which was half true.{' '}
          <Mark by={{ kind: 'model', decision: { kind: 'kept', name: 'Ben Okafor' } }}>I only kept going because my colleague read
          a few and said they were fair</Mark>.
        </Turn>
        <Turn
          speaker="participant"
          turnIndex={8}
          showCoordinate
          notes={<MarkNote by={{ kind: 'model' }} code={<Code label="Time pressure" />} unlocated="I never have time to mark properly" />}
        >
          Time is the whole story, really. I mark on the train.
        </Turn>
      </Transcript>

      <section aria-labelledby="ex-memos" className="mt-16 max-w-measure">
        <div className="flex items-baseline justify-between gap-4">
          <h2 id="ex-memos" className="font-sans text-heading text-ink-900">Memos on this interview</h2>
          <Button variant="text">Add a memo</Button>
        </div>
        <div className="mt-4 space-y-6">
          <Memo author="Ben Okafor" at={NOW - DAY}>
            Read 4 and 6 together: the colleague is both the route in and the check. Worth a code of its own?
          </Memo>
        </div>
        <div className="mt-10">
          <ConfirmInPlace
            trigger="Delete interview 12"
            question="Delete interview 12?"
            confirm="Delete interview 12"
            cancel="Keep it"
            onConfirm={noop}
          >
            Its transcript, passages and memos are deleted. Number 12 is not given to another interview.
          </ConfirmInPlace>
        </div>
      </section>
    </StudyFrame>
  )
}

const RECORDED_TURNS = [
  { turn: 1, speaker: 'interviewer', at: '0:12', words: 'Thanks for letting me record this. Could you start with how the department decides what goes on the shared drive?' },
  { turn: 2, speaker: 'participant', at: '0:31', words: 'Nobody decides, really. Someone puts a worksheet there and if it gets used twice it stays.' },
] as const

const RECORDED_PLAYED = [
  { turn: 3, speaker: 'interviewer', at: '14:32', words: 'How did people find out?' },
  { turn: 4, speaker: 'participant', at: '14:51', words: null },
  { turn: 7, speaker: 'interviewer', at: '1:04:32', words: 'Is there anything you would want the school to say?' },
  { turn: 8, speaker: 'participant', at: '1:04:58', words: 'Something short. That it is allowed, and that nobody will be marked down for asking.' },
] as const

function RecordingExample() {
  const [seeking, setSeeking] = useState<number | null>(4)
  return (
    <>
      <p className="mb-8 max-w-measure font-sans text-meta text-ink-500">
        Without audio the offset is a plain coordinate under the turn’s. With audio it is mono, underlined, and the one that is playing is bold over a bar.
      </p>
      <Transcript>
        {RECORDED_TURNS.map((entry) => (
          <Turn key={entry.turn} speaker={entry.speaker} turnIndex={entry.turn} showCoordinate timestamp={entry.at} notes={null}>
            {entry.words}
          </Turn>
        ))}
      </Transcript>
      <Transcript className="mt-12">
        {RECORDED_PLAYED.map((entry) => (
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
    </>
  )
}

function OverviewExample() {
  return (
    <StudyFrame
      {...STAFFROOM}
      place="overview"
      heading="Overview"
      role="write"
      state={STUDY_STATE_WORDS.open}
      actions={<Button>Pause new interviews</Button>}
    >
      <div className="max-w-[44rem] space-y-12">
        <div className="space-y-2 font-sans">
          <p className="text-body text-ink-900">41 interviews: 37 complete, 4 kept unfinished.</p>
          <p className="text-body text-ink-700">3 in progress (2 on version 5, 1 on version 4).</p>
          <VersionLine version={5} by="Ana Silva" at={NOW - 3 * DAY} />
          <div className="pt-2">
            <ConfirmInPlace
              trigger="End all interviews now"
              question="End 3 interviews in progress now?"
              confirm="End them now"
              cancel="Keep them going"
              onConfirm={noop}
            >
              They end mid-conversation. Versions 4 and 5 discard unfinished interviews.
            </ConfirmInPlace>
          </div>
        </div>

        <section aria-labelledby="ex-latest">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="ex-latest" className="font-sans text-heading text-ink-900">Latest interviews</h2>
            <TextLink href="#">All interviews</TextLink>
          </div>
          <Register label="Latest interviews" className="mt-3">
            <RegisterRow href="#" title="Interview 41" facts={['Dec 2, 2026', ENDING_WORDS.concluded]} />
            <RegisterRow href="#" title="Interview 40" facts={['Dec 2, 2026', ENDING_WORDS.finished]} />
            <RegisterRow href="#" title="Interview 39" facts={['Dec 1, 2026', ENDING_WORDS.concluded]} />
            <RegisterRow href="#" title="Interview 38" facts={['Dec 1, 2026', ENDING_WORDS.lapsed]} />
          </Register>
        </section>

        <section aria-labelledby="ex-links">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="ex-links" className="font-sans text-heading text-ink-900">Participant links</h2>
            <Button variant="text">Make a link</Button>
          </div>
          <div className="mt-3">
            <LinkMade name="Panel B" url="https://interviews.uni.example/p/7Qx2-kd81-Lm4w" onDismiss={noop} />
          </div>
          <ul aria-label="Participant links" className="mt-6">
            <LinkLine
              name="Panel A"
              facts={['Made Nov 20', 'no expiry', '31 interviews']}
              controls={
                <ConfirmInPlace
                  trigger="Revoke"
                  triggerVariant="text"
                  question="Revoke Panel A?"
                  confirm="Revoke Panel A"
                  cancel="Keep it"
                  onConfirm={noop}
                >
                  Anyone opening it from now on is turned away. Interviews already started end as “Link revoked”.
                </ConfirmInPlace>
              }
            />
            <LinkLine name="Pilot" facts={['Made Nov 12', 'expired Nov 19', '10 interviews']} />
          </ul>
        </section>

        <section aria-labelledby="ex-study-memos">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="ex-study-memos" className="font-sans text-heading text-ink-900">Memos on this study</h2>
            <Button variant="text">Add a memo</Button>
          </div>
          <div className="mt-4 space-y-6">
            <Memo author="Ben Okafor" at={NOW - 2 * DAY}>Over to you for coding 13 to 20. I’ve done 1 to 12.</Memo>
            <Memo author="Ana Silva" at={NOW - 6 * DAY}>The French consent page now says 45 minutes; version 5.</Memo>
          </div>
        </section>
      </div>
    </StudyFrame>
  )
}
