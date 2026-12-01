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

`call_operation` and `execute` each have 25 seconds. A tool result is limited to 256 KiB of UTF-8 text, including the logs and stats that `execute` returns. An execution has 40 operation calls, including at most two paid operations, 25,000 steps and 32 KiB of logs. If a direct reply is too large, project the fields you need in `execute`, or pass cursors or smaller selections between executions. A timeout does not undo a write already sent. Use the same idempotency key and observed revision or generation when reconciling its outcome.
