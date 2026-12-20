# Contributor roadmap

This guide maps where new work fits in OpenInterviewer 6.x, how to develop and benchmark locally without a Cloudflare account or API spend, how the editorial design system shapes participant and researcher screens, and where the boundary sits between the core research store and `/mcp` agent workflows.

Read [`CONTRIBUTING.md`](../.github/CONTRIBUTING.md), [`AGENTS.md`](../AGENTS.md), and [`docs/development.md`](development.md) alongside this page.

## 1. Architecture of 6.x

OpenInterviewer has one deployment shape:

- **One Cloudflare Worker** behind Cloudflare Access on the researcher's custom domain (`workers.dev` is disabled after initial bootstrap). Researchers sign in with their email address; participant links (`/p/<code>`) bypass Access so participants never sign in or consume Zero Trust seats.
- **One SQLite-backed `WorkspaceStore` Durable Object** (`cloudflare/workspace/`) holding every study, version, prototype stimulus, participant link, session, turn, imported transcript with recording offsets, human or model passage, multi-model reading, grouped cross-interview comparison, exploration answer, and memo under Schema 8.
- **One Cloudflare Queue** (`cloudflare/analysis/`) running background single-interview readings and cross-interview comparisons without automatic paid retries. If a provider call fails after starting, the run settles as needing recovery so a researcher never pays twice without choosing to retry.
- **Bring-your-own-key (BYOK) Cloudflare AI Gateway** (`src/lib/providers/endpoint.ts`) configured with logging and caching turned off. Every request to Google Gemini, Anthropic Claude, OpenAI, or OpenRouter carries the installation's own provider key and six `cf-aig-*` headers. There is no hosted middleman tier and zero markup over the researcher's own Cloudflare Workers Paid plan and provider API billing.

### Studies as immutable versioned `Protocol` blocks

A study is composed in **Protocol** across ordered blocks (`src/lib/protocol/`):

- **Consent clauses and thank-you page** in each enabled language (English, Simplified Chinese, French, Japanese, Korean, and Spanish), rendered beside the editor by the same participant component used on live links.
- **Interview guide** items in the researcher's order:
  - `opening` and `question` items asked once and marked covered when asked or already explained;
  - `aspect` items representing inquiry territories the interviewer explores in natural conversational order across follow-up turns until the participant's answers address them, transitioning directly to closing on the final aspect without wasting an extra turn;
  - `profile` fields gathered in the participant's own words (or from preset options);
  - `closing` items asked before the farewell.
- **Interviewer instructions** sent verbatim as the stable prefix of every turn.
- **Stimulus / prototype blocks** (when testing an artifact) pairing an interactive sandboxed HTML prototype or external `https:` test URL with the conversation.
- **Codebook** and reading focus, plus explicit provider and model choices per task (`interview`, `reading`, `crossCase`, `explore`), interviewer reasoning (`low` or `medium`), voice mode (`off`, `installation`, `device`, `browser`), and unfinished-interview retention (`keep` or `discard`).

Saving writes a new immutable version (`version 1`, `version 2`, …). Existing participant links stay valid, open interviews finish under the version whose consent page the participant accepted, and every participant answer saves on the server before the model is called.

## 2. Zero-budget local development and BYOK benchmarking

You do not need a Cloudflare account, a custom domain, or any provider API key to build UI, run storage tests, or preview full participant and researcher journeys.

### Design specimen and static UI (`npm run dev`)

```bash
npm run dev
```

`next dev` runs without Worker bindings. Use it to inspect routes that make no storage or provider calls:

- `/` — public landing page
- `/demo` — keyless scripted participant and researcher walkthrough
- `/dev/system` — live specimen of every primitive in `src/components/ui/` and three composed screens (`src/app/dev/system/page.dev.tsx`, excluded from production builds). Run `node scripts/dev/system-screenshots.mjs <dir>` to capture 1280 px and 375 px screenshots in both Paper and Night, and `node docs/design/contrast.mjs` after any token edit.

### Full local Worker preview (`preview:cloudflare`)

```bash
npm run build:cloudflare
npm run preview:cloudflare          # http://127.0.0.1:8787
```

`preview:cloudflare` runs the built Worker in local `workerd` with real Durable Object SQLite storage, alarms, Queue batches, synthetic Cloudflare Access sign-in (`ana.silva@uni.example`), and a local synthetic AI Gateway responder. Outbound network calls to any other host are refused, and local storage is discarded on exit.

### Credential-free verification lanes

```bash
npm run check                       # sync-artifact & mock-target checks, ESLint laws, TypeScript 7, unit tests
npm run test:cloudflare             # Durable Object SQLite, scheduler, rate limits, and Queue consumer in workerd
npm run test:e2e:cloudflare         # Playwright journeys against the built Worker artifact
```

Every test launcher strips credential-like environment variables (`API_KEY`, `SECRET`, `PASSWORD`, `*_TOKEN`) before starting `wrangler` so local keys in your shell cannot leak into test runs.

### Scripted and BYOK interviewer evaluation (`tests/eval/`)

The interview evaluation harness tests prompt changes, model behavior, composable manner blocks (`In-depth discovery`, `Prototype observation`, `Workshop or sprint debrief` in `src/lib/protocol/startingTexts.ts`), and guide modes against multi-turn personas with planted conversational moments (bereavement boundaries, study-relevant tension paired with mundane decoys, vague answers, participant vocabulary, declines, and early stops):

```bash
# Zero-cost scripted dry run (question-led and aspect-led guides, single or matrix)
EVAL_DRY=1 npm run eval
EVAL_DRY=1 EVAL_MODELS=gemini:gemini-4-neon,openrouter:deepseek/deepseek-v4.1-flash,claude:claude-sonnet-5-5 EVAL_GUIDE=aspects npm run eval

# Print the live plan without making paid API calls (single model or sequential matrix)
EVAL_INTERVIEWER=gemini:gemini-4-neon EVAL_PARTICIPANT=gemini:gemini-4-neon npm run eval
EVAL_MODELS=gemini:gemini-4-neon,claude:claude-sonnet-5-5 EVAL_GUIDE=aspects npm run eval

# Execute live BYOK calls directly against your own provider key and write Markdown transcripts
GEMINI_API_KEY=... EVAL_INTERVIEWER=gemini:gemini-4-neon EVAL_PARTICIPANT=gemini:gemini-4-neon EVAL_GO=1 npm run eval
```

Single-model runs write `run.json`, `index.md`, and one annotated Markdown transcript per persona under `$TMPDIR/oi-eval` (or `EVAL_OUT`), and write `comparison.md` when `EVAL_BASELINE=<earlier-run.json>` is set. Sequential multi-model matrix runs (`EVAL_MODELS`, with `EVAL_PARTICIPANT` defaulting to the first matrix model) validate every provider key upfront before running model 1, write each model into its own subdirectory, and emit top-level `matrix.json` and `matrix.md`.

## 3. Editorial design system (`docs/design/SYSTEM.md`)

OpenInterviewer treats people's words as the primary text and keeps interface chrome out of their way. Before starting a UI change, read [`docs/design/SYSTEM.md`](design/SYSTEM.md) and inspect `eslint.config.mjs`.

### Core visual and accessibility rules

- **Paper and study ground blocks**: participant pages always appear on `Paper`, framed by a block of the study's own color (`StudyFrame`, `ParticipantPage`, `PaperFrame`, `Ground`) and an open quotation mark (`QuoteMark`) that closes on the thank-you page once the interview is kept. Researchers can switch their own screens between `Paper` and `Night`.
- **Hung quotation marks for located words**: words actually found in a transcript hang the study's quotation mark in the margin (`Turn`, `Verbatim hang`, `Citation`). A quotation a model claims that cannot be located in the transcript is rendered in plain sans inside typed quotation marks beside a dashed rule (`UnlocatedQuote`, labeled "Not found in the transcript").
- **Three typographic voices, separated by typeface and position rather than badges**:
  - *Serif* is people writing for people: participant answers, consent and thank-you clauses, and researcher memos (`Verbatim`, `Turn`, `Memo`, `Citation`, `Field voice="words"`). The model never speaks in serif.
  - *Sans* is the interface and the model: interviewer questions, guide items and instructions written for the interviewer, model readings and comparisons, and all controls.
  - *Mono* is machine facts: model identifiers, turn coordinates, and short references.
- **Mechanical lint laws (`eslint.config.mjs`)**: lint rejects Tailwind's default color palette, raw `white`/`black`, `framer-motion`, browser `alert`/`confirm`/`prompt` dialogs, inline link underlining outside `src/components/ui/`, direct `groundOf` calls outside `studyGround`, and `outline-none` / `outline-hidden` / `outline-0`.
- **Synchronous focus laws**: every place lands focus on its `h1` (except an active participant interview, where focus stays on the answer box, `Send`, or the one action that moves a notice forward). After an awaited action, focus moves in the same render commit to the `Outcome` sentence (`useOutcome`, `useFocusNext`), never inside a passive effect a moment later.

### Why chat bubbles, avatars, and emoji reactions are excluded

Contributors coming from consumer messaging apps often think first of chat bubbles, bot avatars or mascots, typing-dot animations, and thumbs-up or emoji reactions. OpenInterviewer excludes them on purpose for two reasons:

1. **Qualitative research method**: in a research interview, emotional reactions, smiling avatars, hearts, or praise ("Great point!", "That makes sense!") reward certain answers and signal judgment. When a participant shares frustration, hesitation, or an unpopular view, evaluative cues steer them toward pleasing the interviewer rather than describing what actually happened. A steady typographic sheet gives mundane facts and difficult disclosures the same neutral attention.
2. **Editorial legibility**: bubbles, tails, nested cards, and spinners chop thoughtful multi-sentence testimony into chat widgets. Setting turns directly on an open sheet lets participants read and revise long answers comfortably, and lets researchers mark passages and write memos in the margin of the same page style.

### Where participant UX work thrives within `SYSTEM.md`

Working within `SYSTEM.md` leaves wide room for high-impact participant interaction craft:

- **Voice input ergonomics**: refining `installation` (Cloudflare Workers AI one-shot clip transcription), `device` (local desktop Chrome speech recognition with `processLocally = true`), and `browser` dictation so spoken answers flow cleanly into the editable reply field while preserving keyboard and screen-reader focus.
- **Natural-bridge turns and aspect-led pacing**: crafting interviewer prompts and instruction templates that anchor brief transitions in the participant's own words, stay with an `'aspect'` territory across follow-ups without rigid survey numbering, and pursue what bears on the study over incidental details.
- **Prototype and stimulus split-pane user testing**: presenting a live single-file HTML prototype (sandboxed `srcdoc` with storage polyfill and milestone events) or an external `https:` test URL beside the paper interview column so participants interact with a real artifact while answering adaptive follow-ups.

## 4. Core app vs `/mcp` and agent skills

Researchers and product teams often want an end-to-end loop: turn project notes or a PRD into a study protocol, rehearse the guide against synthetic personas, run a 100-person workshop or prototype test, import offline field interviews, code and compare everything together, and spin findings into the next sprint's study.

OpenInterviewer supports that full loop by keeping a strict boundary between **stored human testimony** in `WorkspaceStore` and **agent orchestration or simulation** over `/mcp`, `Try it`, and `tests/eval/`:

| Capability | Surface | Why it lives here |
| --- | --- | --- |
| Live participant interviews (1-on-1 or 100+ concurrent workshop participants on shared Wi-Fi) | Core app (`WorkspaceStore`, `/p/<code>`) | Bound to the exact consent page and protocol version the participant accepted; each answer saved before calling the model. |
| Aspect-led interviews and HTML / `https:` prototype stimulus sessions | Core app (`Protocol`, `/p/interview`) | Real participant words and observed prototype milestones belong in the study's versioned record and exports. |
| Imported human and field transcripts (`.vtt`, `.srt`, Wispr Flow and Otter `.md` and `.txt`, `.docx` Word paragraphs and speaker tables, `.json`, `.jsonl`, plus local BYOK audio diarization via `scripts/transcribe-import.mjs`) | Core app (`src/lib/import/`, `WorkspaceStore`) and `/mcp` (`oi.interviews.import`, `oi.interviews.importBatch`) | Real human interviews conducted offline or on Zoom and field recorders join the same numbered `Interviews` register, recording-offset timeline and browser-local audio playback, passage coding, readings, comparisons, `Ask`, and Export v2 archive, recorded plainly as imported transcripts. |
| Passages, multi-model readings, grouped cross-interview comparisons, grouped `Ask`, memos, and Export v2 | Core app (`WorkspaceStore`, `/api/export/*`) | Keeps human marks distinct from `Suggested` model marks, tracks `readingModel` and `groups`, pins exact `run_sources`, and streams unlimited exports with integrity manifests. |
| Turning PRDs, design docs, or field notes into a draft study protocol and iterating on HTML prototypes | `/mcp` (`2 MiB` JSON-RPC body cap, `oi.stimuli.put`, `oi.stimuli.read`) + `openinterviewer-study-design` skill | Coding agents (Claude Code, Codex) read local project files, upload HTML prototypes, and compose `researchQuestion`, `guide` items/aspects, `instructions`, localized consent blocks, and codebooks via `saveRevision` without bloating the Worker with document parsers. |
| Synthetic persona rehearsal and pre-launch concept stress-testing | **Try it** (`/api/studies/[id]/try`), `/mcp` `oi.studies.try`, and `tests/eval/` | Runs the real prompt and model (with the 60 s interview deadline for direct `call_operation("tryStudy", ...)`) without persisting an interview row, so `Interviews`, comparisons, and exported CSV/JSONL archives never mix simulated model quotes with consenting human quotes. |
| Sprint-by-sprint follow-up studies and custom cross-study tables | `/mcp` + `openinterviewer-analysis` & `openinterviewer-codemode` (`draftFollowupStudy`, `execute`) | Agents page through Export v2 snapshots, join readings with researcher memos in sandboxed JavaScript, and turn comparison findings into the next sprint's draft study. |
| Provisioning, updates, backups, and readiness verification | CLI + `openinterviewer-cloudflare` skill | Runs deterministic local artifact checks and Cloudflare API steps outside the runtime Worker. |

## 5. Concrete PR lanes and credit

Small, single-purpose pull requests review and merge fastest. Good lanes to pick up:

1. **Interviewer instructions and evaluation personas** (`src/lib/protocol/startingTexts.ts`, `src/lib/prompts/`, `tests/eval/personas/`): add domain-specific instruction templates (usability testing, longitudinal diary check-ins, workshop debriefs) and planted-moment personas verified with `EVAL_DRY=1 npm run eval` and live BYOK runs.
2. **Transcript import adapters** (`src/lib/import/`): extend pure speaker-labeled transcript detection and edge-case regressions for additional recording, captioning, and fieldwork tools while preserving strict `20,000`-character turn bounds and speaker-mapping validation.
3. **Stimulus and prototype user-testing ergonomics** (`src/lib/stimulus/`, participant stimulus views): improve single-file prototype bootstrap helpers, milestone observation formatting, and responsive split-pane participant layouts at desktop and 375 px widths on `Paper`.
4. **Voice modes and multilingual review** (`src/lib/voice/`, `src/lib/i18n/messages/`): sharpen mobile audio capture, local `device` pack status feedback, and human-reviewed participant strings across the six supported languages.
5. **Agent skills and `/mcp` recipes** (`skills/`, `src/lib/mcp/`): publish tested `openinterviewer-codemode` scripts and study-design patterns for recurring product and academic workflows.
6. **Design system primitives** (`src/components/ui/`, `/dev/system`): propose accessible primitives in `src/components/ui/` first, demonstrate them in `/dev/system` at 1280 px and 375 px in Paper and Night, and add `tests/unit/ui.*.test.tsx` coverage.

### Pull request checklist and credit

- Keep each pull request focused on one behavioral or visual boundary, include a regression test that fails without the change, and run `npm run check` (plus `npm run test:cloudflare` when touching storage, rate limits, auth, or queued runs).
- Never include API keys, real participant transcripts, or production logs in code, fixtures, screenshots, or PR descriptions.
- OpenInterviewer credits forks, working prototypes, interaction designs, and research workflow feedback explicitly in release notes and [`docs/acknowledgments.md`](acknowledgments.md), following [`CONTRIBUTING.md` (Credit and provenance)](../.github/CONTRIBUTING.md#credit-and-provenance). Reused or co-authored code keeps commit references and `Co-authored-by` trailers; reimplemented product and interaction ideas link directly to the contributor and source work that inspired them.
