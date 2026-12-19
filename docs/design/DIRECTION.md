# Direction: their study, their reading

The look of OpenInterviewer 6.0. `SYSTEM.md` holds the philosophy, the parts and the laws; this page
holds the look. See it on a dev server at `/dev/system`, `/dev/shell?fixture=three`,
`/dev/overview?fixture=day10&as=owner`, `/dev/interviews?fixture=marked&as=owner` and
`/dev/participant?screen=conversation&lang=en`.

## The idea

The tool is a vessel, so it has no colour of its own. Its one mark is the **open quote**: an interview
opens, and what follows belongs to the person who speaks. The quote stands before the tool's name, every
study's name and every participant's words, and it closes only on the page that thanks a participant
whose words were kept.

Colour belongs to people. Each study has a colour, and the colour is a **block**: the study's cover, its
tile on a shelf of studies, the column beside a participant's page. A block is how a person finds where
they are before they read a word. The page where people read and write is a white sheet, and the only
colour on it is what a person did while reading, in the study's own hue. The model never gets colour:
what it suggests is open, a mark not yet made.

Three inks on the sheet: **printed** (solid ink: what the tool says and holds), **open** (a dashed mark
with nothing filled behind it: a model suggestion's rail and margin line, the bar beside missing words
or a synthetic disclosure), **marked** (the study's marking ink: a passage, a memo's author, a name
beside an interview). A control that cannot act now drops its emphasis to quiet unboxed ink without
dashes, so dashes belong to what is open or suggested.

## A study's family of tones

A study colour goes through one rule, in `src/components/ui/grounds.ts`. Every tone is the study's hue
(OKLCH) moved to a fixed luminance, so a study's tones are one family and every pairing passes by
construction, whatever colour a researcher picks. `docs/design/contrast.mjs` fails if `globals.css`
drifts from the rule, and a test runs 400 random colours through it.

1. **The field.** The colour itself, for blocks a person finds their way by. Type on it is ink
   (`#111111`) or white, whichever reads better, at 4.5:1 or more; a colour where neither does is
   deepened along its own hue until white does (`groundFrom`).
2. **The wash.** The hue pale and calm, at luminance 0.86 with chroma held to `min(C * 0.4, 0.06)`
   (`washOf`), for blocks people read and write on: the answer a participant is writing, the bar of
   what is unsaved, a study's state on its Overview, its archive in Files, a marked passage. Ink words
   read on it at 16:1.
3. **The marking ink.** The hue at luminance 0.285 (`markOf`): 3.1:1 as a rule on white, ink words on
   it at 6.0:1, 6.2:1 on the Night sheet, so one ink serves both themes and the study's name in the dark.
4. **The deep tone.** The hue near black, at luminance 0.055 or darker (`deepOf`): the quote on a light
   field and on the wash. The quote on any field is `quoteOn`: the deep tone on a light field, the wash
   (lightened as far as the field needs) on a dark one, 4.5:1 either way.
5. **The nocturnal cloth.** The hue at luminance 0.0155 with chroma held to `min(C * 0.42, 0.055)`
   (`nightFieldOf`): every block in Night, holding its marking ink above 5:1 and light ink above 14:1.

The surface a block is, not the block, chooses the tones: `Ground` with `tone="field"`, `"wash"` or
`"ink"` (the tool's own dark block) sets `data-surface`, and each surface sets the ink, the quote
(`--quote`), the mark's rule (`--evidence`) and its wash (`--evidence-wash`) that read on it. The
marking ink is 2.7:1 on a wash, so a mark on a wash block is ruled in the deep tone. In forced colours
every fill is dropped, so every block keeps a 1 px `CanvasText` edge. A block inside a study's frame or
a participant's page takes that study's colour; it names a colour only where no study surrounds it (a
shelf, the landing page). On a participant's sheet a block can `bleed` to both of the sheet's sides
while its words keep the measure: the sheet clips its own sides, so the colour stops at them. Twelve colours ship, handed out
in an order that alternates light and deep round the spectrum.

**Where a study's colour comes from.** It is stored as `Protocol.ground`, one of the twelve names
(`src/lib/protocol/ground.ts`). A new study starts on `nextGround` of the project's other studies (a
project's first twelve studies get twelve colours), shown under its name in the Protocol place, where the
researcher can change it; a change is a new version, like a new name, because participants see it. A
study that holds none, every upgraded 5.x study among them, takes the colour its id gives it, with
nothing written. One function decides, `studyGround(studyId, protocol.ground)`, and every reply and page
asks it: the frame, the list of studies (`StudySummary.ground`), the participant's consent page (the
`offered` reply's `ground`) and interview (`SessionPage.ground`). Lint forbids calling `groundOf` anywhere
else. A stored name a later release no longer offers is read as none (`projectProtocol`).

| Study | Field | Type on it (4.5) | Marking ink | Night cloth | Mark on Night cloth (4.5) | Ink on Night cloth (4.5) | Band on white (3) | Words on the band (4.5) | Band on Night (3) |
|---|---|---|---|---|---|---|---|---|---|
| `vermilion` | `#F5532F` | 5.54 | `#FD5B37` | `#391810` | 5.13 | 14.68 | 3.12 | 6.05 | 6.18 |
| `forest` | `#0B6B45` | 6.56 | `#4FA178` | `#0A2719` | 5.09 | 14.62 | 3.13 | 6.03 | 6.16 |
| `marigold` | `#FFC61A` | 12.00 | `#B68C00` | `#2D2000` | 5.11 | 14.61 | 3.12 | 6.06 | 6.20 |
| `cobalt` | `#1F45E0` | 7.03 | `#608DFF` | `#15213C` | 5.14 | 14.65 | 3.11 | 6.07 | 6.21 |
| `pink` | `#FF85B8` | 8.36 | `#E06A9D` | `#371724` | 5.13 | 14.70 | 3.13 | 6.04 | 6.18 |
| `teal` | `#006E6C` | 6.09 | `#489F9C` | `#072625` | 5.11 | 14.67 | 3.13 | 6.04 | 6.17 |
| `orange` | `#FF7A1A` | 7.24 | `#EC6C00` | `#371A08` | 5.11 | 14.66 | 3.13 | 6.04 | 6.17 |
| `violet` | `#6A30D9` | 6.91 | `#997DFF` | `#231D3B` | 5.14 | 14.70 | 3.12 | 6.05 | 6.19 |
| `mint` | `#3DD68C` | 10.07 | `#00A766` | `#022815` | 5.10 | 14.63 | 3.13 | 6.04 | 6.18 |
| `plum` | `#641A52` | 11.59 | `#C877AF` | `#33192C` | 5.10 | 14.63 | 3.13 | 6.04 | 6.17 |
| `sky` | `#4CC3F5` | 9.38 | `#109DCD` | `#002534` | 5.12 | 14.66 | 3.12 | 6.05 | 6.18 |
| `lime` | `#BFE030` | 12.52 | `#839C00` | `#1E2502` | 5.09 | 14.58 | 3.12 | 6.04 | 6.18 |

| Study | Wash | Deep | Quote on the field (4.5) | Ink on the wash (4.5) | Deep on the wash (4.5) |
|---|---|---|---|---|---|
| `vermilion` | `#FFEBE5` | `#4C0800` | 4.59 | 16.43 | 13.61 |
| `forest` | `#D7F7E4` | `#0E4D32` | 5.72 | 16.47 | 8.61 |
| `marigold` | `#FFEEC6` | `#554000` | 6.30 | 16.45 | 8.63 |
| `cobalt` | `#E8EFFF` | `#213C8E` | 6.10 | 16.38 | 8.67 |
| `pink` | `#FFEAF1` | `#712247` | 4.60 | 16.45 | 9.05 |
| `teal` | `#D5F6F4` | `#034B49` | 5.31 | 16.47 | 8.70 |
| `orange` | `#FFEBE0` | `#5E2600` | 4.59 | 16.38 | 10.39 |
| `violet` | `#EFEDFF` | `#49328A` | 6.00 | 16.39 | 8.65 |
| `mint` | `#CCFADD` | `#004E2C` | 5.27 | 16.44 | 8.60 |
| `plum` | `#FFE9F7` | `#653056` | 10.08 | 16.41 | 8.65 |
| `sky` | `#DAF3FF` | `#004862` | 4.96 | 16.41 | 8.67 |
| `lime` | `#E8F4C8` | `#3B4800` | 6.59 | 16.37 | 8.62 |

The tool's own values, Paper / Night: sheet `#FFFFFF` / `#0E0E0E`; ink `#111111` / `#F5F5F5` (18.9 / 17.7),
body `#2B2B2B` / `#D4D4D4`, facts `#595959` / `#A6A6A6` (7.0 / 7.9), muted edge `#757575` / `#848484`
(4.6 / 5.2); a light flat field to write on `#F4F4F4` / `#1B1B1B`; the ink block and notice `#111111`
(inverted on Paper) / `#1E1E1E` (an elevated dark panel on Night, never a white glare); error `#C8001E` /
`#FF7A5C`, only ever words and a bar (6.0 / 7.5). Outside a study a mark is grey `#929292` and a wash is
the light field. The full table is `node docs/design/contrast.mjs`.

**Why the study's hue and not one ink of ours.** One marker on a marigold, vermilion or orange study puts
two hues on every page and the reading fights the frame; with the study's hue, a study's pages are one
colour and a mark reads as that study's. The cost is real and stated: at 0.285 there is no bright
yellow, so marigold marks in mustard and lime in olive; the greens and the roses come close to each
other. That costs nothing on one page (only one study is on a page) and is what the rule buys.

## The quote

The quote is drawn, not set: Source Serif 4's opening quote at weight 800, its outline trimmed to the
ink and cut from the surface's `--quote` as a mask (`QuoteMark`), so every space around it is exact and
it is no image. Inline it stands on the baseline and is as tall as the capitals beside it (0.723 em in
Public Sans, 0.67 em in Source Serif 4); hung, it sits in the margin before a study's name from 1280 px,
where the margin holds it (inline below that); alone, it
heads a block, as tall as the block's font size, 1.3 times as wide as it is tall. Before a
participant's words found in the record, in a transcript, a passage or a citation, it hangs as a glyph
in the margin (`Turn`, `Verbatim hang`, `Citation`), in the study's marking ink; those words never carry
typed quotation marks. The tool's own quote, in the wordmark, is ink. The favicon is the quote, white
on ink (`src/app/mark.svg`, imported by the root layout so it is served from `/_next/static/`, which Cloudflare Access leaves public). A quotation the model claims but the transcript does not hold keeps typed
quotation marks, in sans: it is a claim, not someone's words.

## Blocks and the sheet

- **A study's pages**: the study frame is a block of the field, edge to edge, holding the project, the
  study's name with its quote hung in the margin, its state and the five places; the current place is
  underlined where the block meets the white sheet. The Overview sets the name as a cover; the places
  where people read and write step it down to a running head, so nothing outshouts an answer. Once the
  head has scrolled away, a band at the top of the window carries the study's name and the place
  (`aria-hidden`: the `h1` and the title say it to a screen reader).
- **A shelf of studies**: each study a tile of its field, quote at the head and name at the foot, two to a
  row from 768 px, set 6 px apart so the colours read as one shelf (`Shelf`, `StudyRow`).
- **A participant's page** is always Paper: a band of the study's field with its quote at the head of the
  page on a phone; from 1024 px a column the height of the page carrying the quote and the study's name
  at its head, the same tile the researcher finds the study by. The name scrolls with the page, so all of
  it can be read, and a name past 48 characters steps down to the shelf's size. The answer being written is on the wash. The quote closes on the
  thank-you page when the participant's words were kept. Before the study is known (loading, a link that
  no longer works) the page is plain white.
- **Night**: a full-brightness field would undo Night, so every block becomes the study's nocturnal cloth;
  the study's name, its quote, the current place and marks are in the marking ink, on an obsidian
  `#0E0E0E` sheet. The notice becomes an elevated `#1E1E1E` panel.

## Type

The three vendored families (Source Serif 4, Public Sans, IBM Plex Mono; no new file, no fetch). Serif
is a person's words, and the study's name is the researcher's words, so a study's name is set in serif
on its colour (`text-cover`, `text-shelf`, `text-running`, weight 500). The tool speaks in sans
(`text-title`, `text-heading`, weight 700); a label is small bold sans, not capitals.

From signal, the volume, in its gentler version: a participant's answer is the loudest text on the sheet
(`text-words` 20/30, 22/33 from 768 px, 24/36 from 1280), the interviewer's question small and exact
(`text-question` 15/24 in sans, `ink-500`), an answer 12 px under its question and 48 px under the
answer before. On the participant's own page the question is 17 and their words stay 20.

## Separation, and person against model

Blocks, space, weight and scale separate. Nothing is rounded, casts a shadow, or wraps ordinary text in
a box, and no line only divides: a border with no colour of its own draws nothing. A line
is drawn only to say a state: the rule under the current place or option, a 6 px bar beside what
needs you (a mark's note, a confirmation, an unfolded citation, a link just made), a dashed bar beside
what is open (a suggestion's note, missing words, a disclosure), the error ink on a field's baseline rule or beside a
notice that failed, and the 2 px `ink-400` rule under a control (which turns full ink and thickens inward to 3 px on focus, or to error ink when invalid): a light flat field alone is 1.1:1
against the page, and a field must read as one at 3:1 (WCAG 1.4.11). Only the **primary button**
is a solid slab; `quiet` and `destructive` actions are bold underlined ink.

A person's mark is a heavy rule of the marking ink under the passage, over the study's wash (its
nocturnal cloth in Night), a 6 px bar of the ink beside the note, and their name under the marker. The
model's suggestion is unboxed: a 2 px dashed rail where the rule will be, cloned per line fragment, a
dashed line beside its note, and "Suggested". They differ three ways at once (wash and solid rule or no
fill and a dashed rail, solid or dashed bar, colour or none), so they are told apart without colour, in
greyscale and in forced colours; a screen reader hears "Marked by Ana Silva" or "Suggested passage".
Keeping a suggestion fills the exact same box and moves no word.

## What was taken, and what was dropped

- **From the Imperial identity (Pentagram, 2024)**, as a lesson, not a look: one letterform as the whole
  mark (their serifed I, our quote), colour as families of tones rather than single swatches, and the
  bold colour as a block for wayfinding rather than a solid behind reading. Dropped: their blue, their
  type, and the colour as a sub-brand badge.
- **From the 6.0 passes**: the study's colour as ground, flat fields and hard edges, surfaces over one set
  of tokens, heavy serif names, the three inks, selection as marking, red as ink only. Dropped: hairlines
  and rules between things, the 4 px bar over the save bar, the shelf spine, the wordmark's dashed frame,
  labels in capitals, the solid marker fill.

## Where it is weakest

- Mustard and olive are the honest price of a marigold or lime study; whether a researcher who chose
  marigold accepts mustard marks is untested with a person.
- Nobody has read for an hour with 24 px answers beside a coloured column. The white sheet is the bet.
- The wash of a marked passage is pale by design; the rule under it carries the mark. Whether a
  passage reads as marked at a glance on a low-quality screen is untested.
- The quote is a CSS mask; Chromium is checked, Safari and Firefox should be spot-checked.
