---
name: openinterviewer-codemode
description: Compose OpenInterviewer MCP operations in JavaScript. Use search to discover schemas and aliases, then execute to page through interviews, join readings with memos, or return a small table instead of whole transcripts.
---

# Search first, return the part you need

`search({query:"interview",writes:false})` returns operation signatures, minimum roles, schemas, examples and shared `$defs`. `call_operation` is enough for one operation. In `execute`, pass changing IDs and text in `args`. Every namespace alias calls the same operation as `oi.call(name, input)`.

For example, send this JavaScript body with `args: {studyId, cursor}` (omit cursor for page one). It returns a working table and a continuation, not a notebook full of transcripts:

```js
const page = await oi.interviews.list({ studyId: args.studyId, cursor: args.cursor });
if (page.status !== "interviews") return page;
const rows = [];
for (const interview of page.interviews) {
  rows.push({ number: interview.number, interviewId: interview.id, completedAt: interview.completedAt });
}
return { rows, nextCursor: page.nextCursor ?? null };
```

Pass a selection of the returned IDs to a second program to see what the researcher and the reading have already recorded:

```js
const rows = [];
for (const interviewId of args.interviewIds) {
  const reading = await oi.readings.list({ interviewId });
  const notes = await oi.memos.list({ studyId: args.studyId, target: { kind: "interview", interviewId } });
  if (reading.status !== "readings" || notes.status !== "memos") return { interviewId, reading: reading.status, notes: notes.status };
  rows.push({ interviewId, passages: reading.passages.length, notes: notes.memos.map(m => m.text) });
}
return rows;
```

Supply plain JavaScript, not TypeScript. Use `await` for operations and `Promise.all` or `Promise.allSettled` for groups. Available building blocks include arrays, objects, strings, JSON, Math, Map and Set. Regular expressions support character classes and fixed repeats, but not backreferences, lookaround, repeated groups or alternation inside groups. There is no network, environment or module loader. `console.log`, `warn` and `error` go into the returned logs.

Each JSON-RPC request body to `/mcp` may be up to `2 MiB` (2,097,152 bytes, including the JSON envelope and string escaping); leave headroom below that cap when wrapping a `1 MiB` HTML document or a transcript batch. To import field or meeting transcripts (`.vtt`, `.srt`, `.md`, `.txt`, `.json`, `.jsonl`, or `.docx`), call `importInterviews` (`oi.interviews.importBatch`, `paid: false`, up to 50 items per call) with raw `text` or standard base64-encoded `docxBase64` (for `.docx` paragraphs and 2/3-column Word speaker tables directly within `/mcp`’s `2 MiB` JSON-RPC body cap without external conversion tools) and optional `speakerMapping` rather than rewriting verbatim transcript text into turn JSON inside model output or sandbox JavaScript. A tool result is limited to 256 KiB of UTF-8 text (`MAX_RESULT_BYTES = 262_144`), including the logs and stats that `execute` returns. `execute` has 25 seconds, and `call_operation` has 25 seconds except `call_operation("tryStudy", ...)`, which allows up to the 60-second interview deadline (`INTERVIEW_DEADLINE_MS`). A JSON-RPC batch still shares one request-level wall deadline (25s, or 60s when the batch contains a direct `tryStudy`), so a 16-message batch cannot multiply wall time by 16. An execution has 40 operation calls, including at most two paid operations (`maxPaidCalls: 2`), 25,000 steps and 32 KiB of logs. When queuing more than 2 readings (for example after `importInterviews`), send JSON-RPC batches of `call_operation("requestReading", ...)` (up to 16 per `/mcp` POST) outside `execute` rather than hitting `maxPaidCalls: 2`. If a direct reply is too large, project the fields you need in `execute`, or pass cursors or smaller selections between executions. A timeout does not undo a write already sent. Use the same idempotency key and observed revision or generation when reconciling its outcome.

## Outer-agent pilot rehearsal with `tryStudy`

Rehearse a draft interviewer turn by turn from your outer agent with `call_operation("tryStudy", input)` (`oi.studies.try` in catalog aliases), one MCP call per model turn, rather than looping inside `execute`:

- Why outside `execute`: `execute` caps paid calls at `maxPaidCalls: 2` and its whole script at 25 seconds, and guest `oi` calls inside it inherit that 25-second budget. A multi-turn pilot needs many paid interviewer turns, and a single provider turn may legitimately take up to 60 seconds. A direct `call_operation("tryStudy", ...)` gets the `INTERVIEW_DEADLINE_MS` (60,000 ms) budget and aborts its in-flight provider request at its deadline.
- Input: `{ studyId?, protocol, language, turns, minutesSinceStart, stimulusEvents?, stimulusImage? }`. For an existing study pass its `studyId` (you need edit/`write` or `owner` role on its project); omit `studyId` (or pass an unsaved study ID) for a brand-new draft when you can edit at least one project. `protocol` must pass `validateProtocol`, `language` must be one of `protocol.languages`, `minutesSinceStart` is 0..10080 minutes, and `turns` is at most 400 `{ role: 'participant', text }` or `{ role: 'interviewer', text, covered, revisit, profile }` items within `MODEL_INPUT_CHARS` rendered length. `stimulusEvents` are optional and only forwarded when `protocol.stimulus` is set. `stimulusImage` is an optional ephemeral snapshot `{ mediaType: 'image/png' | 'image/jpeg' | 'image/webp', data: string }` (`<= 256 KiB` decoded, magic-byte checked, single-turn visual context, stored nowhere).
- Keep the loop in your agent: start with `turns: []` for the opening (charged to your budget as `greeting`); after each `{ status: "reply", reply, execution }`, append `{ role: "interviewer", text: reply.text, covered: reply.covered, revisit: reply.revisit, profile: reply.profile }` to your local `turns`, simulate or feed the participant’s next message as `{ role: "participant", text }` on the following turn, and advance `minutesSinceStart`. Non-empty `turns` charge as `interview`. Handle `limited` (`retryAfterSeconds`), `held`, `timeout` and `failed` without blind retries.
- Nothing is persisted: `tryStudy` runs the exact interviewer turn builder on the draft protocol and returns `reply` and `execution`, storing nowhere. It never inserts practice rows into `interviews` (or sessions/turns), never increments interview counts, and never changes study revisions or participant links. Save protocol changes you want kept with `saveRevision` and its `idempotencyKey`.
