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

**The hand and the machine, side by side, legibly.** A passage a person marked is filled with the
study's marker and their name is beside it. A passage the model suggested is left open: a crisp 2 px
dashed rail under the exact words, a dashed margin bar beside its note, and the word "Suggested". When
a person keeps or changes a suggestion it fills and carries their name, and no word moves. The person's
mark is never the quieter one. This, with the trace from a claim to the exact words, is the system's
signature.

**Their study, their reading: the tool has no colour of its own.** A study's colour is the ground of
its frame, so a researcher knows where they are before they read a word. The page where people read and
write is printed in ink on white, and its only colour is what a person did while reading (a mark, a
memo's author, a name beside an interview they marked), in the study's own hue. The model never gets
colour. Red is only ever the words or the line of what failed or deletes. Success has no colour: say
what happened.

**A block is a paragraph with a handle.** Space over rules; no boxes. What a researcher composes looks like what
a participant reads, in the same face, beside the participant's own page.

**Quiet.**
- One notice on a screen.
- A number appears only if the researcher acts on it or reports it.
- One meaningful motion, the trace; everything else settles in 180 ms or does not move.
- What a person cannot do is absent, not greyed. A disabled control means "not now".

**Say only what is known.** No promise before the write succeeded. No claim about intent ("stopped
replying"), about what was sent, or about what a reader concluded.

**The study's colour is the identity.** Night is a researcher's choice, remembered in their browser:
the frame shifts to the study's nocturnal cloth wrapping an obsidian `#0E0E0E` reading sheet, and the
study's marking ink carries its name, active place rule, shelf spine, and marks. A participant's page
is always Paper on its study's colour, including the participant's page shown inside a researcher's screen.

---

## Tokens, type, space and motion

`DIRECTION.md` has them, with the contrast of every pairing on every study colour;
`node docs/design/contrast.mjs` computes it from `src/app/globals.css` and fails below AA or when a study
colour in the CSS is not the one `src/components/ui/grounds.ts` derives. Targets stay 44 px tall below
768 px. Motion is still two gestures: settle (180 ms) and the trace (an ink bar drawing down beside the
turn a citation points to, 400 ms); reduced motion makes both instant.

---

## The parts

All from `@/components/ui` (`import { StudyFrame, Mark } from '@/components/ui'`). Thirty parts in
five families, on ten atoms. Before drawing anything inline, find it here; if it is not here, it is
added here, small, and the place uses it. A place may compose parts (a sentence, a `Verbatim`, a
`Button`); it may not draw a new look.

| Part | Use it for | Not for |
|---|---|---|
| **Frame** | | |
| `StudyFrame` | Every place in a study, on the study's colour (`ground`, or `groundOf(studyId)`): the five place links (they wrap at 375 px), the study's name (a cover on the Overview, a running head elsewhere) and state, "You can read this project" for a reader, the place's `PageHeading` on the white sheet. A bar of the colour stays at the top of the window and, once the head has scrolled away, says the study's name and the place. `unsaved` for a new study not stored yet: the Protocol is its only place and the frame says "Not saved yet". `placeTitle()` gives the browser title. | Pages outside a study. |
| `StudyRow`, `Ground` | A study in a list of studies: a band of its colour, its name large in serif (`StudyRow`). `Ground` is the bare field, for anything else that should say whose it is. | Colouring anything that is not a study's. |
| `GroundChoice` | The study's colour, chosen from the palette: swatches as one radio group. Every colour offered has passed the rule. The Protocol place shows it under the study's name; a change saves as a new version. | Any other choice (`Choice`). |
| `ParticipantPage` | A participant's own page: Paper, on the study's colour. | A researcher's screen (`PaperFrame`). |
| `PageHeading` | A page's one `h1`, focused when the page arrives, with the page's actions beside it. Studies, a project, Installation. | A section inside a page (an `h2` in `text-heading`). |
| `ResearcherScope`, `NightToggle` | Once, in the researcher layout. Night reaches only inside the scope; the toggle is a pressed button, "Night". | Any participant page. |
| `PaperFrame` | The participant's page inside a researcher's screen, always Paper, named for a screen reader. | Framing anything else: rules, not boxes. |
| `Section` | A section of a place: a region named by its `h2`, set apart by space above and its title's weight, actions beside the title, the participant's page as `aside`. `fold` for a section a person does not need on every visit: it says what it holds in one line and opens in place. | A page's title (`PageHeading`). |
| **Writing** | | |
| `BlockList`, `Block` | An ordered document a researcher composes. Chrome only: the number, the closed row as one button, the open row as a named group with its controls. The place owns the behaviour and the `data-focus` hooks. | A list of records (`Register`). |
| `Field` | A labelled control on a ruled sheet one step lighter than the page. `voice="words"` for text a participant will read: serif while edited; a textarea grows with its text. A `select` is as wide as its options. | Search (`SearchField`). |
| `Choice` | One of two to six short options (one to three words each), as an unboxed typographic underline strip, radio buttons underneath. | Options that need a sentence, or more than six (`ChoiceList`). |
| `ChoiceList` | One of many, or options that need a sentence: a vertical radio list, grouped, each option with a description. A model, a speech setting. | Two to six short options (`Choice`). |
| `SearchField` | A search the person submits: a search landmark, the field, Search, and what matched in words. It never picks one match. | Filtering a short list as you type. |
| `Gap` | Words that are missing, set beside a left dashed margin bar: "No French text for this block". Researcher screens, including the participant's page in a `PaperFrame`; never a live participant page. | A whole empty place (`Empty`). |
| `ActionBar` | The bar at the bottom of a long document while there is something to save: one sentence of state (`status`, spoken as it changes), then the actions. After an action its `outcome` ("Saved as version 2.") takes focus (law 14). Render it straight in the document's column (`className` for its margin), never in a wrapper of its own, or it cannot stick; it keeps its own measured height clear of whatever takes focus. | A short page: its buttons sit after its last field. |
| **Reading** | | |
| `Transcript`, `Turn` | A conversation. Inside a `Transcript` each turn says its speaker to a screen reader (`speakerLabel` in the page's language); notes go in the margin, or below the words on a narrow screen. | Quoting a few words elsewhere (`Verbatim`). |
| `Mark` | A passage inside a turn: by a person (filled with the marker), suggested by the model (open: a 2 px dashed bottom rail), kept or changed by a person (filled), removed (no mark). | Emphasis of any other kind. |
| `MarkedName` | A person's name under the marker, where they marked or wrote while reading: a memo's author, `RegisterRow markedBy`. | A name in any other role (`PersonLine`). |
| `MarkNote` | A mark's note: the code, the byline (a name, "Suggested", "Kept by Ben Okafor"), the model's reason, actions, memos. `unlocated` for a quote not found in the transcript. | A memo with no passage (`Memo`). |
| `Citation` | From a claim to the exact words and the question that drew them out, opening in place. | A link to a whole interview (`RegisterRow`). |
| `Code` | A code's name. `proposed` when the model proposes one the study does not have yet. | A status or a category of a study. |
| `Memo` | A person's note, with their name and when. | Anything the model wrote. |
| `Changes` | Two versions of one text under their labels ("Saved version (4)", "My draft"), the differing words struck or underlined and said as "removed" and "added". `voice="words"` for participant text. | Showing one version (`Verbatim`, `BlockList`). |
| **Lines** | | |
| `Facts` | Short facts joined by a middle dot, in meta type: "Complete · 2 Dec 2026 · 34 minutes". Every facts line, including the ones inside other parts. | A sentence (write it). |
| `VersionLine` | "Version 5 · saved by Ana Silva, 2 Dec 2026, 16:20", or written by the upgrade. | |
| `PersonLine` | A person, their address and role ("Owner", "Can edit", "Can read"), and the owner's controls. | |
| `LinkLine` | A participant link by its name, its facts and Revoke. A `ConfirmInPlace` in its controls is named with the link for a screen reader ("Revoke Panel A"); so is one in a `PersonLine` ("Remove Ben Okafor"). A place's own row buttons use `useRowName()`. | Showing the address (`LinkMade`). |
| `LinkMade` | The moment a link is made, said in place where it was asked for: its address shown once, Copy, "Copied." announced, and Done (`onDismiss`). It takes focus. It is never a `Notice`, so it never competes with the screen's one notice. | Any later view of the link. |
| `Register`, `RegisterRow` | A list whose rows are links: "Interview 41 · 2 Dec 2026 · Complete". `markedBy` names the people who have marked what the row leads to. Everything else is inside the row's page. | Rows with buttons in them (`PersonLine`, `LinkLine`). |
| `Empty` | Nothing here yet, as one sentence and at most one action: "No participant link yet." Also a whole empty place, under its `PageHeading`. | Explaining the feature. |
| **Speaking up** | | |
| `Notice` | The one thing that stops the person, with what they can do about it: inverted dark ink in Paper, elevated dark `#1E1E1E` with a 6 px left ink/error bar in Night (never a white glare). One per screen. `tone="error"` only when something failed; what is missing or in conflict is neutral. | Success ("Saved" is a sentence in place), or a second notice. |
| `ConfirmInPlace` | A consequential action asked where it was requested: the question, the consequence, two buttons. `triggerVariant="text"` inside a row, where it takes the row's width when open. After confirming, law 14: a sentence returned from `onConfirm` is said there and takes focus; otherwise focus stays where the place moved it, or returns to the trigger. A place whose action takes the trigger away moves focus itself. | Anything reversible: just do it and offer Undo. |
| `Announcer`, `useAnnounce` | A place's one polite live region: wrap the place once; `useAnnounce()("Moved to position 2 of 6.")` speaks without moving focus. | What the person must see (a sentence in place). |
| `Disclosure` | What a participant is told about the interview itself (a practice, a preview, synthetic), set beside a 4 px left dashed margin bar on `paper-2`: nobody stands behind it yet. | Researcher-only warnings (`Notice`). |

**Atoms**: `Button` (primary: the one thing the screen is for — the only solid button slab; quiet: bold underlined ink with no box; text: compact underlined control inside a row; destructive: bold underlined error ink with the alert sign; disabled controls drop fill and underline to quiet ink with no box and no dashes), `QUIET_LINK` (shared quiet-action look for navigation links), `TextLink`
(where a heading or row leads, "All interviews", in the look of a text action), `Label`, `Rule`, `Coordinate`, `Verbatim`, `Time`
(a `<time>` in the reader's locale), `Icon` (Lucide, 16 to 18 px, for an action only, never decoration),
`ExternalLink`, `Page`, `Measure`, `Wordmark` (the tool's name, "Open" inside a pure-CSS `open-frame`, in `bar`/`entry`/`hero` sizes). Words shared by places are in `words.ts`: `PLACES`, `ROLE_WORDS`,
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
| reading (what a model gives for one interview): "Reading by <model>, 2 Dec", "Get a new reading", "No reading yet"; comparison (across interviews); "Open transcript" | synthesis, insight, "Read it", "Read again"; "analysis" for anything a model produced |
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
- The marker only through `Mark`, `MarkNote` and `MarkedName` (the `mark-made`, `mark-open` and `mark-name`
  looks); words being chosen for a mark take `mark-choosing`, anywhere. The dashed disclosure only in
  `Disclosure`. A study's colour and its surfaces (`data-ground`, `data-surface`, `bg-study`,
  `text-on-study`, `bleed-study`, `swatch`, `var(--mark)` and the like) only inside the parts.
- A study's colour is decided by one function, `studyGround(studyId, protocol.ground)`
  (`src/lib/protocol/ground.ts`); `groundOf` is not called anywhere else.
- No success colour.
- Nothing turns the focus outline off (`outline-none`, `outline-hidden`, `outline-0`): the global
  `:focus-visible` rule draws it on every part and place. (In Tailwind 4 `outline-none` sets the style,
  and a later `focus-visible:outline-[3px]` only the width, so nothing drew.)
- No `framer-motion`.

Screens written before these laws are listed by name in `eslint.config.mjs` with the laws they break.
Removing an entry is the fix.

**Review enforces**:
1. Serif is someone writing for people; the model never speaks in serif.
2. A person's mark is never quieter than the model's. Every model mark says "Suggested" until a person
   stands behind it, and then names them.
3. One notice on a screen.
4. A number is shown only if the researcher acts on it or reports it.
5. What a person cannot do is absent. A disabled control means "not now": it drops its fill and underline
   to quiet unboxed ink without dashes, reserving dashes for the open mark and model suggestions.
6. A role is shown by absence: a reader sees text where a writer sees controls.
7. Controls open on the active row only.
8. Each place has its own title and `h1`, and focus lands on it.
9. Mono only for machine facts.
10. Space over rules; no boxes, no shadow, no radius; a line only where two things would read as one.
11. Only say what is known.
12. A participant's page is Paper, on its study's colour.
13. A label names a field in one to four words ("Unfinished interviews"). A question or a sentence is the section's intro, not a label in capitals.
14. After an action, focus lands on the sentence that says what happened, and that sentence is not also in a live region, so it is heard once. `ActionBar` (its `outcome`) and `ConfirmInPlace` (a sentence returned from `onConfirm`) do this; a place that says an outcome elsewhere moves focus to it the same way. When no sentence follows, focus returns to what was acted on; a place whose action removes it moves focus itself. Focus that follows a reply moves in the change that draws it (`useFocusNext`), never a moment later with focus left on the page.

## Keep and kill

**Keep**: every word of the honesty copy; fail-closed behaviour; the participant's live view without
coordinates or marks; the demo's accessibility engineering; the restraint.

**Kill**: tabs for places (they are links); chat bubbles and tails; avatars; "Thinking…" spinners; progress dots; decorative section
icons; widely tracked capitals; white pill buttons; dark by default or following the system; nested
grey cards; stray blue or purple; shimmer; 20 px fade-ups; confetti; skeletons; success green;
browser dialogs; counts nobody reports; disabled controls standing in for absent ones; genre words on
screen.
