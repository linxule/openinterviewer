# The OpenInterviewer design system

> This page holds the philosophy, the parts, the vocabulary and the laws. The look (colour, the study's
> colour and its rule, type, contrast, separation) is `DIRECTION.md`.

## The philosophy, on one page

**People's words are the text; everything else is apparatus that stays out of their way.** A study reads
as its protocol, an interview as its transcript, the researcher's analysis as notes in the margin of what was said,
and files are what you take away. Nothing looks like a dashboard or a form builder. A researcher should
feel they are reading and writing, not operating.

**Three voices, told apart by type and position, never by badge.**
- *Serif is people writing for people*: a participant's answers, the consent and thank-you pages a
  participant reads, a researcher's memo.
- *Sans is the interface and the model, in either direction*: the interviewer's questions, the guide
  and instructions written for the interviewer, the model's readings and reasons, every name, label and
  button.
- *Mono is a machine fact*: a model identifier, a turn coordinate.

The model never speaks in serif. A quotation the model could not find in the transcript is shown as
the model's claim (sans, in quotation marks), not as someone's words.

**The hand and the machine, side by side, legibly.** A passage a person marked carries a heavy rule of
the study's marking ink over its wash, and their name is beside it. A passage the model suggested is left open: a crisp 2 px
dashed rail under the exact words, a dashed margin bar beside its note, and the word "Suggested". When
a person keeps or changes a suggestion it fills and carries their name, and no word moves. The person's
mark is never the quieter one. This, with the trace from a claim to the exact words, is the system's
signature.

**Their study, their reading: the tool has no colour of its own, only its quote.** The open quote is
the tool's one mark: it opens the tool's name, every study's name and every participant's words. Colour
belongs to people. A study's colour is a family of tones from its one hue, and its bold colour is a
block a researcher finds their way by (the study's cover, its tile on a shelf, the column beside a
participant's page), so they know where they are before they read a word. The page where people read
and write is printed in ink on white, and its only colour is what a person did while reading (a mark,
a memo's author, a name beside an interview they marked) and the pale wash of what is being written.
The model never gets colour. Red is only ever the words or the bar of what failed or deletes. Success
has no colour: say what happened.

**Blocks and space, never lines between things.** No boxes, no dividing rules. What a researcher composes
looks like what a participant reads, in the same face, beside the participant's own page.

**Quiet.**
- One notice on a screen.
- A number appears only if the researcher acts on it or reports it.
- One meaningful motion, the trace; everything else settles in 180 ms or does not move.
- What a person cannot do is absent, not greyed. A disabled control means "not now".

**Say only what is known.** No promise before the write succeeded. No claim about intent ("stopped
replying"), about what was sent, or about what a reader concluded.

**The quote and the study's colour are the identity.** Night is a researcher's choice, remembered in
their browser: every block becomes the study's nocturnal cloth on an obsidian `#0E0E0E` sheet, and the
study's marking ink carries its name, quote, current place and marks. A participant's page is always
Paper with its study's colour, including the participant's page shown inside a researcher's screen.

---

## Tokens, type, space and motion

`DIRECTION.md` has them, with the contrast of every pairing on every study colour;
`node docs/design/contrast.mjs` computes it from `src/app/globals.css` and fails below AA or when a study
colour in the CSS is not the one `src/components/ui/grounds.ts` derives. Targets stay 44 px tall below
768 px. Motion is still two gestures: settle (180 ms) and the trace (an ink bar drawing down beside the
turn a citation points to, 400 ms); reduced motion makes both instant.

---

## The parts

All from `@/components/ui` (`import { StudyFrame, Mark } from '@/components/ui'`). The parts come in
five families, on the atoms below. Before drawing anything inline, find it here; if it is not here, it is
added here, small, and the place uses it. A place may compose parts (a sentence, a `Verbatim`, a
`Button`); it may not draw a new look.

| Part | Use it for | Not for |
|---|---|---|
| **Frame** | | |
| `StudyFrame` | Every place in a study, its head a block of the study's colour (`ground`, or `studyGround(studyId)`): the six place links (they wrap at 375 px), the study's name with its quote hung in the margin (a cover on the Overview, a running head elsewhere) and state, "You can read this project" for a reader, the place's `PageHeading` on the white sheet (collapsed to `sr-only` when the heading only echoes the active place label with no actions). Once the head has scrolled away, a band at the top of the window says the study's name and the place. `unsaved` for a new study not stored yet: the Interview protocol is its only place and the frame says "Not saved yet". `placeTitle()` gives the browser title. | Pages outside a study. |
| `Shelf`, `StudyRow` | A project's studies as tiles of their colours (`Shelf`, two to a row from 768 px), each a `StudyRow`: one link to the study (or, with `onSelect` instead of `href`, one button that opens it in place, as the demo's chooser does), its quote at the head, its name in serif at the foot, its facts under the name. | A list of anything else (`Register`). |
| `Ground` | A block of a study's tones: `tone="field"` (the colour, for finding your way), `"wash"` (pale, for what people read and write on: an answer being written, a study's state, its archive), `"ink"` (the tool's own dark block). Inside a study's frame or page it takes that study's colour; `ground` names one only where no study surrounds it. `bleed` runs it to both sides of a participant's sheet or a `PaperFrame`, with its words at the measure. Everything inside is drawn for it. | Colouring anything that is not a study's; a frame (`StudyFrame`, `ParticipantPage`). |
| `GroundChoice` | The study's colour, chosen from the palette: swatches as one radio group. Every colour offered has passed the rule. The Protocol place shows it under the study's name; a change saves as a new version. | Any other choice (`Choice`). |
| `ParticipantPage` | A participant's own page: Paper, with a block of the study's colour holding its quote (a band on a phone; once the page itself is 1024 px wide, a column that also carries the study's name, and then the page's heading of the name is for screen readers: `@5xl:sr-only`, a container query, so a page shown beside another stays a band). `quote="close"` once the participant's words are kept. | A researcher's screen (`PaperFrame`). |
| `PageHeading` | A page's one `h1`, focused when the page arrives, with the page's actions beside it (`srOnly` keeps the landmark and focus when a study place heading only echoes the active segment with no actions). Studies, a project, Installation. | A section inside a page (an `h2` in `text-heading`). |
| `ResearcherScope`, `ThemeChoice` | Once, in the researcher layout. Night reaches only inside the scope; the choice is two segments, Paper and Night, one radio group. | Any participant page. |
| `PaperFrame` | The participant's page inside a researcher's screen, always Paper, held in a frame of the study's colour with its quote, named for a screen reader. | Framing anything else. |
| `Section` | A section of a place: a region named by its `h2` (or `level="h3"` when nested inside another section), set apart by space above and its title's weight, actions beside the title, the participant's page as `aside`. `fold` for a section a person does not need on every visit: it says what it holds in one line and opens in place. | A page's title (`PageHeading`); progressive protocol stages (`Stage`). |
| `Stage` | One progressive stage on a protocol sheet (`id` for `#hash` jumps, optional `step` number before its `h2`, never progress dots): open while being composed or revised, with its `intro`, directly editable fields, optional `aside` live preview on a responsive two-column grid, Escape to settle (`onClose`, with optional `showCloseButton` when an explicit `Done` action is needed) and quiet `Continue` (`onContinue`) at the foot; settled when closed into a one- or two-line `summary` of the researcher's own words or `Facts`, showing `dirtyLabel` ("Changed") when `dirty` so unsaved draft edits remain visible, and reopened in place from the settled row or `Change` (`onOpen`). `canEdit={false}` omits `Change`, `Done` and `Continue` (law 6). `headingRef` points at `<h2 tabIndex={-1}>` so `Continue` and `#hash` jumps hand focus synchronously to the target stage (`useFocusNext`, law 14). | Unrelated sections of a place (`Section`); multi-page wizards. |
| **Writing** | | |
| `BlockList`, `Block` | An ordered document a researcher composes. Chrome only: the number, the closed row as one button, the open row as a named group with its controls. The place owns the behaviour and the `data-focus` hooks. | A list of records (`Register`). |
| `EditRow` | One editable row outside a numbered list: shares `Block`'s closed hover button look and open 6 px left-rule group with controls. | Numbered ordered lists (`BlockList`, `Block`). |
| `Field` | A labelled control: a light flat field with a 2 px `ink-400` baseline rule under it (3:1, so it reads as a field). Focus turns that rule to full action ink and thickens it inward to 3 px (no floating box); an invalid field turns the baseline rule itself to the error ink (never an L-corner). Native `<input type="file">` skips the field box and renders as an unboxed bold underlined quiet action. `voice="words"` for text a participant will read: serif while edited; a textarea grows with its text. `opens` for a participant's answer: the field opens with the quote. A `select` is as wide as its options. | Search (`SearchField`). |
| `Choice` | One of two to six short options (one to three words each), as an unboxed strip of segments, radio buttons underneath. | Options that need a sentence, or more than six (`ChoiceList`). |
| `ChoiceList` | One of many, or options that need a sentence: a vertical radio list, grouped, each option with a description. A speech setting, a grouped choice. | Two to six short options (`Choice`); a model and its thinking level (`ModelEffortField`). |
| `ModelEffortField` | Direct one-row choice of a model (`<optgroup>` per service plus inline `Service` and mono `Model identifier` fields when `"Custom model ID…"` or an unlisted model is active) alongside its `Thinking` effort, with `<Facts>` (`<Coordinate>` model identifier, service, description) beneath and no nested `Change` or `Done` buttons (law 7). `canEdit={false}` renders the model name, `<Coordinate>`, service and thinking effort as read-only prose and facts with no controls (law 6). | Binary or short text switches (`Choice`). |
| `AnswerChoice` | A selectable prose answer set in serif on a quiet paper fill with a left rule that thickens on hover without shifting text. | Short form choices (`Choice`, `ChoiceList`). |
| `SearchField` | A search the person submits: a search landmark, the field, Search, and what matched in words. It never picks one match. | Filtering a short list as you type. |
| `Gap` | Words that are missing, set beside a left dashed margin bar: "No French text for this block". Researcher screens, including the participant's page in a `PaperFrame`; never a live participant page. | A whole empty place (`Empty`). |
| `ActionBar` | The wash bar at the bottom of a long document while there is something to save: one sentence of state (`status`, spoken as it changes), then the actions. After an action its `outcome` ("Saved as version 2.") takes focus (law 14). Render it straight in the document's column (`className` for its margin), never in a wrapper of its own, or it cannot stick; it keeps its own measured height clear of whatever takes focus. | A short page: its buttons sit after its last field. |
| **Reading** | | |
| `Transcript`, `Turn` | A conversation. A participant's words hang the study's quote in the margin. Inside a `Transcript` each turn says its speaker to a screen reader (`speakerLabel` in the page's language); notes go in the margin, or below the words on a narrow screen. A turn with a place in a recording (`timestamp`) stacks its mono offset under the turn's coordinate (`t. 4` above `14:32`); when local audio is attached (`onSeekTimestamp`), that offset becomes an underlined mono seek button (`seekLabel`) that sits bold over a bar (`aria-pressed` via `seeking`) while playing. | Quoting a few words elsewhere (`Verbatim`). |
| `Mark` | A passage inside a turn: by a person (a heavy rule of the marking ink over the study's wash), suggested by the model (open: a 2 px dashed rail where the rule will be), kept or changed by a person (marked), removed (no mark). | Emphasis of any other kind. |
| `MarkedName` | A person's name under the marker, where they marked or wrote while reading: a memo's author, `RegisterRow markedBy`. | A name in any other role (`PersonLine`). |
| `MarkRail` | The 3-state reading edge shared by `MarkNote` and cross-case findings: 6 px solid marking ink when a person stands behind it, 2 px dashed ink while suggested, and 2 px muted ink when removed. | Arbitrary dividers or cards. |
| `MarkNote` | A mark's note: the code, the byline (a name, "Suggested", "Kept by Ben Okafor"), the model's reason, actions, memos. `unlocated` for a quote not found in the transcript. | A memo with no passage (`Memo`). |
| `Citation` | From a claim to the exact words and the question that drew them out, opening in place. The caller passes only the words, where they are, and the way there; the part hangs the study's quote before the words. | A link to a whole interview (`RegisterRow`). |
| `UnlocatedQuote` | A quotation the model claims but the transcript does not show: "Interview 3 · Not found in the transcript", or `why="deleted"`, "Its interview has been deleted", then the claim in typed quotation marks, in sans, beside a dashed line, because nobody can stand behind it. `MarkNote unlocated` draws the same lines inside its own edge. | Words the transcript holds (`Citation`, `Verbatim`). |
| `Code` | A code's name. `proposed` when the model proposes one the study does not have yet. | A status or a category of a study. |
| `Memo` | A person's note, with their name and when. | Anything the model wrote. |
| `Changes` | Two versions of one text under their labels ("Saved version (4)", "My draft"), the differing words struck through or underlined twice (a single underline is an action) and said as "removed" and "added". `voice="words"` for participant text. | Showing one version (`Verbatim`, `BlockList`). |
| **Lines** | | |
| `Facts` | Short facts joined by a middle dot, in meta type: "Complete · 2 Dec 2026 · 34 minutes". Every facts line, including the ones inside other parts. | A sentence (write it). |
| `VersionLine` | "Version 5 · saved by Ana Silva, 2 Dec 2026, 16:20", or written by the upgrade. | |
| `PersonLine` | A person, their address and role ("Owner", "Can edit", "Can read"), and the owner's controls. | |
| `LinkLine` | A participant link by its name, its facts and Revoke. A `ConfirmInPlace` in its controls is named with the link for a screen reader ("Revoke Panel A"); so is one in a `PersonLine` ("Remove Ben Okafor"). A place's own row buttons use `useRowName()`. | Showing the address (`LinkMade`). |
| `LinkMade` | The moment a link is made, said in place where it was asked for: its address shown once, Copy (`copyLabel`), "Copied." announced, and Done (`onDismiss`), with optional `label` and `prompt`. It takes focus. It is never a `Notice`, so it never competes with the screen's one notice. | Any later view of the link. |
| `Register`, `RegisterRow` | A list whose rows are links: "Interview 41 · 2 Dec 2026 · Complete". `markedBy` names the people who have marked what the row leads to. Everything else is inside the row's page, except the places a search found inside it, listed under the row as `SaidRow`s: each a link to its turn, a participant's words with the study's quote hung before them. | Rows with buttons in them (`PersonLine`, `LinkLine`). |
| `Segment` | One of a few places or views, the current one bold over a bar: a study's places, the Installation place, the demo's two sides. A link to another page or a button that switches a view in place, with `aria-current` saying which is current. | A choice that is a form value (`Choice`). |
| `Empty` | Nothing here yet, as one sentence and at most one action: "No participant link yet." Also a whole empty place, under its `PageHeading`. | Explaining the feature. |
| **Speaking up** | | |
| `Notice` | The one thing that stops the person, with what they can do about it: inverted dark ink in Paper, elevated dark `#1E1E1E` with a 6 px left ink/error bar in Night (never a white glare). One per screen. `tone="error"` only when something failed; what is missing or in conflict is neutral. `live` when it arrives while the person is elsewhere (a participant writing): a status, or an alert when it failed. A notice that answers the person's own action takes focus instead. | Success ("Saved" is a sentence in place), or a second notice. |
| `ConfirmInPlace` | A consequential action asked where it was requested: the question, the consequence, two buttons. `triggerVariant="text"` inside a row, where it takes the row's width when open. After confirming, law 14: a sentence returned from `onConfirm` is said there and takes focus; otherwise focus stays where the place moved it, or returns to the trigger. A place whose action takes the trigger away moves focus itself. | Anything reversible: just do it and offer Undo. |
| `Outcome`, `useOutcome` | What happened after the person acted, said once where they acted (law 14): "Memo saved.", "Created the project Teachers and AI." It takes focus and is never also in a live region. `failed` puts the alert sign before the words in the error ink, so a failure reads without colour and in forced colours. `useOutcome` draws it and focuses it in the same change. | The thing that stops the person (`Notice`); narration that does not move focus (`useAnnounce`). |
| `Announcer`, `useAnnounce` | A place's one polite live region: wrap the place once; `useAnnounce()("Moved to position 2 of 6.")` speaks without moving focus. Narration only, never the outcome of an action. | What the person must see (a sentence in place, `Outcome`). |
| `Disclosure` | What a participant is told about the interview itself (a practice, a preview, synthetic), set beside a 4 px left dashed margin bar on `paper-2`: nobody stands behind it yet. | Researcher-only warnings (`Notice`). |

**Atoms**: `Button` (primary: the one thing the screen is for — the only solid button slab; quiet: bold underlined ink with no box; text: compact underlined control inside a row; cell: compact tabular number inside a matrix — un-underlined at rest, underlined on hover, bold over a 3 px bar when `aria-pressed="true"`; destructive: bold underlined error ink with the alert sign; disabled controls drop fill and underline to quiet ink with no box and no dashes (law 5); `pending` takes the same look while its request runs, says what is running in place of its label ("Saving…"), is busy, ignores presses and keeps focus; a control that can turn not-now while it holds focus, such as a participant's Send, takes `aria-disabled` for the same look without native `disabled`, so focus stays on it; a `text` or `cell` button with `aria-pressed` is the chosen one when pressed, bold over a bar and not underlined), `QUIET_LINK` and `PRIMARY_LINK` (the quiet and primary looks for a `Link`), `TextLink`
(where a heading or row leads, "All interviews", in the look of a text action; `TEXT_LINK` for an `<a>` that leaves the app, such as Sign out), `InlineLink` (a link inside a sentence or a heading, in the size and weight of its words), `SkipLink` (the first thing a keyboard reaches), `Label`, `Coordinate`, `Verbatim`, `Time`
(a `<time>` in the reader's locale), `Icon` (Lucide, 16 to 18 px, for an action only, never decoration),
`Page`, `Measure`, `QuoteMark` (the quote, drawn: inline in sans or serif, hung before a study's name, in a field, or alone heading a block; `side="close"` only for kept words), `Wordmark` (the tool's quote and name, in `bar` and `hero` sizes), `WordmarkLink` (the mark as the way home, the one link with no action look, since the product's name is not an action). Words shared by places are in `words.ts`: `PLACES`, `ROLE_WORDS`,
`ENDING_WORDS`, `READING_WORDS`, `STUDY_STATE_WORDS`.

The specimen shows each part and three composed screens: run `npm run dev` and open `/dev/system`.
`node scripts/dev/system-screenshots.mjs <dir>` saves it at 1280 and 375 px in both themes. The page is
`src/app/dev/system/page.dev.tsx`; `next.config.js` adds the `dev.tsx` extension under `next dev`
only, so a production build has no such route.

---

## The vocabulary

The words on screen, in files and in the agent's tools are the same nouns.

| Say | Not |
|---|---|
| project, study, version | revision, draft study, workspace |
| block, consent page, interview guide, interviewer instructions, thank-you page | section item, node, prompt |
| participant link, "No participant link yet." | invite, "Not sent yet" |
| participant | respondent, user, subject |
| Interview 12, turn 4 | session, #12, P12, response |
| passage, code, memo, "Mark a passage" | highlight, tag, annotation, comment |
| Suggested (a model's mark), proposed (a model's new code) | AI-generated, auto-coded, confidence |
| reading (what a model gives for one interview): "Reading by <model>, 2 Dec", "Get a new reading", "No reading yet"; comparing two readings of one interview: "Compared with <model>", "Both marked", "Only <model>" (adding ", reading <n>" when two readings share a model); comparison (across interviews); "Open transcript" | synthesis, insight, "Read it", "Read again"; "analysis" for anything a model produced |
| Analysis: the place, and the researcher's work | reading as a place name |
| Owner, Can edit, Can read, people | admin, editor, viewer, member, collaborator |
| Complete, Participant chose Finish, Time limit reached, Ended from the study page, Link revoked | finished early, stopped replying, abandoned, dropped |
| the interviewer (the model in the conversation), the study's model | the AI, the bot, the assistant |
| "Paste your consent text", "Paste your interview guide" | "Paste the form your ethics board approved" |
| "Supporting passages from 19 of 52 interviews" | "Supported in 19 of 52" |

Never on screen: colophon, apparatus, marginalia, provenance, verbatim, phase.
`src/components/ui/words.ts` holds the place names, role words and ending words.

---

## The laws

**Lint enforces** (`eslint.config.mjs`, every file under `src/`):
- No `alert`, `confirm` or `prompt`. Use `ConfirmInPlace` or a `Notice`.
- No Tailwind default palette, no `stone-*`, no white or black.
- Serif only through `Verbatim`, `Turn`, `Memo`, `Citation` and `Field voice="words"`.
- The marker only through `Mark`, `MarkRail`, `MarkNote` and `MarkedName` (the `mark-made`, `mark-open` and `mark-name`
  looks); words being chosen for a mark take `mark-choosing`, anywhere. The dashed disclosure only in
  `Disclosure`. A study's colour and its surfaces (`data-ground`, `data-surface`, `border-study`,
  `text-study-name`, `swatch`, `var(--mark)` and the like) only inside the parts; a screen asks for a
  block with `Ground`. The study's quote hung before a participant's words (`quote-hang`) only through
  `Turn` and `Verbatim hang`, which `Citation` uses.
- A study's colour is decided by one function, `studyGround(studyId, protocol.ground)`
  (`src/lib/protocol/ground.ts`); `groundOf` is not called anywhere else.
- Nothing turns the focus outline off (`outline-none`, `outline-hidden`, `outline-0`): buttons, links, checkboxes, radios, file pickers and disclosures get the global 3 px `:focus-visible` ring, while `CONTROL` text/value inputs focus along their editorial baseline rule (thickening inward to 3 px with a transparent 2 px outline so forced colours still paint a system outline). (In Tailwind 4 `outline-none` sets the style, and a later `focus-visible:outline-[3px]` only the width, so nothing drew.)
- How a link or a button looks (`text-action`, `underline`, `decoration-*`, `segment`, `bg-action`,
  `border-action`) only inside the parts: a screen uses `TextLink`, `InlineLink`, `Button`,
  `RegisterRow`, `Segment`, `Choice`, or `QUIET_LINK` and `PRIMARY_LINK` on a `Link`. So every link but the
  wordmark is underlined at rest and every action of a kind looks and behaves the same; a colour change is never the
  sign of one, since `action` is the ink.
- A link outside the parts takes a part's look: an `<a>` or `Link` in a screen carries `TEXT_LINK`,
  `QUIET_LINK` or `PRIMARY_LINK`, or is a part (`TextLink`, `InlineLink`, `WordmarkLink`, `RegisterRow`).
- No `framer-motion`.

**Review enforces**:
1. Serif is someone writing for people; the model never speaks in serif.
2. A person's mark is never quieter than the model's. Every model mark says "Suggested" until a person
   stands behind it, and then names them.
3. One notice on a screen.
4. A number is shown only if the researcher acts on it or reports it.
5. What a person cannot do is absent. A disabled control means "not now": it drops its fill and underline
   to quiet unboxed ink, without dashes. A dash means one thing: nobody has stood behind this yet (a
   model's suggestion, a quotation not found, words missing from a translation, a disclosure).
6. A role is shown by absence: a reader sees text where a writer sees controls.
7. One level of disclosure. A stage is settled or open. Inside an open stage everything is directly editable in place without nested Change or Done buttons; a row's move and remove controls appear while focus is inside it. Saving settles every open stage; Escape settles the active one.
8. Each place has its own title and `h1`, and focus lands on it. A participant's conversation is the one exception: focus goes to what carries it on (the answer box under a question, Send while a reply runs, the notice's action when only the participant can move it on), and moves only from the page while the reader is at its end, so someone reading elsewhere keeps their place.
9. Mono only for machine facts.
10. Blocks and space separate; no boxes, no shadow, no radius, no line that only divides. A line says a
    state: the current place, what needs you, what is open, what failed. The current or chosen one of a set
    is bold over a bar (`segment`, which `Segment`, `Choice`, `GroundChoice` and `ThemeChoice` use, and a
    pressed `text` or `cell` button) and never also underlined, because an underline says "go here" and choosing it
    again does nothing.
11. Only say what is known.
12. A participant's page is Paper, with its study's colour as a block, never behind their words.
13. A label names a field in one to four words ("Unfinished interviews"). A question or a sentence is the section's intro, not a label in capitals.
14. After an action, focus lands on the sentence that says what happened, and that sentence is not also in a live region, so it is heard once. `Outcome` draws that sentence, and `ActionBar` (its `outcome`) and `ConfirmInPlace` (a sentence returned from `onConfirm`) use it; a place that says an outcome elsewhere renders an `Outcome` (`useOutcome`). When no sentence follows, focus returns to what was acted on; a place whose action removes it moves focus itself. Focus that follows a reply moves in the change that draws it (`useFocusNext`), never a moment later with focus left on the page.

## Keep and kill

**Keep**: every word of the honesty copy; fail-closed behaviour; the participant's live view without
coordinates or marks; the demo's accessibility engineering; the restraint.

**Kill**: tabs for places (they are links); chat bubbles and tails; avatars; "Thinking…" spinners; progress dots; decorative section
icons; widely tracked capitals; white pill buttons; dark by default or following the system; nested
grey cards; stray blue or purple; shimmer; 20 px fade-ups; confetti; skeletons; success green;
browser dialogs; counts nobody reports; disabled controls standing in for absent ones; genre words on
screen.
