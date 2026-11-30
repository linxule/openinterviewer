# The OpenInterviewer design system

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

**The hand and the machine, side by side, legibly.** A passage a person marked has a solid wine
underline and their name beside it. A passage the model suggested has a dotted underline and the word
"Suggested". When a person keeps or changes a suggestion it becomes solid and carries their name. The
person's mark is never the quieter one. This, with the trace from a claim to the exact words, is the
system's signature.

**Every colour has one job.** Teal is action. Wine is words located in a transcript. Ochre is what a
participant is told about the interview itself (a practice run, synthetic content). Terracotta is what
failed. Success has no colour: say what happened. Codes, memos, people and versions get no hue;
position and type carry them.

**A block is a paragraph with a handle.** Rules over boxes. What a researcher composes looks like what
a participant reads, in the same face, beside the participant's own page.

**Quiet.**
- One notice on a screen.
- A number appears only if the researcher acts on it or reports it.
- One meaningful motion, the trace; everything else settles in 180 ms or does not move.
- What a person cannot do is absent, not greyed. A disabled control means "not now".

**Say only what is known.** No promise before the write succeeded. No claim about intent ("stopped
replying"), about what was sent, or about what a reader concluded.

**Paper is the identity.** Night is a researcher's choice, remembered in their browser. A participant's
page is always Paper, including the participant's page shown inside a researcher's screen.

---

## Tokens

Defined in `src/app/globals.css`. Colours are RGB triples on `[data-theme]` and are exposed to
Tailwind with `@theme inline`, so a nested theme (Night on the researcher's pages, Paper inside a
`PaperFrame`) changes everything inside it.

| Token | Paper | Night | Job |
|---|---|---|---|
| `paper-0` | `#F7F3EA` | `#1A1815` | The page |
| `paper-1` | `#FBF8F1` | `#221F1A` | Raised: the open row, a frame, an open citation |
| `paper-2` | `#EFE9DA` | `#14120F` | Recessed: fields, the notice |
| `ink-900` | `#201D17` | `#ECE6D6` | Headings, a participant's words |
| `ink-700` | `#3B362B` | `#CFC7B4` | Body |
| `ink-500` | `#6C6551` | `#A79E88` | Facts, the interviewer's voice, placeholders |
| `ink-400` | `#8C836B` | `#716A57` | Edges of controls (3:1) |
| `ink-300` | `#DED5BE` | `#37332A` | Rules (decorative) |
| `ink-200` | `#EAE3D2` | `#2D2A23` | Row dividers inside a register |
| `action` | `#1E5851` | `#5FA89E` | Links, buttons, focus, the current place |
| `error` | `#B4432A` | `#D98A75` | What failed |
| `evidence` | `#7A3548` | `#C97A8B` | Words located in a transcript. Only in `Mark`, `Citation`, `Turn` |
| `disclosure` | `#8A5A18` | `#D9A84C` | What a participant is told. Only in `Disclosure` |

### Contrast (WCAG 2.2 AA)

`node docs/design/contrast.mjs` computes this from the tokens and fails if a pairing drops below AA.
Rules in `ink-300` and `ink-200` are decorative and exempt; every control edge uses `ink-400`.

| Pairing | Use | AA | Paper | Night |
|---|---|---|---|---|
| `ink-900` on `paper-0` | Headings, a participant’s words | 4.5:1 | 15.18 | 14.22 |
| `ink-900` on `paper-1` | Headings, a participant’s words | 4.5:1 | 15.85 | 13.18 |
| `ink-900` on `paper-2` | Headings, a participant’s words | 4.5:1 | 13.88 | 15.01 |
| `ink-700` on `paper-0` | Body | 4.5:1 | 10.85 | 10.53 |
| `ink-700` on `paper-1` | Body | 4.5:1 | 11.32 | 9.76 |
| `ink-700` on `paper-2` | Body | 4.5:1 | 9.92 | 11.11 |
| `ink-500` on `paper-0` | Facts, the interviewer’s voice, placeholders | 4.5:1 | 5.24 | 6.66 |
| `ink-500` on `paper-1` | Facts, the interviewer’s voice, placeholders | 4.5:1 | 5.47 | 6.17 |
| `ink-500` on `paper-2` | Facts, the interviewer’s voice, placeholders | 4.5:1 | 4.79 | 7.02 |
| `action` on `paper-0` | Links and text buttons | 4.5:1 | 7.38 | 6.40 |
| `action` on `paper-1` | Links and text buttons | 4.5:1 | 7.70 | 5.93 |
| `action` on `paper-2` | Links and text buttons | 4.5:1 | 6.75 | 6.75 |
| `error` on `paper-0` | What failed | 4.5:1 | 5.02 | 6.62 |
| `error` on `paper-1` | What failed | 4.5:1 | 5.24 | 6.13 |
| `error` on `paper-2` | What failed | 4.5:1 | 4.59 | 6.98 |
| `evidence` on `paper-0` | Citation numeral | 4.5:1 | 7.80 | 5.60 |
| `evidence` on `paper-1` | Citation numeral | 4.5:1 | 8.15 | 5.19 |
| `paper-1` on `action` | Primary button text | 4.5:1 | 7.70 | 5.93 |
| `paper-1` on `error` | Destructive button text | 4.5:1 | 5.24 | 6.13 |
| `disclosure-ink` on `disclosure` | Disclosure band text | 4.5:1 | 5.57 | 8.15 |
| `ink-400` on `paper-0` | Control edges: fields, quiet buttons, choices | 3:1 | 3.40 | 3.29 |
| `ink-400` on `paper-1` | Control edges: fields, quiet buttons, choices | 3:1 | 3.55 | 3.05 |
| `ink-400` on `paper-2` | Control edges: fields, quiet buttons, choices | 3:1 | 3.11 | 3.47 |
| `action` on `paper-0` | Focus ring, current place | 3:1 | 7.38 | 6.40 |
| `action` on `paper-1` | Focus ring, current place | 3:1 | 7.70 | 5.93 |
| `action` on `paper-2` | Focus ring, current place | 3:1 | 6.75 | 6.75 |
| `evidence` on `paper-0` | Mark underline, note rule | 3:1 | 7.80 | 5.60 |
| `evidence` on `paper-1` | Mark underline, note rule | 3:1 | 8.15 | 5.19 |
| `ink-900` on `paper-2` | Selected choice edge, notice rule | 3:1 | 13.88 | 15.01 |

### Type

Three families, self-hosted from `src/fonts/`: Source Serif 4, Public Sans, IBM Plex Mono. No display
face: size does the work. Each size has one job; use the named utility (`text-meta`), never a pixel
size.

| Utility | Size / leading | Face | Job |
|---|---|---|---|
| `text-display` | 28/36 | Serif 400 | A study's name on a participant's page |
| `text-title` | 24/32, 600 | Sans | The heading of a place: "Interview 12" |
| `text-heading` | 17/28, 600 | Sans | A section within a place |
| `text-words` | 18/29, 19/31 from 768 px | Serif | A participant's answer |
| `text-prose` | 17/28 | Serif | Consent and thank-you text; a memo |
| `text-question` | 16/26, 500 | Sans, `ink-500` | The interviewer's question |
| `text-body` | 15/24 | Sans | The interface; the model's reading |
| `text-meta` | 13/20 | Sans | Facts, bylines, text buttons |
| `text-label` | 11/16, 600, 0.08em, capitals | Sans | A field's name |
| `text-coord` | 12/16 | Mono | A model identifier, a turn |

### Space and shape

- Page gutters 16 px, 32 px from 640 px, 48 px from 1024 px (`Page`). Nothing scrolls sideways at 375.
- Reading measure 34rem (`max-w-measure`) for documents. Registers and lists are tables of contents and
  take the full width.
- The margin is 18rem beside the measure from 1024 px. Below that, notes sit under the words they
  belong to, indented. The narrow screen is the designed case.
- Spacing on a 4 px grid; blocks of a document 28 px apart, the body leading.
- Targets 44 px tall below 768 px, 36 px from 768 px.
- Radius: 0 for structure, 2 to 4 px for controls. No pills.
- One shadow (`shadow-note`), for an open citation. No nested cards.

### Motion

- **Settle**: 180 ms, 4 px rise, ease-out, for something that appears in place (`animate-settle`).
- **The trace**: when a citation is followed, a 2 px wine rule draws down beside the turn in 400 ms
  (`Turn traced`).
- Reduced motion: both are instant.
- Nothing else moves. No springs, stagger, skeletons or spinners in place of content.

---

## The parts

All from `@/components/ui` (`import { StudyFrame, Mark } from '@/components/ui'`). Thirty parts in
five families, on ten atoms. Before drawing anything inline, find it here; if it is not here, it is
added here, small, and the place uses it. A place may compose parts (a sentence, a `Verbatim`, a
`Button`); it may not draw a new look.

| Part | Use it for | Not for |
|---|---|---|
| **Frame** | | |
| `StudyFrame` | Every place in a study: the five place links (they wrap at 375 px), the study's name and state, "You can read this project" for a reader, the place's `PageHeading`. `unsaved` for a new study not stored yet: the Protocol is its only place and the frame says "Not saved yet". `placeTitle()` gives the browser title. | Pages outside a study. |
| `PageHeading` | A page's one `h1`, focused when the page arrives, with the page's actions beside it. Studies, a project, Installation. | A section inside a page (an `h2` in `text-heading`). |
| `ResearcherScope`, `NightToggle` | Once, in the researcher layout. Night reaches only inside the scope; the toggle is a pressed button, "Night". | Any participant page. |
| `PaperFrame` | The participant's page inside a researcher's screen, always Paper, named for a screen reader. | Framing anything else: rules, not boxes. |
| `Section` | A section of a place: a region named by its `h2`, a rule above, actions beside the title, the participant's page as `aside`. `fold` for a section a person does not need on every visit: it says what it holds in one line and opens in place. | A page's title (`PageHeading`). |
| **Writing** | | |
| `BlockList`, `Block` | An ordered document a researcher composes. Chrome only: the number, the closed row as one button, the open row as a named group with its controls. The place owns the behaviour and the `data-focus` hooks. | A list of records (`Register`). |
| `Field` | A labelled control on a ruled sheet one step lighter than the page. `voice="words"` for text a participant will read: serif while edited; a textarea grows with its text. A `select` is as wide as its options. | Search (`SearchField`). |
| `Choice` | One of two to six short options (one to three words each), as segments, radio buttons underneath. | Options that need a sentence, or more than six (`ChoiceList`). |
| `ChoiceList` | One of many, or options that need a sentence: a vertical radio list, grouped, each option with a description. A model, a speech setting. | Two to six short options (`Choice`). |
| `SearchField` | A search the person submits: a search landmark, the field, Search, and what matched in words. It never picks one match. | Filtering a short list as you type. |
| `Gap` | Words that are missing: "No French text for this block". Researcher screens, including the participant's page in a `PaperFrame`; never a live participant page. | A whole empty place (`Empty`). |
| `ActionBar` | The bar at the bottom of a long document while there is something to save: one sentence of state (`status`, spoken as it changes), then the actions. After an action its `outcome` ("Saved as version 2.") takes focus (law 14). | A short page: its buttons sit after its last field. |
| **Reading** | | |
| `Transcript`, `Turn` | A conversation. Inside a `Transcript` each turn says its speaker to a screen reader (`speakerLabel` in the page's language); notes go in the margin, or below the words on a narrow screen. | Quoting a few words elsewhere (`Verbatim`). |
| `Mark` | A passage inside a turn: by a person (solid), suggested by the model (dotted), kept or changed by a person (solid), removed (no mark). | Emphasis of any other kind. |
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
| `Register`, `RegisterRow` | A list whose rows are links: "Interview 41 · 2 Dec 2026 · Complete". Everything else is inside the row's page. | Rows with buttons in them (`PersonLine`, `LinkLine`). |
| `Empty` | Nothing here yet, as one sentence and at most one action: "No participant link yet." Also a whole empty place, under its `PageHeading`. | Explaining the feature. |
| **Speaking up** | | |
| `Notice` | The one thing that stops the person, with what they can do about it. One per screen. `tone="error"` only when something failed; what is missing or in conflict is neutral. | Success ("Saved" is a sentence in place), or a second notice. |
| `ConfirmInPlace` | A consequential action asked where it was requested: the question, the consequence, two buttons. `triggerVariant="text"` inside a row, where it takes the row's width when open. After confirming, law 14: a sentence returned from `onConfirm` is said there and takes focus; otherwise focus returns to the trigger, or to its row if the action took the trigger away. | Anything reversible: just do it and offer Undo. |
| `Announcer`, `useAnnounce` | A place's one polite live region: wrap the place once; `useAnnounce()("Moved to position 2 of 6.")` speaks without moving focus. | What the person must see (a sentence in place). |
| `Disclosure` | What a participant is told about the interview itself, as a filled band that cannot be missed. | Researcher-only warnings (`Notice`). |

**Atoms**: `Button` (primary: the one thing the screen is for; quiet: the rest; text: inside a row;
destructive: the confirm of a `ConfirmInPlace`; a text action's words sit on the column's edge), `TextLink`
(where a heading or row leads, "All interviews", in the look of a text action), `Label`, `Rule`, `Coordinate`, `Verbatim`, `Time`
(a `<time>` in the reader's locale), `Icon` (Lucide, 16 to 18 px, for an action only, never decoration),
`ExternalLink`, `Page`, `Measure`. Words shared by places are in `words.ts`: `PLACES`, `ROLE_WORDS`,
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
- Wine only in `Mark`, `Citation` and `Turn`; ochre only in `Disclosure`.
- No success colour.
- No `framer-motion`.

Screens written before these laws are listed by name in `eslint.config.mjs` with the laws they break.
Removing an entry is the fix.

**Review enforces**:
1. Serif is someone writing for people; the model never speaks in serif.
2. A person's mark is never quieter than the model's. Every model mark says "Suggested" until a person
   stands behind it, and then names them.
3. One notice on a screen.
4. A number is shown only if the researcher acts on it or reports it.
5. What a person cannot do is absent. A disabled control means "not now" and looks quiet, not faded.
6. A role is shown by absence: a reader sees text where a writer sees controls.
7. Controls open on the active row only.
8. Each place has its own title and `h1`, and focus lands on it.
9. Mono only for machine facts.
10. Rules over boxes; one shadow; no nested cards.
11. Only say what is known.
12. A participant's page is Paper.
13. A label names a field in one to four words ("Unfinished interviews"). A question or a sentence is the section's intro, not a label in capitals.
14. After an action, focus lands on the sentence that says what happened, and that sentence is not also in a live region, so it is heard once. `ActionBar` (its `outcome`) and `ConfirmInPlace` (a sentence returned from `onConfirm`) do this; a place that says an outcome elsewhere moves focus to it the same way. When no sentence follows, focus returns to what was acted on, or to its row if that is gone.

## Keep and kill

**Keep**: every word of the honesty copy; fail-closed behaviour; the participant's live view without
coordinates or marks; the demo's accessibility engineering; the restraint.

**Kill**: tabs for places (they are links); chat bubbles and tails; avatars; "Thinking…" spinners; progress dots; decorative section
icons; widely tracked capitals; white pill buttons; dark by default or following the system; nested
grey cards; stray blue or purple; shimmer; 20 px fade-ups; confetti; skeletons; success green;
browser dialogs; counts nobody reports; disabled controls standing in for absent ones; genre words on
screen.
