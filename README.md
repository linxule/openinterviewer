# OpenInterviewer

OpenInterviewer runs qualitative research interviews in which an AI interviewer asks your questions and follows up on participants' answers. You run it on your own Cloudflare account, share participant links, and read, code, compare, and export the transcripts.

We built it for researchers who run adaptive interviews under their own ethics approval and keep every record in their own account. You do not need to write code to install it or run a study.

## Try the demo

[Try the live scripted demo](https://open-interview.linxule.com/demo) in your browser with no sign-in and no AI requests. You pick one of 2 fictional studies and answer its interview as the participant. Beside the conversation you see what the researcher keeps: each turn as it is saved, then a pre-written reading that cites your answer. You can write the last answer in your own words. It is kept word for word in the record and the exported files, and no model reads it. You can then open all 5 study places (Overview, Protocol, Interviews, Analysis, and Files) in Paper and Night. Every installation serves this same walkthrough at `/demo`.

To test the full app on your computer without accounts or API keys, [run OpenInterviewer locally with simulated replies](docs/development.md#run-the-application-locally).

## What you can do

With OpenInterviewer, you can:

- compose a study from blocks, including consent clauses, question- or aspect-led interview guides, interviewer instructions, prototype stimuli, the thank-you page, the codebook, and models
- preview the exact participant consent page beside the editor in up to 6 languages (English, Chinese, French, Japanese, Korean, and Spanish)
- practice an unsaved draft in your browser without recording an interview
- pair a sandboxed HTML prototype or external `https:` test URL with the interview so participants can try an artifact while answering follow-ups, with opt-in HTML interaction observation (`observeInteractions`) and **"Point to part of the prototype"** privacy-redacted single-turn visual snapshots
- let participants type or speak their answers (`installation` Workers AI, `provider` via AI Gateway, browser dictation, or on-device speech) and optionally hear interviewer questions read aloud (`provider` neural speech via AI Gateway or `device` local synthesis) while the server saves each turn before the interviewer replies
- let participants finish from the first turn, resume in the same browser, or leave and delete their answers immediately
- import one or many human-conducted or field transcripts (`.vtt`, `.srt`, `.md`, `.txt`, `.docx` Word paragraphs and speaker tables, `.json`, and `.jsonl`) in **Interviews** or via `/mcp` (`oi.interviews.importBatch`), or batch-process local audio files, transcripts, and folders with your own Gemini or OpenAI key via `scripts/transcribe-import.mjs` (`--out-dir`, `--import`, `--request-reading`), keeping turn recording offsets (`offsetMs`) and seeking attached browser-local audio from timestamps without uploading audio
- mark and code passages by hand and attach memos to studies, interviews, passages, codes, and findings
- request single-interview readings across contrasting models, compare readings side by side (`Both marked` / `Only <model>`), pin a reading-model lens in **Analysis**, run cross-interview comparisons and **Ask** across origin, version, or participant-link groups with timed quote citations
- work in projects with teammates as Owner, Can edit, or Can read through Cloudflare Access email sign-in
- connect Claude Code or Codex to `/mcp` (up to `2 MiB` JSON-RPC request bodies) to compose studies, batch-import transcripts (`oi.interviews.importBatch`), upload and inspect HTML prototype stimuli (`oi.stimuli.put`, `oi.stimuli.read`), rehearse drafts turn by turn (`oi.studies.try`), manage participant links, and read exports with 4 built-in skills
- export everything in open formats (`Markdown`, `CSV`, `JSON`, and `JSON Lines`) with no limit on interview count

## What happens to participants' data

When you run a study:

- you write the consent clauses yourself and preview the exact consent page participants read
- interview and analysis requests go through your Cloudflare AI Gateway with logging and caching turned off
- studies, turns, passages, readings, comparisons, and memos stay in one SQLite Durable Object in your Cloudflare account
- each turn, reading, and comparison records the provider, requested model, and served model for your methods section

Read [what happens to participants' data in the research guide](docs/research-guide.md#what-happens-to-participants-data) for storage jurisdictions, provider retention flags, and voice input options.

## What you need to install it

To install OpenInterviewer, you need:

- a Cloudflare account on the Workers Paid plan with Cloudflare Zero Trust enabled
- a custom domain on that Cloudflare account
- an API key from Google Gemini, Anthropic Claude, OpenAI, or OpenRouter
- 2 Cloudflare AI Gateway tokens (see [the 2 AI Gateway tokens in the install guide](docs/install.md#the-2-ai-gateway-tokens))
- the email address of the first installation owner
- git and Node.js 24.22+ (24.x) or 26.12+ (26.x) on your computer

## Guides

Follow the guide for your task:

- [install OpenInterviewer](docs/install.md) to set up a new installation on your Cloudflare account
- [run a study with the research guide](docs/research-guide.md) to write consent clauses, collect interviews, analyze transcripts, and export files
- [maintain an installation with the operator runbook](docs/operations/runbook.md) to verify readiness, update releases, and run backups or restores
- [check the installer reference](docs/operations/installer.md) for every installer command, option, exit code, and refusal
- [upgrade from 5.4.x to 6.0.0](docs/operations/upgrade-to-6.md) for the one-way migration from 5.4.6
- [use the Cloudflare operator skill](skills/openinterviewer-cloudflare/SKILL.md) when an AI coding agent runs the installer or operator CLI for you

## What changed

Read the [release notes](docs/releases/), including [OpenInterviewer 6.9.0](docs/releases/v6.9.0.md), [6.8.0](docs/releases/v6.8.0.md), [6.7.0](docs/releases/v6.7.0.md), [6.6.0](docs/releases/v6.6.0.md), [6.5.0](docs/releases/v6.5.0.md), [6.4.0](docs/releases/v6.4.0.md), [6.3.0](docs/releases/v6.3.0.md), [6.2.0](docs/releases/v6.2.0.md), [6.1.0](docs/releases/v6.1.0.md), [6.0.1](docs/releases/v6.0.1.md), and [6.0.0](docs/releases/v6.0.0.md).

## Contribute

Start with [`CONTRIBUTING.md`](.github/CONTRIBUTING.md), the [contributor roadmap](docs/contributor-roadmap.md), and the architecture map in [`AGENTS.md`](AGENTS.md). Read the [development and verification guide](docs/development.md) for the test lanes, local preview, and release steps.

## Acknowledgments

Thank you to Yinghua Zhang ([@8888oukaouka-spec](https://github.com/8888oukaouka-spec)) for the [openinterviewerver02 fork](https://github.com/8888oukaouka-spec/openinterviewerver02), and to Yinghua Zhang and Karl Xiong for fieldwork and prototype-testing notes that shaped multilingual and spoken interviews, interactive stimuli, field transcript imports, projects, and cross-version analysis. Read the [project acknowledgments](docs/acknowledgments.md) for every contribution and source reference.

## License

MIT
