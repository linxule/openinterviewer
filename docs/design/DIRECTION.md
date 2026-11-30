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
outline with nothing in it: a suggestion, missing words, a control that cannot act yet, "Open" in the
wordmark), **marked** (the study's marking ink: a passage, a memo's author, a name beside an interview).

## The colour rule

A study colour goes through one rule, in `src/components/ui/grounds.ts`; `docs/design/contrast.mjs` fails
if `globals.css` drifts from it, and a test runs 400 random colours through it.

1. **The ground.** Type on it is ink (`#111111`) or white, whichever reads better, at 4.5:1 or more. A
   colour where neither does is deepened along its own hue until white does (`groundFrom`).
2. **The marking ink.** The same hue (OKLCH) moved to relative luminance 0.285 (`markOf`). At that
   luminance every ink is 3.1:1 as a band on white (seen without colour vision), holds ink words at
   6.0:1, and is 6.2:1 against the Night sheet, so one ink serves both themes and the study's name in
   the dark.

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

| Study | Field | Type on it | Marking ink | Band on white | Words on the band | Band in Night |
|---|---|---|---|---|---|---|
| vermilion | `#F5532F` | 5.54 | `#FD5B37` | 3.12 | 6.05 | 6.23 |
| forest | `#0B6B45` | 6.56 | `#4FA178` | 3.13 | 6.03 | 6.20 |
| marigold | `#FFC61A` | 12.00 | `#B68C00` | 3.12 | 6.06 | 6.24 |
| cobalt | `#1F45E0` | 7.03 | `#608DFF` | 3.11 | 6.07 | 6.25 |
| pink | `#FF85B8` | 8.36 | `#E06A9D` | 3.13 | 6.04 | 6.22 |
| teal | `#006E6C` | 6.09 | `#489F9C` | 3.13 | 6.04 | 6.21 |
| orange | `#FF7A1A` | 7.24 | `#EC6C00` | 3.13 | 6.04 | 6.21 |
| violet | `#6A30D9` | 6.91 | `#997DFF` | 3.12 | 6.05 | 6.23 |
| mint | `#3DD68C` | 10.07 | `#00A766` | 3.13 | 6.04 | 6.22 |
| plum | `#641A52` | 11.59 | `#C877AF` | 3.13 | 6.04 | 6.21 |
| sky | `#4CC3F5` | 9.38 | `#109DCD` | 3.12 | 6.05 | 6.23 |
| lime | `#BFE030` | 12.52 | `#839C00` | 3.12 | 6.04 | 6.22 |

The tool's own values, Paper / Night: sheet `#FFFFFF` / `#0D0D0D`; ink `#111111` (18.9 / 17.8),
body `#2B2B2B`, facts `#595959` (7.0 / 7.7), "not now" edge `#757575` (4.6 / 4.7); a grey field to write
on `#EEEEEE` / `#262626`; error `#C8001E` / `#FF7A5C`, only ever words and a line (6.0 / 7.6). Outside
a study a mark is grey `#929292` (3.1 on white). The full table is `node docs/design/contrast.mjs`.

**Why the study's hue and not one ink of ours.** Both are rendered on the same marked interview in
`walks/synthesis/ink-choice-*.png`. One pink marker on a marigold, vermilion or orange study puts two
hues on every page and the reading fights the frame; with the study's hue, a study's pages are one
colour and a mark reads as that study's. The cost is real and stated: at 0.285 there is no bright
yellow, so marigold marks in mustard and lime in olive; the greens and the roses come close to each
other. That costs nothing on one page (only one study is on a page) and is what the rule buys.

## Paper, Night and the participant

- **Paper**: a study's page stands on its colour edge to edge; the place is a white sheet on it, and the
  colour stays at the head of the sheet as a bar. The Overview sets the name as a cover; the places
  where people read and write step it down to a running head, so nothing outshouts an answer.
- **Night**: a full-colour ground would undo Night, so the ground goes dark and the colour moves into the
  study's name, the current place, the bar, and the marks (6.2:1 on the dark sheet, every study).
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

Space, weight and scale separate; a flat field (the study's colour, the grey to write on, the notice's
ink) says "this is one thing"; nothing is rounded or casts a shadow. A line is drawn only where two
things would read as one: the line under a field, a 6 px bar beside what needs you (a mark's note, a
confirmation, the open block), the band over the `ActionBar`. Hairlines places still draw (`ink-200`,
`ink-300`) draw nothing inside a researcher's page.

A person's mark is a filled band of the marking ink under ink words, a 6 px bar of it beside the note,
the name. The model's suggestion is the same band's outline, dashed, black and empty, a dashed line
beside its note, "Suggested". They differ three ways at once (filled or empty, solid or dashed, colour or
none), so they are told apart without colour, in greyscale and in forced colours; a screen reader hears
"Marked by Ana Silva" or "Suggested passage". Keeping a suggestion fills it and moves no word.

## What was taken, and what was dropped

- **From field**: the study's colour as ground, the shelf of studies as bands, heavy serif names, flat
  fields and hard edges, the participant's page on the colour, surfaces (sheet, field, ink) over one set
  of tokens. Dropped: the tint (the study's colour mixed into the sheet), which made every row and field
  faintly coloured and competed with the marks; the dotted line as the model's mark.
- **From marker**: the three inks, selection as marking (`::selection` and the word picker's
  `mark-choosing` take the marker), `markedBy` and `MarkedName`, the wordmark, red as ink only, the grey
  field on an ink line as a control. Dropped: one pink marker for every study (see above).
- **From signal**: the volume; the notice as the opposite page set into this one (every `Notice` is the
  ink surface, what failed adds an error bar); a control that cannot act now loses its emphasis (its edge
  goes dashed, which also keeps it distinct on a study's colour, where every ink is one). Not taken:
  Literata and Atkinson Hyperlegible (a fourth family, and the identity is in the rule), bold as a
  mark, a loud place bar, no hue for failure.

## Where it is weakest

- Mustard and olive are the honest price of a marigold or lime study; whether a researcher who chose
  marigold accepts mustard marks is untested with a person.
- Dashes now say four things that share "not yet": a suggestion, missing words, a disabled control, the
  disclosure. A disabled Save beside a suggestion may look like kin.
- Nobody has read for an hour with 24 px answers beside a coloured frame. The white sheet is the bet.
- Checked in Chromium only. The open mark relies on an inline background laid across line breaks as
  one strip; Firefox and Safari were not run.
