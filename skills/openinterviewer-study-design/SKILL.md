---
name: openinterviewer-study-design
description: Compose, revise and open an OpenInterviewer study. Use for the interview guide, manner and probes, consent in each language, reading instructions, revision conflicts and participant links.
---

# From research question to participant link

Use `search` to inspect `readStudy` and `saveRevision`. On an existing study, start with `current.protocol` and `study.revision`. Keep the researcher’s words and the fields they did not ask to change. To see the complete shape for a new protocol, inspect the input schema, including the referenced definitions.

- Put the inquiry in `researchQuestion`. Put what the interviewer should ask or explore in the ordered `guide`: `opening`, `question`, `aspect` and `closing` items have an ID, text and optional probes in a `probes` array. Use `question` items for prompts asked in turn and `aspect` items for inquiry territories explored in natural conversational order across follow-up turns until addressed. A `profile` item instead has a `field`. Keep stable IDs when revising existing items.
- Put manner, pacing and how to pursue an answer in ordered `instructions` blocks. The reading has its own focus, language and codebook. Each of `interview`, `reading`, `crossCase` and `explore` takes a provider and a concrete model.
- The first study language is the default. Write the consent label, each block, accept button and thank-you text for the study’s languages. Choose the requested voice mode and unfinished-interview setting. In the workspace, **Try it** uses the unsaved draft and does not create an interview.
- Save the whole protocol with `studyId`, `expectedRevision` and a stable `idempotencyKey`. For a new study also supply `projectId` and use `expectedRevision: 0`. On `stale`, compare the returned current revision with the requested edits rather than overwriting someone else’s work.
- `oi.links.create({studyId, label, expiresAt: null})` returns a full participant URL. `oi.studies.setCollecting` opens or pauses collection; it does not save a new version. Existing links keep working across revisions, and an open session stays on the revision its participant accepted.

## Iterate on an HTML prototype and rehearse outside the browser

To push an HTML prototype iteration into **version N+1**, upload the document first, then save the protocol that references it. HTML prototypes live outside the protocol JSON size cap, and `protocol.stimulus.source` references them by content hash:

1. `oi.stimuli.put({ studyId, html })` (`putStudyStimulus`, `action: 'collect'`, storage-only `paid: false`) stores a non-empty HTML string up to `1 MiB` UTF-8 bytes, comfortably inside `/mcp`’s `2 MiB` request body limit (no NUL bytes or lone surrogates; optional `stimulusId` must match `[A-Za-z0-9_-]{1,200}` and the store returns the canonical ID). It returns `{ status: 'stored', stimulusId, sha256, byteLength }`; identical HTML on the same study deduplicates to the existing `stimulusId`. The study must already exist (`saveRevision` with `expectedRevision: 0` and `projectId` first for a brand-new study).
2. Set the protocol’s `stimulus` to `{ title, task, source: { kind: 'html', stimulusId, sha256 } }` using the returned `stimulusId` and `sha256`, and save the whole protocol with `saveRevision({ studyId, protocol, expectedRevision: N, idempotencyKey })`. That writes version `N+1`; later participants enter on `N+1` while open sessions stay on the revision they consented under.
3. To revise an existing prototype, read its current HTML back with `oi.stimuli.read({ studyId, stimulusId, offset, limit? })` (`readStudyStimulus`): it returns UTF-16 slices (`totalChars` is UTF-16 length) sized to stay under the `256 KiB` result limit even for 3-byte characters and JSON escapes. Concatenate `html` from `offset: 0` following `nextOffset` until `null` (slices never split an emoji surrogate pair), edit, `oi.stimuli.put` the new HTML, and `saveRevision` with the current `expectedRevision` for version `N+1`. Do not pass an uploaded-but-unreferenced `stimulusId` to `readStudyExport` `artifact: 'stimulus'`: export artifacts only expose stimuli referenced by a saved revision.

For a rehearsal from an external agent rather than the workspace **Try it** screen, call `call_operation("tryStudy", { studyId?, protocol, language, turns, minutesSinceStart, stimulusEvents? })` one turn at a time in the outer loop (see the Code Mode skill for why the loop stays outside `execute`). Run it after an `oi.stimuli.put` + `saveRevision` draft iteration or before publishing, and never persist synthetic practice answers as interviews.
