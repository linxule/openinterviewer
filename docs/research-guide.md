# Research guide

This guide walks through running a study in OpenInterviewer 6.0, from signing in to reading transcripts and exporting your files. It assumes OpenInterviewer is already installed on your Cloudflare account; if not, start with the [install guide](install.md).

The sections follow the order of a study:

1. [Sign in, projects and roles](#sign-in-projects-and-roles)
2. [Create a study and edit its protocol](#create-a-study-and-edit-its-protocol)
3. [Write consent text and participant pages](#write-consent-text-and-participant-pages)
4. [Shape the interview guide and instructions](#shape-the-interview-guide-and-instructions)
5. [Choose models, reasoning, languages and voice](#choose-models-reasoning-languages-and-voice)
6. [Try your draft before saving](#try-your-draft-before-saving)
7. [Save versions and work with teammates](#save-versions-and-work-with-teammates)
8. [Share participant links and manage collection](#share-participant-links-and-manage-collection)
9. [Read interviews, mark passages and request readings](#read-interviews-mark-passages-and-request-readings)
10. [Compare interviews, ask questions and write memos](#compare-interviews-ask-questions-and-write-memos)
11. [Download your files and delete a study](#download-your-files-and-delete-a-study)

Reference sections follow: [what happens to participants' data](#what-happens-to-participants-data), [facts for your methods section](#facts-for-your-methods-section), [languages](#offer-the-interview-in-other-languages), [voice input](#let-participants-speak-their-answers), [AI request limits](#limits-on-the-ai-requests-you-start), [the sample study](#load-the-sample-study), and [question-craft instructions](#the-interviewers-built-in-instructions).

## Sign in, projects and roles

Open your installation's web address and sign in through Cloudflare Access with your email address. On your first visit, set the display name that appears beside versions, codes, passages and memos you create.

Every study belongs to a project. The **Studies** page lists studies under their project, and selecting the project's name opens the project page with its studies, **People** and **Download project**:

- **Installation owners** can open **Installation** (`/installation`) to see readiness in plain words, load or clear the sample study, manage installation owners, create projects, and copy a study into a project.
- **Project roles** are **Owner**, **Can edit** and **Can read**:
  - **Owner** can edit studies, invite or remove members, change roles, transfer ownership, rename or delete an empty project, and delete a study.
  - **Can edit** can create and edit studies, manage links and collection, mark passages, add codes and memos, run readings and comparisons, and download all files.
  - **Can read** sees "You can read this project" in the study header, can read every place, transcript, reading, comparison and memo, and can download all study and project files. Write controls and new paid AI actions are absent.
- Inviting a teammate adds their email and role and shows the address to send them; OpenInterviewer does not send invitation email. Removing a member refuses their next request while keeping their name on work they already authored.

The shell header also includes a **Paper** / **Night** choice for researcher screens. Participant pages always appear on paper.

## Create a study and edit its protocol

Inside a project, select **New study** to open a study in **Protocol**. Every study has five places in its header:

- **Overview** (`/studies/<id>`): collection status, active interview counts, participant links, recent interviews and the study memo.
- **Protocol** (`/studies/<id>/protocol`): the study's consent page, interview guide, interviewer instructions, thank-you page, codebook, settings and version history.
- **Interviews** (`/studies/<id>/interviews`): permanent numbered interviews (`Interview 1`, `Interview 2`, …), search by number, participant reference or words, and individual interview pages.
- **Analysis** (`/studies/<id>/analysis`): codebook, marked passages across interviews, the code-by-interview matrix, cross-interview comparisons and **Ask**.
- **Files** (`/studies/<id>/files`): full study and project downloads, individual open-format tables, rendered consent pages for every version and language, and (for the project owner) **Delete study**.

You can save a study protocol before your installation holds an API key for its chosen provider. While a provider key is missing, **"Try it"** and participant sessions for that provider are unavailable, and opening a participant link tells the participant that the study is not available yet.

## Write consent text and participant pages

In **Protocol**, the consent page and thank-you page are ordered blocks of clauses that you edit directly, move with keyboard-accessible row controls, or remove. Use **Paste your consent text** to split pasted text into one block per paragraph in source order without rewording.

Beside the consent and thank-you blocks sits the live participant page preview, rendered by the same component participants see in each of the study's languages:

- New studies start with editable clauses stating the study purpose, that an AI interviewer conducts the conversation and AI services chosen by the researcher process responses, and how to reach the researcher.
- When voice input or a setting has a matching disclosure clause, **Protocol** offers **Add this sentence** once rather than inserting hidden text at run time.
- There is no fixed time estimate added by the app. Include your own duration in a consent clause if you want participants to see one.
- Your installation's Cloudflare AI Gateway may process requests at any location, including outside the European Union, regardless of the Durable Object storage jurisdiction chosen at install. The consent page names no provider, model or location unless your clauses state them.

## Shape the interview guide and instructions

Under **Interview guide** and **Interviewer instructions** in **Protocol**:

- **Interview guide** holds ordered items:
  - **Opening** and **Question** items asked once and marked covered when asked or already explained;
  - **Aspect** items (`aspect` — inquiry territories to explore in natural conversational order across follow-up turns until the participant's answers address them, moving directly to closing on the final aspect without an extra turn);
  - **Profile** fields to gather (placed wherever you want them in the flow);
  - **Closing** items asked before the farewell.
  **Paste your interview guide** splits pasted lines in source order without rewording.
- **Interviewer instructions** holds one or more plain-text blocks sent as the stable prefix of every interviewer turn. New studies start with one short default block:

  > Ask one short question at a time and let the participant do the talking. Ask the question directly, or bridge a shift in thread with a few of their own words: do not thank them after each answer, praise or judge ("great point", "interesting"), sum up what they said, or announce the next question. Stay with a topic while there is more to learn; when an answer is general, ask about one specific time. Use their words. Follow feelings, frustrations, or tensions that bear on the study rather than mundane surface details in the same answer; when they mention something relevant in passing, come back to it in their words once the current topic is done. Leave off-topic personal grief, health, or private hardship alone unless they raise it again. Follow the guide, but do not ask about something they have already explained. If they decline, move on. If they want to finish, finish.

- **Add instructions** lets you insert starting templates into your draft — such as planned probes, structured order, reflecting back, closing summary, debrief, support information, neutral stance, concrete incidents, plain language, `In-depth discovery`, `Prototype observation`, `Workshop or sprint debrief`, or the 5.x `QUESTION CRAFT` block — which you can then edit freely.
- **Prototype or stimulus** lets you pair an interactive artifact with the interview: upload a single-file HTML prototype (up to 1 MiB, rendered in a sandboxed `srcdoc` frame with an in-memory storage polyfill) or provide an external cross-origin `https:` URL, along with a short title and optional participant task. For HTML prototypes, you can also enable **Observe prototype interactions** (`observeInteractions`) to record static button clicks, route/dialog changes, and 25-second pauses as milestones without recording values typed into form fields (using only static words present in the prototype's HTML). Participants can also select **Point to part of the prototype** to highlight an element and share a privacy-redacted single-turn visual snapshot (form fields redacted as `[field]`, non-static text masked) sent once with their next answer and never stored. When enabled, **Protocol** offers **Add this sentence** for the stimulus consent disclosure and the interaction-observation disclosure. Participants see the prototype beside the interview at desktop widths (or switch between **Prototype** and **Interview** on narrow screens without resetting the prototype), and bounded milestone events posted via `window.openinterviewer.milestone(...)` or automatic observation are recorded per turn for the interviewer and exported in `interviews.jsonl`.

## Choose models, reasoning, languages and voice

In **Settings** inside **Protocol**:

- **Models** can be chosen for `interview`, `reading`, `crossCase` and `explore` (follow-up study drafts use `crossCase`) across Google Gemini (`Gemini 4 Neon` / `gemini-4-neon` by default on new studies), Anthropic Claude, OpenAI and OpenRouter (including custom `provider/model` IDs on OpenRouter). Every request goes through your installation's Cloudflare AI Gateway. A saved study keeps its chosen model IDs even if later releases update the suggested list.
- **Interviewer reasoning** sets **Low (default)** or **Medium** for conversation turns. Readings and comparisons always run at medium.
- **Unfinished interviews** sets whether sessions that end without concluding (`lapsed`, `ended-by-researcher`, `link-revoked`) are set to `keep` (marked **Unfinished**) or `discard`. A participant who selects **Finish** is always treated as complete and kept; a participant who selects **Leave and delete** always deletes their turns immediately.
- **Study colour** previews the study's accent ground live in the frame before you save.

## Try your draft before saving

Select **Try it** in **Protocol** to run a practice interview against your current unsaved draft. Practice turns use the draft's conversation model and count toward [researcher AI request limits](#limits-on-the-ai-requests-you-start), without saving a version or creating an interview record in **Interviews**.

## Save versions and work with teammates

Selecting **Save** writes a new immutable **version** (version 1, version 2, and so on) attributed to you, and confirms: "Anyone opening the participant link now will see version N." Working drafts stay isolated in the browser per person, study and starting version.

If a collaborator saved a new version while you were editing from the same starting version, **Protocol** keeps your draft and shows what their saved version says beside what your draft says where they differ. Choose **Use saved version** or **Save my draft as the next version**; nothing is silently merged.

## Share participant links and manage collection

On **Overview**, create named participant links with an optional expiry chosen per link. Copy a new link's address when it is shown; only its hash is stored, so the full address cannot be shown again.

### What participants experience

1. Opening `/p/<code>` offers the study's language selector (when multilingual) and the current version's consent page, bound to that version.
2. Selecting the consent button opens the interview and generates the opening turn.
3. Each sent answer is stored on the server before the provider is called and marked **Saved** as soon as the store records it (up to 20,000 characters per answer, with a 120,000-character transcript budget).
4. Reopening the same link in the same browser while the session is open (up to 24 hours idle or 7 days from consent) offers **Continue** or **Start a new one**. On a shared lab computer, create one link per participant so the next person does not see **Continue** on the previous browser session.
5. **Finish** is available from the first turn and requires no extra save screen. **Leave and delete** deletes the session's turns immediately.
6. When an interview is kept, the ending screen displays the thank-you page and an 8-character reference (`shortInterviewId`) that the participant can quote if they write to you later.

### Live edits, pausing, ending active sessions and revoking links

| Action | Not yet started | On the consent page | Interview in progress |
| --- | --- | --- | --- |
| Save a new version | Gets the new version | Keeps the offered version | Continues on its version |
| Pause new interviews | Sees study is not taking new participants | Refused at consent | Continues and can finish |
| End all interviews now | — | — | Ends immediately as `ended-by-researcher`, kept or deleted per its version's rule |
| Revoke a link | Sees link no longer works | Refused at consent | Sessions from that link end as `link-revoked`, per their version's rule |
| Link expires | Sees link has expired | Refused at consent | Continues and can finish |

## Read interviews, mark passages and request readings

**Interviews** lists kept interviews by their permanent study number (`Interview 1`, `Interview 2`, …), end or conducted date, and origin or ending (**Complete**, **Participant chose Finish**, **Time limit reached**, **Ended from the study page**, **Link revoked**, **Imported** for human-conducted transcripts, or `Ending unknown` for 5.x records). Deleting `Interview 3` removes its turns, passages, readings and memos and leaves `Interview 4` numbered `4`. Search accepts an interview number, a participant's 8-character reference (showing all matches if more than one shares those 8 characters), or words in the transcript.

Project owners and editors can select **Import transcript** in **Interviews** (or import in batch via `/mcp` `oi.interviews.importBatch` or `scripts/transcribe-import.mjs`) to add interviews conducted in person, on a call, or in the field:

- Upload one or many `.vtt`, `.srt`, `.md`, `.txt`, `.docx` (Word paragraphs and speaker tables), `.json`, or `.jsonl` files at once, or paste speaker-labeled text directly (up to 20,000 characters per turn and 400,000 characters per transcript). Each turn keeps recording start offsets (`offsetMs` from WebVTT or SubRip cues, Otter headers, timed Word paragraphs or tables, or diarized and WhisperX JSON).
- In the browser importer, selecting 2 or more files opens batch mode: review each file, map speakers once across the batch, pick the interview language, and optionally choose **Get a reading after importing**. If one file fails mid-batch, earlier files stay saved while remaining files stay ready to retry with their original idempotency keys.
- To process one or many local audio files, transcript files (including `.docx`, `.md`, and `.txt`), or folders from your computer, run `node scripts/transcribe-import.mjs <path...>`. It diarizes audio with your own Google Gemini (`GEMINI_API_KEY`) or OpenAI (`OPENAI_API_KEY`, up to 25 MB) key, previews speakers with `--dry-run`, writes diarized JSON files with `--out <file.json>` or `--out-dir <dir>`, pushes batches over `/mcp` (`--import`) with your personal Cloudflare Access JWT (`OI_ACCESS_TOKEN`, `--token-stdin`, or `--use-cloudflared`), and optionally queues initial readings (`--request-reading`). Standard speaker role labels (`Interviewer`, `Participant`, `访谈者`, `受访者`, and equivalents) resolve automatically; opaque labels require `--map` or `--auto-map`. Local BYOK audio calls go straight to the provider from your computer (Gemini deletes the uploaded file in `finally`), never through the Worker or AI Gateway.
- Over `/mcp`, coding agents can send raw `.vtt`, `.srt`, `.md`, `.txt`, `.json`, or `.jsonl` text, base64-encoded `.docx` Word paragraphs and speaker tables (`docxBase64`), or structured turns through `oi.interviews.importBatch` (up to 50 interviews per call within the 2 MiB body limit), validating every item before writing and replaying safely by `idempotencyKey`.
- Imported interviews share sequential numbering, search, passage marking, model readings, cross-interview comparisons, **Ask**, memos, and Export v2 alongside AI-conducted interviews, while recording who imported them and when (`Imported by <name>`) without claiming a protocol version, consent page, or interviewer model.

Inside an interview:

- **Recording offsets and local audio playback**: when an imported transcript carries recording offsets, each turn stacks its offset (`14:32` or `1:04:32`) in monospace below `t. <n>`. Select **Attach local audio** to play the audio file directly inside your browser (it stays strictly in browser memory and clears on reload) and click any turn's offset to seek and play from that turn.
- **Mark passages without waiting for AI**: every participant answer has a keyboard- and screen-reader-accessible **Mark a passage** action (selecting text with a pointer is a shortcut to the same action). Choose exact character offsets, apply a code from the codebook or add a new code (`addCode` writes a codebook-only version), and attach memos.
- **Model readings across models**: complete interviews automatically queue a first reading, and **Get a new reading** adds a new reading generation using the study's `reading` model — or select **Choose the model** to contrast another provider or model on a single reading without changing the study's `reading` model. Switch generations with **Reading shown**; once an interview has two completed readings, **Compared with <model>** shows passages **Both marked** (listing each reading's code when they differ) and **Only <model>**. Each reading produces a summary and suggested passages with exact character offsets (or marks a quote "Not found in the transcript" without underlining it). You can exclude or recode any passage; human passages and researcher-kept suggestions stay on the interview across reading generations and are never sent into single-interview reading prompts.
- When a provider call was interrupted after starting, the run settles as needing recovery so you never pay twice automatically; starting a new reading makes an explicit new request.

## Compare interviews, ask questions and write memos

In **Analysis**:

- **Reading-model lens (`Readings shown`)**: once two models have read interviews in the study, **Readings shown** lets you pin the passages list, the **code-by-interview matrix**, and new comparisons to one reading model (showing how many interviews each model has read and marking unread interviews `No reading` in the matrix). Passages a researcher marked or kept from any reading remain visible under every lens.
- **Codebook and passages** show every code (with who added it), marked passages across interviews, who corrected or excluded a passage, and the computed **code-by-interview matrix** that makes no model call.
- **Comparisons** (`cross-case` runs) analyze selected interviews using the effective passages of the selected reading (or the study's latest reading) plus kept suggestions and each human-marked passage once. You can choose a contrasting **Comparison model**, divide interviews with **Compare groups** (**Origin**: Conducted here vs Imported; **Version**: Before/From a chosen version; or **Participant link** when 2–8 links exist), inspect per-group counts on every finding, and start **Start a follow-up study** beside each finding. Every comparison records its exact input snapshot in `run_sources`, its `readingModel` and `groups`, and if a source interview is later deleted, its words leave `run_sources` and the comparison notes how many interviews were deleted after it ran.
- **Ask** answers free-form questions directly over up to 100 selected transcripts with located citations (including recording offsets on timed imported turns, e.g. `Interview 44 · turn 2 · 14:32`) and optional **Compare groups** segmentation, keeping saved answers in the study notebook.
- **Memos** can be written on the study (**Overview**), an interview, a passage, a code or a comparison finding; authors can edit or delete their own memos.

## Download your files and delete a study

Open the study's **Files** place (`/studies/<id>/files`), or select **Download project** on the project page. Every member with **Owner**, **Can edit** or **Can read** access can download every format:

| Download | Endpoint / Place | Contents |
| --- | --- | --- |
| **Download study archive (.zip)** | **Files** (`/api/export/studies/<id>?format=zip`) | Full study package in open formats with `manifest.json` |
| **Transcripts (.md)** | **Files** (`?format=transcripts`) | Combined plain-fact Markdown transcripts with turn numbers and metadata |
| **Interviews (.csv)** | **Files** (`?format=interviews-csv`) | One row per interview: number, reference, version, ending, language, consent facts, turn/passage/reading counts |
| **Turns (.csv)** | **Files** (`?format=turns-csv`) | One row per turn across all interviews, with 1-based position, speaker, `recording_offset_ms`, text and turn execution provenance |
| **Readings (.csv)** | **Files** (`?format=readings-csv`) | One row per 6.0 model reading, with requested/served model, release and summary |
| **Passages (.csv)** | **Files** (`?format=passages-csv`) | One row per human or model passage, with span offsets, `effective_status`, `effective_code_id` / `effective_code_label`, and author/decision attribution |
| **Codes (.csv)** | **Files** (`?format=codes-csv`) | Current codebook and model-proposed codes with definitions, creator names and active counts |
| **Memos (.csv)** | **Files** (`?format=memos-csv`) | Every study, interview, passage, code and finding memo with target and author name |
| **Study record (.json)** & **Interviews (.jsonl)** | **Files** (`?format=json`, `?format=jsonl`) | Structured study versions/comparisons/memos JSON, and one self-contained JSON record per interview line |
| **Consent pages (.md)** | **Files** (`?format=consent&version=<v>&language=<lang>`) | Exact rendered participant consent page for each protocol version and language (**View** on paper in **Files** or **Download**) |
| **Download project (.zip / .md)** | **Files** or Project page (`/api/export/projects/<id>?format=zip\|transcripts`) | Every study in the project streamed into one archive with `project-manifest.json` or one combined Markdown document |

Each study archive `.zip` contains `README.md` (plain-fact data dictionary), `study.json` (versions, protocols, comparisons, memos, plus `legacyV5Aggregate` and `explorations` when present), `consent/version-<v>-<lang>.md` for every version's rendered consent pages, `instructions/version-<v>.md` for every version's interviewer instructions, `stimulus/<id>.html` for any HTML prototypes referenced by saved versions, `transcripts.md`, `interviews.jsonl` (including `imported`, `turns[].offsetMs`, `stimulusEvents`, and `legacyV5` when present), `interviews.csv` (including `imported_*` and `v5_*` columns), `turns.csv` (including original `speaker` labels and `recording_offset_ms` on imported turns), `readings.csv`, `passages.csv`, `codes.csv`, `memos.csv`, and `manifest.json` written last with SHA-256 digests and row counts.

Export v2 has **no 500-interview or 1,000-interview cap**: interviews stream in pages from a snapshot digest, and if the study changes while an export is streaming, the stream aborts before writing `manifest.json` or the completion footer so a partial or mixed download never looks complete. CSV cells beginning with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` against spreadsheet formula execution; `interviews.jsonl` and `study.json` carry the raw strings.

### Delete a study

In **Files**, only the project **Owner** sees **Delete study**. Selecting **Delete study** opens one inline confirmation stating how many interviews will be removed; selecting **Delete study** again permanently deletes the study and its interviews, turns, readings, comparisons, passages, memos and links from the installation. It cannot remove files already downloaded, operator backups or requests already sent to an AI provider.

## What happens to participants' data

- Interview text and analysis inputs go to the AI provider chosen for the study task, through your installation's own Cloudflare AI Gateway configured with no logs and no cache.
- OpenInterviewer sets zero-retention flags where providers support them (OpenAI and Gemini requests ask not to be stored; OpenRouter requests restrict routing to providers that do not retain data). Each provider's own terms govern its processing.
- Studies, turns, readings, passages and memos are stored in your Cloudflare account's Durable Object under the jurisdiction chosen at install (`eu`, `fedramp` or `none`). That jurisdiction governs Durable Object storage, not where Cloudflare Workers, Cloudflare AI Gateway or AI providers process requests in transit.
- Every 6.0 interviewer turn and every reading or comparison records the provider, the requested model, the served model reported by the provider (`null` when unreported) and any OpenRouter upstream `routedProvider`.
- Voice input, when enabled, is handled as described in [let participants speak their answers](#let-participants-speak-their-answers).

## Facts for your methods section

Where each methods fact lives in the Export v2 study archive:

| Fact | `interviews.csv` / `turns.csv` / `readings.csv` / `passages.csv` | `interviews.jsonl` / `study.json` |
| --- | --- | --- |
| Protocol version and rendered consent page | `interviews.csv`: `version`, `language` | `consent/version-<v>-<lang>.md` and `study.json`: `versions` |
| Interviewer instructions in force | `interviews.csv`: `version` | `instructions/version-<v>.md` and `study.json`: `versions[].protocol.instructions` |
| Conversation model & turn provenance (6.0) | `interviews.csv`: `requested_provider`, `requested_model`, `conversation_reasoning`, `served_models`; `turns.csv`: `served_model`, `routed_provider`, `release` | `interviews.jsonl`: `models`, `turns[].execution` |
| Provenance & synthesis recorded on 5.x interviews | `interviews.csv`: `requested_provider`, `requested_model`, `v5_consent_hash`, `v5_provider_commitment`, `v5_consent_transport`, `v5_analysis_status`, `v5_analysis_provider`, `v5_analysis_model` | `interviews.jsonl`: `legacyV5` |
| Provenance recorded on imported human transcripts | `interviews.csv`: `format` (`imported`), `ending_label` (`imported`), `imported_at_utc`, `imported_by_id`, `imported_by_name`, `conducted_at_utc`, `source_label`; `turns.csv`: `speaker`, `recording_offset_ms` | `interviews.jsonl`: `imported`, `turns[].speaker`, `turns[].offsetMs` |
| Prototype stimuli & observed milestone events | — | `stimulus/<id>.html` (hashed in `manifest.json`), `study.json`: `versions[].protocol.stimulus`, and `interviews.jsonl`: `stimulusEvents` |
| Reading model provenance (6.0) | `readings.csv`: `requested_provider`, `requested_model`, `served_model`, `routed_provider`, `release` | `interviews.jsonl`: `readings[].requestedModel`, `readings[].execution` |
| Human and model passages & researcher decisions | `passages.csv`: `source`, `effective_status`, `effective_code_id`, `effective_code_label`, `added_by_name`, `decision_by_name` | `interviews.jsonl`: `passages`, `decisions` |
| Cross-interview comparisons & source pins | — | `study.json`: `comparisons` (`sources`, `requestedModel`, `readingModel`, `groups`, `execution`, `completedAt`) |

## Offer the interview in other languages

Studies can offer English, Simplified Chinese, French, Japanese, Korean and Spanish:

- With multiple languages enabled in **Protocol**, participants pick their language before reading the consent page, and the consent page, interview UI, interviewer turns and thank-you page all use that language.
- Every study language requires complete consent and thank-you text in **Protocol** before a version can be saved; missing translations are highlighted directly beside the preview.
- Readings and comparisons write their summaries in `protocol.reading.language` while keeping quotations in the participant's language.
- Participant UI translations were drafted and reviewed with AI models and are not certified human translations; see the [translation review record](translations/REVIEW-2026-10.md).

## Let participants speak their answers and hear questions

**Voice input** lets participants speak an answer into their reply box, where they can read and edit the text before sending:

| Option | Who turns speech into text | Where it works |
| --- | --- | --- |
| **Off** (default) | Nobody: participants type | Everywhere |
| **Cloudflare turns speech into text** (`installation`) | Cloudflare Workers AI in your account (never AI Gateway); clips up to 1 minute are transcribed once and never stored by OpenInterviewer | Current phone and desktop browsers |
| **The study's AI provider turns speech into text** (`provider`) | Your configured Gemini (`gemini-3.5-transcribe`) or OpenAI (`gpt-transcribe`) key through Cloudflare AI Gateway; clips up to 1 minute are transcribed once and never stored | Current phone and desktop browsers |
| **On the participant's computer (desktop Chrome only)** (`device`) | Local browser recognition (`processLocally = true`) after an ~60 MB language pack download; never falls back to a remote service | Desktop Chrome only |
| **The participant's browser turns speech into text** (`browser`) | Google in Chrome, Apple in Safari, under their terms | Chrome and Safari (not Firefox) |

Installation and provider transcription admit up to 40 clips per participant session per hour and 5,000 per study per day.

**Spoken interviewer questions** (`interviewerVoice`) lets participants hear each new question spoken aloud as it arrives, with **Hear it again** and **Mute** / **Unmute** controls (speech stops immediately when the participant types or opens the microphone):

| Option | How questions are spoken | Where it works |
| --- | --- | --- |
| **Off: text only** (default) | Text only | Everywhere |
| **Spoken aloud by an AI voice service** (`provider`) | Synthesized on demand for stored interviewer turns (`gemini-3.8-flash-lite-tts` WAV or `gpt-audio-1.5` MP3) through Cloudflare AI Gateway and never stored | Current phone and desktop browsers |
| **Spoken aloud by the participant's browser** (`device`) | Local browser `SpeechSynthesis` using only voices installed on the device (`localService = true`); offers no speech controls when the browser has none | Browsers with an installed local voice for the language |

When `interviewerVoice` is `provider`, **Protocol** offers a matching one-click consent sentence stating that questions may be spoken aloud by an AI service and that generated audio is not stored.

## Limits on the AI requests you start

OpenInterviewer bounds researcher-initiated AI calls across the installation so an accidental loop cannot run up an unbounded provider bill:

| Request | Per session | Per installation |
| --- | --- | --- |
| Practice / preview greeting | 10 per 10 minutes | 200 per day |
| Practice / preview turn | 60 per hour | 1,000 per day |
| Practice / preview voice clip | 40 per hour | 300 per day |
| Practice / preview analysis | 10 per hour | 100 per day |
| Comparison / aggregate run | 20 per hour | 100 per day |
| Ask / Explore question | 20 per hour | 100 per day |
| Follow-up study draft | 20 per hour | 100 per day |
| Request reading / Run analysis | 100 per hour | 500 per day |

At a limit, the request is refused with HTTP 429 before contacting the provider. Participant interview turns have separate per-session and per-study budgets and never consume the researcher budget.

## Load the sample study

Installation owners can load or clear the synthetic sample study from **Installation** (`/installation`) without making any AI provider calls, or use **Copy study** to start a new study from an existing study's protocol without copying interviews or links.

## The interviewer's built-in instructions

New 6.0 studies start with the short editable block shown in [shape the interview guide and instructions](#shape-the-interview-guide-and-instructions). Studies upgraded from 5.x — and any 6.0 study where you insert the question-craft template in **Add instructions** — include the full `QUESTION CRAFT` block below verbatim, which you can quote in a methods appendix or edit in **Protocol**:

```
QUESTION CRAFT:
- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a profile field that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarise or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the profile fields listed.
```
