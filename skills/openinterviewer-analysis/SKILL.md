---
name: openinterviewer-analysis
description: Analyze OpenInterviewer interviews and comparisons. Use to locate participant words, read or request a reading, mark and code passages, record decisions or memos, ask across transcripts, draft a follow-up or read Export v2.
---

# Work from the participant’s words

`oi.interviews.list({studyId})` gives each kept interview’s number and ID. Read the transcript by **number**; use the **ID** for its readings, passages and memos. A current transcript contains turns; an upgraded interview may carry the original v5 record. Search a phrase with `searchInterviews` and pass its `next` as `afterNumber`.

`listReadings` returns all generations, their states, passages and researcher decisions. To request a new reading, send the observed `expectedGeneration` and an `idempotencyKey`. A queued run is not a finished reading. A model quotation with no located span is still its quotation; do not turn it into a located passage.

Mark an exact span in a participant turn with `addPassage`: turns start at 1; offsets are UTF-16, start inclusive and end exclusive. Use a codebook code ID or null. `addCode` writes a new protocol revision. A passage decision can exclude it or set its code. A pattern decision can accept, edit or exclude the finding. Send the observed `expectedVersion` (0 for a first decision); null withdraws it. For a note rather than a correction, attach a memo to the study, interview, passage, code or pattern.

`requestCrossCase` compares selected interview IDs using their corrected passages. Read findings, supporting and challenging evidence and run states via `listCrossCaseReadings`. `draftFollowupStudy` uses a specific `crossCaseId` and `patternId` and returns a draft, not a published study.

For a new question about **whole transcripts**, use `askStudy`. Supply a stable request key; omit `interviewIds` for the whole study or name the exact selection. A selected interview whose transcript cannot be read stops the question with status `unreadable` and its interview numbers, before anything is charged; leave those interviews out and ask again. Otherwise inspect the returned answer’s status. If it is complete but `unsaved`, send the same `answer` and its `saveReceipt` to `saveAskReceipt`; that saves without another provider call. `listExplorations` and `getExploration` read the notebook.

Read Export v2 with `readStudyExport`: `manifest` is the archive’s real file list, counts and hashes; `protocol` takes an optional revision; `codebook` and `comparisons` are study-level. Page `readings` or `interview` with the returned snapshot and cursor. For Markdown, exhaust `nextOffset` with the same cursor before moving to `nextCursor`. On `changed`, restart the export rather than joining two snapshots. On `too-large`, download the study export from the workspace. A smaller Markdown slice does not reduce the size of the interview MCP must reassemble.

For a project-wide table, start with `oi.studies.list({projectId})` and read each study’s artifacts. Each snapshot covers one study; the workspace’s project ZIP is the single project-wide archive.
