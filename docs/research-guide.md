# Research guide

This guide explains how to run a study in OpenInterviewer, from creating a study to coding transcripts and exporting open-format files. If you have not installed OpenInterviewer on your Cloudflare account yet, start with the [install guide](install.md).

Follow the sections in the order of a study:

- [sign in, projects, and roles](#sign-in-projects-and-roles)
- [create a study and navigate its 6 places](#create-a-study-and-navigate-its-6-places)
- [design the interview protocol](#design-the-interview-protocol)
- [write your consent text](#write-your-consent-text)
- [rehearse and save protocol versions](#rehearse-and-save-protocol-versions)
- [share participant links and manage collection](#share-participant-links-and-manage-collection)
- [import, read, and batch-read interviews](#import-read-and-batch-read-interviews)
- [design the analysis protocol and test a reading](#design-the-analysis-protocol-and-test-a-reading)
- [compare interviews, ask questions, and write memos](#compare-interviews-ask-questions-and-write-memos)
- [download your files and delete a study](#download-your-files-and-delete-a-study)

Reference sections cover [what happens to participants' data](#what-happens-to-participants-data), [facts for your methods section](#facts-for-your-methods-section), [offering the interview in other languages](#offer-the-interview-in-other-languages), [letting participants speak their answers](#let-participants-speak-their-answers), [limits on the AI requests you start](#limits-on-the-ai-requests-you-start), [loading the sample study](#load-the-sample-study), and [the interviewer's built-in instructions](#the-interviewers-built-in-instructions).

## Sign in, projects, and roles

Open your installation's web address and sign in through Cloudflare Access with your email address. On your first visit, set the display name that appears beside versions, codes, passages, and memos you write.

Every study belongs to a project. The Studies page groups studies under each project, and selecting a project opens its studies, people, and project downloads:

- installation owners can open Installation (`/installation`) to check readiness, load or clear the sample study, manage installation owners, create projects, and copy a study
- Owner members can edit studies, invite or remove members, change roles, transfer ownership, rename or delete an empty project, and delete a study
- Can edit members can create and edit studies, manage links and collection, import transcripts, mark passages, add codes and memos, run readings and comparisons, and download all files
- Can read members see "You can read this project" in the study header, can read every place and record, and can download all files, while edit controls and paid AI actions remain absent

When you add a teammate, OpenInterviewer records their email and role and shows you the web address to send them. It does not send invitation email. Removing a member blocks their next request while keeping their name on work they already authored.

The researcher header includes a Paper and Night theme switch. Participant pages always appear on paper.

## Create a study and navigate its 6 places

Inside a project, select New study to open a short setup page. Enter the study name, choose the project (when you can edit 2 or more projects), pick a study color, and add an optional research question. Then select one of the 3 starting actions to create version 1 and open that place at once:

- Design interview protocol (the default Enter action) opens Interview protocol (`/studies/<id>/interview-protocol`) to compose your guide and live AI interviewer settings
- Import transcripts opens Interviews (`/studies/<id>/interviews?import=1`) with the transcript importer ready for offline `.docx`, `.vtt`, `.srt`, `.md`, `.txt`, `.json`, or `.jsonl` files
- Design analysis protocol opens Analysis protocol (`/studies/<id>/analysis-protocol`) to set reading focus, codes, and analysis models and thinking levels

New studies start paused with zero participant links so nothing accepts live participants until you open collection.

Every study header links to 6 places:

- Overview (`/studies/<id>`) for study framing, collection status, participant links, one-click links into `#guide`, `#interviewer`, `#codebook`, `#models`, and `/interviews?import=1`, separate unread and failed reading counts, and study memos
- Interview protocol (`/studies/<id>/interview-protocol`) for the interview guide, prototype stimulus, live AI interviewer model and thinking level, consent and thank-you pages, voice options, and standalone interview protocol Markdown download
- Interviews (`/studies/<id>/interviews`) for numbered interviews, transcript import, separate ready, running, unread, and failed reading counts, batch reading requests, search, and individual transcript pages
- Analysis protocol (`/studies/<id>/analysis-protocol`) for reading focus, output language, direct codebook authoring, shared or per-task analysis models and thinking levels, single-interview test readings, and standalone analysis protocol Markdown download
- Analysis (`/studies/<id>/analysis`) for cross-interview comparisons, whole-transcript questions, marked passages across interviews, and the code-by-interview matrix
- Files (`/studies/<id>/files`) for the full study ZIP archive, standalone interview and analysis protocol Markdown downloads, CSV and JSON exports, deduplicated consent pages, and study deletion

You can edit study framing (name, color, research question, description, and topic areas) directly on Overview. You can also save protocols and any model or official thinking level before your installation holds an API key for the chosen provider; participant links and rehearsals wait until that provider key is ready.

## Design the interview protocol

Interview protocol lays out 5 progressive stages on one continuous sheet. Only one stage is open at a time, and every field inside an open stage is directly editable in place without nested Change or Done buttons. Pressing Escape settles the active stage while marking unsaved edits as Changed, and selecting Save writes the new version and collapses open stages automatically. You can open any stage in one click or jump directly by `#guide`, `#stimulus`, `#interviewer`, `#consent`, or `#voice`:

- Stage 1 (Interview guide) holds directly editable openings, questions, aspects, background fields, closings, and planned probes, with one-click block buttons that insert new questions before any closing block, a live protocol preview beside the editor, and a bulk paste option that splits lines in source order without rewording
- Stage 2 (Prototype or stimulus) pairs an uploaded single-file HTML prototype (up to 1 MiB in an isolated `srcdoc` sandbox) or an external `https:` address with the interview, including optional HTML interaction milestones (`observeInteractions`) and privacy-redacted single-turn participant pointing snapshots
- Stage 3 (Live AI interviewer) configures directly editable interviewer instruction blocks, the conversation model and official API thinking level (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`, defaulting to `low`), and an inline rehearsal trigger
- Stage 4 (Participant consent and ending) manages one-click translation additions, directly editable page labels, accept buttons, consent clauses, the thank-you page, and optional researcher contact details beside live participant page previews on paper
- Stage 5 (Voice and unfinished interviews) sets participant voice input, spoken interviewer questions, and whether unfinished sessions (`lapsed`, `ended-by-researcher`, or `link-revoked`) are kept or discarded

When you open Interview protocol or Analysis protocol in a live workspace, OpenInterviewer queries each configured provider's `/models` endpoint through your Cloudflare AI Gateway (cached for 15 minutes) to populate available models and their supported thinking levels. When a provider is unconfigured or offline, the selector falls back to each provider SDK's supported thinking levels and still accepts any custom model identifier.

Select Download protocol (.md) in the Interview protocol header at any time to download `<study>-interview-protocol.md` for an ethics submission or methods appendix. If your study only holds imported human transcripts and uses default live settings, the exported interview protocol omits unused live AI interviewer sections automatically.

## Write your consent text

In Stage 4 of Interview protocol, you compose the consent page and thank-you page from ordered blocks. You can edit blocks in place, reorder or remove them with keyboard-accessible controls, or paste paragraphs in bulk without rewording.

The live preview beside the editor renders the exact component participants read in each study language:

- new studies start with editable clauses covering study purpose, AI interviewing and processing, data contact, and voluntary participation
- when you turn on voice input, spoken questions, a prototype stimulus, or HTML interaction observation, the stage offers a matching one-click consent sentence instead of injecting hidden text at run time
- OpenInterviewer adds no time estimate of its own, so include expected duration in a clause if participants need it
- Cloudflare AI Gateway may process requests in any region, including outside the European Union, regardless of Durable Object storage jurisdiction; write location or provider details in your clauses when your ethics approval requires them

## Rehearse and save protocol versions

Select Try interview (or Try it) in Interview protocol to rehearse your unsaved draft in the browser. Practice turns use the draft's interviewer model and count toward [limits on the AI requests you start](#limits-on-the-ai-requests-you-start), without saving a version or adding an interview to Interviews.

Selecting Save writes a new immutable version attributed to you. Working drafts stay isolated in browser tab storage by person, study, starting version, and place (`interview-protocol` versus `analysis-protocol`).

Study framing on Overview, Interview protocol, and Analysis protocol save their own protocol slices independently. A teammate adding codes or saving Analysis protocol will not block or conflict with your edits in Interview protocol. If a teammate edits the same slice while you are working, OpenInterviewer keeps your draft, highlights word-level differences against the saved version, and lets you choose the saved version or save your draft as the next version.

## Share participant links and manage collection

On Overview, create named participant links with an optional expiry date, and open collection when you are ready to receive live interviews. Copy each new link address when it appears; OpenInterviewer stores only its hash and never displays the address again.

1. When a participant opens `/p/<code>`, they choose a language (if the study offers more than one) and read the consent page bound to the current study version.
2. When they accept consent, the server starts their session on that version and generates the opening question.
3. When they send an answer, the server saves the turn (up to 20,000 characters per answer and 120,000 characters per transcript) before calling the AI provider.
4. If they reopen the same link in the same browser while the session remains active (up to 24 hours idle or 7 days from consent), they can continue or start a new interview. On a shared lab computer, create one link per participant.
5. Participants can select Finish from the first turn to keep their answers, or select Leave and delete to erase their turns at once.
6. Kept interviews end on the thank-you page and show an 8-character reference (`shortInterviewId`) the participant can quote if they contact you.

| Action | Not yet started | On the consent page | Interview in progress |
| --- | --- | --- | --- |
| Save a new version | Gets the new version | Keeps the offered version | Continues on its version |
| Pause new interviews | Sees study is paused | Refused at consent | Continues and can finish |
| End all interviews now | No effect | No effect | Ends at once as `ended-by-researcher`, kept or deleted by its version rule |
| Revoke a link | Sees link no longer works | Refused at consent | Ends at once as `link-revoked`, kept or deleted by its version rule |
| Link expires | Sees link has expired | Refused at consent | Continues and can finish |

## Import, read, and batch-read interviews

Interviews lists every kept interview by its permanent number (`Interview 1`, `Interview 2`, and so on), date, ending or origin, source note, and reading status (`Reading ready`, `Reading running`, `Reading failed`, or `No reading yet`). Deleting an interview removes its turns, passages, readings, and memos without renumbering later interviews. Search matches interview numbers, 8-character participant references, or words spoken in any turn.

Owners and editors can add human-conducted or field transcripts in 3 ways:

- select Import transcript in Interviews (or arrive directly from New study with `?import=1`) to upload one or many `.vtt`, `.srt`, `.md`, `.txt`, `.docx`, `.json`, or `.jsonl` files, map speakers once across the batch, keep recording offsets (`offsetMs`), and import with or without an immediate reading
- run `node scripts/transcribe-import.mjs <path...>` on your computer to diarize local audio or convert transcript folders with your own Google Gemini or OpenAI key, push batches over `/mcp` (`--import`), and optionally queue readings (`--request-reading`)
- call `oi.interviews.importBatch` over `/mcp` from Claude Code or Codex (up to 50 interviews per request within 2 MiB)

When one or more interviews in Interviews have `No reading yet`, owners and editors see `Get readings for N unread interviews` (`Get reading for 1 unread interview` for a single interview) above the list alongside separate counts of ready, running, unread, and failed readings. Failed or interrupted readings are reported separately as `failed` rather than lumped into `unread`, so batch reading requests run only on unread interviews. Selecting the batch action requests readings one by one using the study's reading model and thinking level, shows live progress (`Requesting k of N…`), updates each row to `Reading running`, and stops cleanly if the installation reaches an AI request limit.

Inside an individual interview page, you can:

- attach a local audio recording in browser memory (never uploaded) on timed imported transcripts and click any turn's monospace timestamp below `t. <n>` to seek and play from that turn
- mark passages on any participant turn by keyboard or pointer selection, apply a codebook code or create a new code, and write memos
- request a new reading with the study's reading model or choose a contrasting model for that reading, then compare 2 completed readings side by side under `Both marked` and `Only <model>`

If a provider connection drops after a reading starts, the run settles as needing recovery so you are never charged twice automatically.

## Design the analysis protocol and test a reading

Analysis protocol (`/studies/<id>/analysis-protocol`) organizes how models read and compare transcripts across 3 progressive stages on one sheet, with direct inline editing, Escape to settle, Changed markers on unsaved settled stages, and automatic stage collapse on Save:

- Stage 1 (Reading focus and language) sets the instructions given to single-interview readings and the language used for reading and comparison summaries (quotations always stay in the participant's language)
- Stage 2 (Codebook) lets you type code names and optional definitions directly in place, add a new code in one click or by pressing Enter, reorder or remove codes on the focused row, paste starter codes one per line (`Label — optional definition` or `Label: optional definition`), and promote model-proposed codes discovered in existing readings into the codebook in one click
- Stage 3 (Analysis models) uses one shared model and official API thinking level (`none` through `max`, defaulting to `medium`) across all analysis tasks by default, or expands when unchecked so you can choose separate models and thinking levels for `reading`, `crossCase` comparisons, and `explore` transcript questions across Google Gemini, Anthropic Claude, OpenAI, and OpenRouter

When the study already holds at least one interview, editors see a live test reading companion beside the stages showing the configured reading model and thinking level. Pick an interview and select Run test reading (or Save and run test reading when your draft has unsaved changes) to inspect the resulting summary and suggested passages right beside your focus and codebook.

Select Download protocol (.md) in the Analysis protocol header to download `<study>-analysis-protocol.md` with your research question, reading focus, per-task analysis models and thinking levels, and codebook definitions.

## Compare interviews, ask questions, and write memos

In Analysis (`/studies/<id>/analysis`), the Across interviews switch sits near the top of the page so you can move directly between Compare marked passages and Ask about whole transcripts without scrolling past a long codebook:

- once 2 models have read interviews in the study, `Readings shown` pins the passages list, the code-by-interview matrix, and new comparisons to one reading model while keeping human-marked and researcher-kept passages visible
- Comparisons run cross-interview synthesis over effective passages, with one-click contrasting model and thinking-level selection, group segmentation by Origin (Conducted here versus Imported), Version (cutting only across versions where the interview protocol changed), or Participant link (when 2 to 8 links exist), and a follow-up study draft action beside each finding
- Ask about whole transcripts answers questions directly across up to 100 selected raw transcripts using your configured `explore` model and thinking level, with located turn citations (including recording timestamps on timed imports) and optional group segmentation
- Codes and passages display active codes, marked and suggested passages across interviews, a link to edit the full codebook in Analysis protocol, fast in-place code additions, and the computed code-by-interview matrix
- Memos attach dated researcher notes to the study, an interview, a passage, a code, or a comparison finding

## Download your files and delete a study

Open Files (`/studies/<id>/files`) in a study, or select Download project on a project page. Every project member (Owner, Can edit, and Can read) can download every open format:

| Download | Endpoint | Contents |
| --- | --- | --- |
| Study archive (`.zip`) | `/api/export/studies/<id>?format=zip` | Complete study package in open formats with `manifest.json` |
| Interview protocol (`.md`) | `/api/export/studies/<id>?format=interview-protocol` | Standalone Markdown document with research context, interview guide, stimulus, and live interviewer settings when used |
| Analysis protocol (`.md`) | `/api/export/studies/<id>?format=analysis-protocol` | Standalone Markdown document with research question, reading focus, analysis models, and codebook definitions |
| Transcripts (`.md`) | `/api/export/studies/<id>?format=transcripts` | Combined Markdown transcripts in permanent interview number order |
| Interviews (`.csv`) | `/api/export/studies/<id>?format=interviews-csv` | One row per interview with number, reference, version, ending, language, consent facts, and counts |
| Turns (`.csv`) | `/api/export/studies/<id>?format=turns-csv` | One row per turn with 1-based position, speaker, `recording_offset_ms`, text, and model execution facts |
| Readings (`.csv`) | `/api/export/studies/<id>?format=readings-csv` | One row per reading with requested model, served model, release, and summary |
| Passages (`.csv`) | `/api/export/studies/<id>?format=passages-csv` | One row per human or model passage with offsets, effective status, code, and author attribution |
| Codes (`.csv`) | `/api/export/studies/<id>?format=codes-csv` | Codebook and proposed codes with definitions, authors, and active counts |
| Memos (`.csv`) | `/api/export/studies/<id>?format=memos-csv` | Every study, interview, passage, code, and finding memo with target and author |
| Structured records (`.json`, `.jsonl`) | `/api/export/studies/<id>?format=json` or `jsonl` | Study metadata, versions, comparisons, and one self-contained JSON object per interview line |
| Consent pages (`.md`) | `/api/export/studies/<id>?format=consent&version=<v>&language=<lang>` | Rendered participant consent page for a version and language |
| Project archive (`.zip`, `.md`) | `/api/export/projects/<id>?format=zip` or `transcripts` | All studies in the project with `project-manifest.json` or combined Markdown transcripts |

Each study archive `.zip` holds `README.md` (data dictionary), `study.json`, `interview-protocol/version-<v>.md`, `analysis-protocol/version-<v>.md`, `consent/version-<v>-<lang>.md`, `instructions/version-<v>.md`, `stimulus/<id>.html` (when HTML stimuli exist), `transcripts.md`, `interviews.jsonl`, `interviews.csv`, `turns.csv`, `readings.csv`, `passages.csv`, `codes.csv`, `memos.csv`, and `manifest.json` written last with SHA-256 digests and counts.

In Files, the folded Consent pages section lists only versions where the rendered consent page changed (along with version 1), so codebook or analysis protocol saves do not create duplicate consent rows.

Exports have no interview count cap. Interviews stream in pages against a snapshot digest. If the study changes mid-stream, the export aborts before writing `manifest.json` or the completion marker so a partial file never passes as complete. Spreadsheet formula characters (`=`, `+`, `-`, `@`, tab, and carriage return) at the start of CSV cells receive a leading `'` prefix, while JSON and JSON Lines keep raw text.

Only the project Owner sees Delete study in Files. Confirming deletion permanently removes the study and its interviews, turns, readings, comparisons, passages, memos, and links from the installation without affecting already downloaded files or operator backups.

## What happens to participants' data

When OpenInterviewer processes study data:

- interview turns and analysis inputs travel only through your installation's Cloudflare AI Gateway configured with logging and caching turned off
- OpenInterviewer sends zero-retention flags where providers support them (OpenAI and Google Gemini requests opt out of storage, and OpenRouter requests restrict routing to zero-retention providers), governed by each provider's terms
- studies, turns, readings, passages, and memos live in your Cloudflare account's SQLite Durable Object under the jurisdiction selected at install (`eu`, `fedramp`, or `none`), which governs storage at rest rather than transit through Workers, AI Gateway, or providers
- every interviewer turn, reading, and comparison records the provider, requested model, served model (`null` if unreported), and any OpenRouter `routedProvider`
- voice clips and synthesized speech follow the rules in [letting participants speak their answers](#let-participants-speak-their-answers)

## Facts for your methods section

Use this table to locate methods facts inside the exported study archive:

| Methods fact | CSV tables | Markdown and JSON files |
| --- | --- | --- |
| Interview protocol and guide | `interviews.csv`: `version` | `interview-protocol/version-<v>.md` and `study.json`: `versions[].protocol` |
| Analysis protocol and codebook | `codes.csv` and `readings.csv`: `spec_version` | `analysis-protocol/version-<v>.md` and `study.json`: `versions[].protocol.reading` |
| Rendered consent page | `interviews.csv`: `version`, `language` | `consent/version-<v>-<lang>.md` |
| Interviewer instructions | `interviews.csv`: `version` | `instructions/version-<v>.md` and `study.json`: `versions[].protocol.instructions` |
| Conversation model and turn provenance | `interviews.csv`: `requested_provider`, `requested_model`, `conversation_reasoning`, `served_models`; `turns.csv`: `served_model`, `routed_provider`, `release` | `interviews.jsonl`: `models`, `turns[].execution` |
| Legacy 5.x interview provenance | `interviews.csv`: `v5_consent_hash`, `v5_provider_commitment`, `v5_consent_transport`, `v5_analysis_status`, `v5_analysis_provider`, `v5_analysis_model` | `interviews.jsonl`: `legacyV5` |
| Imported human transcript provenance | `interviews.csv`: `format` (`imported`), `imported_at_utc`, `imported_by_id`, `imported_by_name`, `conducted_at_utc`, `source_label`; `turns.csv`: `speaker`, `recording_offset_ms` | `interviews.jsonl`: `imported`, `turns[].speaker`, `turns[].offsetMs` |
| Prototype stimuli and milestones | None | `stimulus/<id>.html` (hashed in `manifest.json`), `study.json`, and `interviews.jsonl`: `stimulusEvents` |
| Reading model provenance | `readings.csv`: `requested_provider`, `requested_model`, `served_model`, `routed_provider`, `release` | `interviews.jsonl`: `readings[].requestedModel`, `readings[].execution` |
| Passages and researcher decisions | `passages.csv`: `source`, `effective_status`, `effective_code_id`, `effective_code_label`, `added_by_name`, `decision_by_name` | `interviews.jsonl`: `passages`, `decisions` |
| Cross-interview comparisons | None | `study.json`: `comparisons` (`sources`, `requestedModel`, `readingModel`, `groups`, `execution`, `completedAt`) |

## Offer the interview in other languages

Studies can offer English, Simplified Chinese, French, Japanese, Korean, and Spanish:

- when a study offers 2 or more languages in Stage 4 of Interview protocol, participants pick their language before reading the consent page, and the consent page, conversation interface, interviewer turns, and thank-you page use that language
- every enabled study language requires complete consent and thank-you text before saving, with missing translations flagged beside the preview
- readings and comparisons write summaries in `protocol.reading.language` (Stage 1 of Analysis protocol) while keeping quotations in the participant's language
- participant interface translations were drafted and reviewed with AI models rather than certified human translators; see the [translation review record](translations/REVIEW-2026-10.md)

## Let participants speak their answers

Voice input lets participants speak into their reply box and edit the transcribed text before sending:

| Option | Who turns speech into text | Where it works |
| --- | --- | --- |
| Off (`off`, default) | Nobody; participants type | All browsers |
| Cloudflare (`installation`) | Cloudflare Workers AI in your account (never AI Gateway); clips up to one minute are transcribed once and never stored | Current phone and desktop browsers |
| Study AI provider (`provider`) | Your Google Gemini (`gemini-3.5-transcribe`) or OpenAI (`gpt-transcribe`) key through Cloudflare AI Gateway; clips up to one minute are transcribed once and never stored | Current phone and desktop browsers |
| Participant computer (`device`) | Local browser recognition (`processLocally = true`) after downloading a local language pack; never falls back to a remote service | Desktop Chrome only |
| Participant browser (`browser`) | Browser dictation service (Google in Chrome, Apple in Safari) under their terms | Chrome and Safari (not Firefox) |

Installation and provider transcription allow up to 40 clips per participant session per hour and 5,000 per study per day.

Spoken interviewer questions (`interviewerVoice`) reads each new interviewer question aloud, with Hear it again and Mute or Unmute controls that stop immediately when the participant types or records:

| Option | How questions are spoken | Where it works |
| --- | --- | --- |
| Off (`off`, default) | Text only | All browsers |
| AI voice service (`provider`) | Synthesized on demand (`gemini-3.8-flash-lite-tts` WAV or `gpt-audio-1.5` MP3) through Cloudflare AI Gateway and never stored | Current phone and desktop browsers |
| Participant browser (`device`) | Local browser `SpeechSynthesis` using installed local voices only (`localService = true`), hiding controls if no local voice exists | Browsers with an installed local voice for the language |

When `interviewerVoice` is `provider`, Stage 5 of Interview protocol offers a one-click consent sentence explaining that questions may be spoken by an AI service and that audio is not stored.

## Limits on the AI requests you start

OpenInterviewer caps researcher-initiated AI calls so an accidental loop cannot run up an unbounded provider bill:

| Request | Per session | Per installation |
| --- | --- | --- |
| Practice greeting | 10 per 10 minutes | 200 per day |
| Practice turn | 60 per hour | 1,000 per day |
| Practice voice clip | 40 per hour | 300 per day |
| Practice analysis | 10 per hour | 100 per day |
| Comparison run | 20 per hour | 100 per day |
| Ask transcripts question | 20 per hour | 100 per day |
| Follow-up study draft | 20 per hour | 100 per day |
| Request reading | 100 per hour | 500 per day |

When a limit is reached, the Worker refuses the request with HTTP 429 before contacting the provider. Participant interview turns use separate per-session and per-study limits and never consume the researcher budget.

## Load the sample study

Installation owners can load or clear the synthetic sample study on Installation (`/installation`) without making AI provider calls. They can also use Copy a study on Installation to start a new study from an existing study's protocol without copying interviews or participant links.

## The interviewer's built-in instructions

New studies begin with one editable instruction block in Stage 3 of Interview protocol:

> Ask one short question at a time and let the participant do the talking. Ask the question directly, or bridge a shift in thread with a few of their own words: do not thank them after each answer, praise or judge ("great point", "interesting"), sum up what they said, or announce the next question. Stay with a topic while there is more to learn; when an answer is general, ask about one specific time. Use their words. Follow what bears on the study — often a feeling, frustration, or tension — rather than an incidental detail in the same answer; when they mention something relevant in passing, come back to it in their words once the current topic is done. Leave off-topic personal grief, health, or private hardship alone unless they raise it again. Follow the guide, but do not ask about something they have already explained. If they decline, move on. If they want to finish, finish.

Studies upgraded from 5.x, and any study where you insert the "How to word questions" template under Add instructions, include the `QUESTION CRAFT` block below, which you can quote in a methods appendix or edit in Interview protocol:

```
QUESTION CRAFT:
- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a background detail in the guide that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarize or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the background details the guide asks about.
```
