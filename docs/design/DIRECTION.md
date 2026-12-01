# Direction: their study, their reading

The look of OpenInterviewer 6.0. `SYSTEM.md` holds the philosophy, the parts and the laws; this page
holds the look. See it on a dev server at `/dev/system`, `/dev/overview?fixture=day10&as=owner`,
`/dev/protocol?fixture=day10&as=owner` and `/dev/interviews?fixture=marked&as=owner`.

## The idea

The tool is a vessel, so it has no colour of its own. Colour comes from two places, both the
researchers': the **study**, whose colour is the ground of its frame, so you know where you are before
you read a word; and the **reading**, because the page where people read and write is printed black on
white and the only colour on it is what a person did while reading, in that study's hue. The model
never gets colour: what it suggests is open, a mark not yet made.

Three inks on the sheet: **printed** (solid ink: what the tool says and holds), **open** (a dashed
mark with nothing filled behind it: the open mark around "Open" in the wordmark, a model suggestion's
dashed bottom rail and margin line, and the left dashed margin bar on missing words or synthetic
disclosures), **marked** (the study's marking ink: a passage, a memo's author, a name beside an
interview). Disabled controls drop their emphasis to quiet unboxed ink without dashes, so dashes belong
strictly to what is open or suggested.

## The colour rule

A study colour goes through one rule, in `src/components/ui/grounds.ts`; `docs/design/contrast.mjs` fails
if `globals.css` drifts from it, and a test runs 400 random colours through it.

1. **The ground (Paper).** Type on it is ink (`#111111`) or white, whichever reads better, at 4.5:1 or
   more. A colour where neither does is deepened along its own hue until white does (`groundFrom`).
2. **The marking ink.** The same hue (OKLCH) moved to relative luminance 0.285 (`markOf`). At that
   luminance every ink is 3.1:1 as a band on white (seen without colour vision), holds ink words at
   6.0:1, and is 6.2:1 against the Night sheet, so one ink serves both themes and the study's name in
   the dark.
3. **The nocturnal cloth (Night).** The same hue (OKLCH) with restrained chroma (`min(C * 0.42, 0.055)`)
   at relative luminance 0.0155 (`nightFieldOf`). Every study's frame and `/studies` shelf band stays
   unmistakably tinted in the dark without glare, holding its marking ink at 5.09–5.14:1 and light ink
   at 14.58–14.70:1 while framing the pure neutral `#0E0E0E` obsidian reading sheet.

So any colour a researcher picks passes by construction, not by a warning. Twelve colours ship, handed
out in an order that alternates light and deep round the spectrum.

**Where a study's colour comes from.** It is stored as `Protocol.ground`, one of the twelve names
(`src/lib/protocol/ground.ts`). A new study starts on `nextGround` of the project's other studies (a
project's first twelve studies get twelve colours), shown under its name in the Protocol place, where the
researcher can change it; a change is a new version, like a new name, because participants see it. A
study that holds none, every upgraded 5.x study among them, takes the colour its id gives it, with
nothing written. One function decides, `studyGround(studyId, protocol.ground)`, and every reply and page
asks it: the frame, the list of studies (`StudySummary.ground`), the participant's consent page (the
`offered` reply's `ground`) and interview (`SessionPage.ground`). Lint forbids calling `groundOf` anywhere
else. A stored name a later release no longer offers is read as none (`projectProtocol`).

| Study | Field | Type on it | Marking ink | Night cloth | Mark on Night cloth | Ink on Night cloth | Band on white | Words on the band | Band on Night |
|---|---|---|---|---|---|---|---|---|---|
| vermilion | `#F5532F` | 5.54 | `#FD5B37` | `#391810` | 5.13 | 14.68 | 3.12 | 6.05 | 6.18 |
| forest | `#0B6B45` | 6.56 | `#4FA178` | `#0A2719` | 5.09 | 14.62 | 3.13 | 6.03 | 6.16 |
| marigold | `#FFC61A` | 12.00 | `#B68C00` | `#2D2000` | 5.11 | 14.61 | 3.12 | 6.06 | 6.20 |
| cobalt | `#1F45E0` | 7.03 | `#608DFF` | `#15213C` | 5.14 | 14.65 | 3.11 | 6.07 | 6.21 |
| pink | `#FF85B8` | 8.36 | `#E06A9D` | `#371724` | 5.13 | 14.70 | 3.13 | 6.04 | 6.18 |
| teal | `#006E6C` | 6.09 | `#489F9C` | `#072625` | 5.11 | 14.67 | 3.13 | 6.04 | 6.17 |
| orange | `#FF7A1A` | 7.24 | `#EC6C00` | `#371A08` | 5.11 | 14.66 | 3.13 | 6.04 | 6.17 |
| violet | `#6A30D9` | 6.91 | `#997DFF` | `#231D3B` | 5.14 | 14.70 | 3.12 | 6.05 | 6.19 |
| mint | `#3DD68C` | 10.07 | `#00A766` | `#022815` | 5.10 | 14.63 | 3.13 | 6.04 | 6.18 |
| plum | `#641A52` | 11.59 | `#C877AF` | `#33192C` | 5.10 | 14.63 | 3.13 | 6.04 | 6.17 |
| sky | `#4CC3F5` | 9.38 | `#109DCD` | `#002534` | 5.12 | 14.66 | 3.12 | 6.05 | 6.18 |
| lime | `#BFE030` | 12.52 | `#839C00` | `#1E2502` | 5.09 | 14.58 | 3.12 | 6.04 | 6.18 |

The tool's own values, Paper / Night: sheet `#FFFFFF` / `#0E0E0E`; ink `#111111` / `#F5F5F5` (18.9 / 17.7),
body `#2B2B2B` / `#D4D4D4`, facts `#595959` / `#A6A6A6` (7.0 / 7.9), muted edge `#757575` / `#848484`
(4.6 / 5.2); a light flat field to write on `#F4F4F4` / `#1B1B1B`; notice surface `#111111` (inverted
on Paper) / `#1E1E1E` (elevated dark panel with a 6 px ink/error bar on Night, 15.3:1 text, never a
white glare); error `#C8001E` / `#FF7A5C`, only ever words and a line (6.0 / 7.5). Outside a study a
mark is grey `#929292` (3.1 on white). The full table is `node docs/design/contrast.mjs`.

**Why the study's hue and not one ink of ours.** Both are rendered on the same marked interview in
`walks/synthesis/ink-choice-*.png`. One pink marker on a marigold, vermilion or orange study puts two
hues on every page and the reading fights the frame; with the study's hue, a study's pages are one
colour and a mark reads as that study's. The cost is real and stated: at 0.285 there is no bright
yellow, so marigold marks in mustard and lime in olive; the greens and the roses come close to each
other. That costs nothing on one page (only one study is on a page) and is what the rule buys.

## Paper, Night and the participant

- **Paper**: a study's page stands on its colour edge to edge; the place is a white sheet on it, and the
  colour stays at the head of the sheet as a 4 px bar. The Overview sets the name as a cover; the places
  where people read and write step it down to a running head, and the place's own `h1` steps below the
  study's serif name (`text-place-heading`, 26 to 32 px), so nothing outshouts an answer.
- **Night**: a full-brightness ground would undo Night, so the frame shifts to the study's **nocturnal
  cloth** (`L = 0.0155`) wrapping a pure `#0E0E0E` obsidian reading sheet, while the study's name, active
  place rule, 4 px bar, 6 px shelf spine, and marks stay in the study's marking ink (>5.0:1 on cloth,
  6.2:1 on the dark sheet). Notices elevate to `#1E1E1E` with a 6 px ink/error left bar rather than
  inverting to a blinding white slab.
- **Scrolled away**: once the head leaves the window, the bar at the top carries the study's name and the
  place, in Paper and Night, on a phone and a desk (`StudyFrame`, `aria-hidden`: the `h1` and the
  title say it to a screen reader). Focus scrolls clear of it (`scroll-padding-top`).
- **A participant's page** is always Paper: the white sheet on a thin edge of the study's colour on a
  phone, wider on a desk, from the consent page to the thank-you. Before the study is known (loading, a
  link that no longer works) it is plain white. Calm is the brief; nothing else there carries colour.

## Type

The three vendored families at their heavy cuts (Source Serif 4, Public Sans, IBM Plex Mono; no new
file, no fetch). Serif is a person's words, and the study's name is the researcher's words, so a study's
name is set in heavy serif on its colour (`text-cover` 40 to 88 px, `text-shelf` 30 to 52, `text-running`
26 to 38). That name on its colour is the part of the letterforms that belongs to this project. The tool
speaks in heavy sans (`text-title` 32 to 44 px, 800; `text-heading` 24/30, 700).

From signal, the volume, in its gentler version: a participant's answer is the loudest text on the sheet
(`text-words` 20/30, 22/33 from 768 px, 24/36 from 1280), the interviewer's question small and exact
(`text-question` 15/24 in sans, `ink-500`), an answer 12 px under its question and 48 px under the
answer before. On the participant's own page the question is 17 and their words stay 20.

## Separation, and person against model

Space, weight and scale separate; nothing is rounded, casts a shadow, or wraps ordinary text in
wireframe boxes. Only the **primary button** is a solid slab; `quiet` and `destructive` actions are bold
underlined ink (error ink + alert sign for destructive), `Choice` is a shared baseline strip with a 3 px
active rule, active study navigation uses a 3 px bottom rule, and unfolded `Citation` notes sit beside a
6 px left bar directly on the sheet. A line is drawn only where two things would read as one: the 1 px
line under a field (2 px on focus), a 6 px bar beside what needs you (a mark's note, a confirmation, an
unfolded citation, the open block), the 4 px bar over `ActionBar`. Hairlines places still draw (`ink-200`,
`ink-300`) draw nothing inside a researcher's page.

A person's mark is a filled band of the marking ink under ink words, a 6 px bar of it beside the note,
and their name flush with the margin. The model's suggestion is unboxed: a crisp 2 px dashed bottom rail
cloned per line fragment (`box-decoration-break: clone`, zero bleed across lines), a dashed line beside
its note, and "Suggested". They differ three ways at once (filled band or open rail, solid or dashed,
colour or none), so they are told apart without colour, in greyscale and in forced colours; a screen
reader hears "Marked by Ana Silva" or "Suggested passage". Keeping a suggestion fills the exact same box
and moves no word.

## What was taken, and what was dropped

- **From field**: the study's colour as ground (bright cloth in Paper, nocturnal cloth in Night), the
  shelf of studies as bands (with a 6 px study-ink spine in Night), heavy serif names, flat fields and
  hard edges, the participant's page on the colour, surfaces (sheet, field, ink) over one set of tokens.
  Dropped: tinting the reading sheet itself, which competed with the marks; the dotted line as the
  model's mark.
- **From marker**: the three inks, selection as marking (`::selection` and the word picker's
  `mark-choosing` take the marker), `markedBy` and `MarkedName`, the pure-CSS `open-frame` wordmark,
  red as ink only, the light flat field on an ink line as a control. Dropped: one pink marker for every
  study (see above); 4-sided dashed cages around multi-line suggestions, missing text, and disclosures.
- **From signal**: the volume; the notice as an authoritative high-contrast band (inverted dark ink on
  Paper, elevated dark `#1E1E1E` with a 6 px left bar in Night so it never glares); a control that cannot
  act now drops its emphasis to quiet unboxed ink without dashes. Not taken: Literata and Atkinson
  Hyperlegible (a fourth family, and the identity is in the rule), bold as a mark, boxed secondary
  buttons, a loud place bar, no hue for failure.

## Where it is weakest

- Mustard and olive are the honest price of a marigold or lime study; whether a researcher who chose
  marigold accepts mustard marks is untested with a person.
- Nobody has read for an hour with 24 px answers beside a coloured frame. The white sheet (and obsidian
  sheet in Night) is the bet.
- Cross-browser checks for the CSS `mask-composite: intersect` / `-webkit-mask-composite: source-in`
  wordmark corners should be spot-checked in Safari and Firefox in addition to Chromium.
