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
