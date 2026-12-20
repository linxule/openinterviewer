# OpenInterviewer

OpenInterviewer runs qualitative research interviews where an AI interviewer asks your questions and follows up on participants' answers. You can also import human-conducted transcripts and analyze them in the same workspace. You host the app on your own Cloudflare account, share participant links, and read, code, compare, and export every record.

We built OpenInterviewer for researchers who run studies under their own ethics approval and keep all data in their own account. You do not need to write code to install it or run a study.

## Try the demo

[Try the live scripted demo](https://open-interview.linxule.com/demo) in your browser with no sign-in and no AI requests. Pick one of 2 fictional studies and take the interview as a participant. Beside the conversation, you see each saved turn and a pre-written reading that cites your answer. You can type the last answer in your own words to see it kept word for word in the exported files. You can then explore all 6 study places (Overview, Interview protocol, Interviews, Analysis protocol, Analysis, and Files) in Paper and Night, including standalone protocol Markdown previews. Every installation serves this walkthrough at `/demo`.

To test the full app on your computer without accounts or API keys, [run OpenInterviewer locally with simulated replies](docs/development.md#run-the-application-locally).

## What you can do

With OpenInterviewer, you can:

- create a study in one click by entering a name and choosing Design interview protocol, Import transcripts, or Design analysis protocol
- compose the interview protocol in 5 progressive stages on one sheet with direct inline editing, covering the guide, prototype stimulus, live AI interviewer, consent and thank-you pages, and voice settings
- choose models and official API thinking levels (`none` through `max`, discovered live from each configured provider's `/models` endpoint through Cloudflare AI Gateway) for interviewing, readings, comparisons, and transcript questions
- preview the live protocol Markdown beside the guide and the participant consent page on paper in up to 6 languages (English, Chinese, French, Japanese, Korean, and Spanish)
- rehearse an unsaved interview draft in your browser without recording an interview
- pair a sandboxed HTML prototype or external `https:` address with an interview, including optional interaction milestones and privacy-redacted single-turn visual snapshots
- let participants type or speak answers and optionally hear questions spoken aloud while the server saves each turn before calling the model
- let participants finish from the first turn, resume in the same browser, or leave and delete their answers at once
- import one or many human-conducted transcripts (`.vtt`, `.srt`, `.md`, `.txt`, `.docx`, `.json`, and `.jsonl`) in Interviews, over `/mcp`, or from local audio and folders with `scripts/transcribe-import.mjs`
- track ready, running, unread, and failed readings separately across Overview and Interviews, and queue readings in batch for all unread interviews in one click
- compose the analysis protocol on one sheet with reading focus, direct inline codebook editing with starter-code paste and proposed-code promotion, shared or per-task analysis models and thinking levels, and a single-interview test reading panel
- mark and code passages by hand, attach memos, compare readings across contrasting models, and run cross-interview comparisons or whole-transcript questions across study groups
- work in projects with teammates as Owner, Can edit, or Can read through Cloudflare Access email sign-in, saving interview and analysis protocol slices without overwriting each other
- connect Claude Code or Codex to `/mcp` to create studies, save scoped protocol slices, batch-import transcripts, upload HTML stimuli, rehearse drafts, and read exports
- download standalone interview and analysis protocol Markdown files (`-interview-protocol.md` and `-analysis-protocol.md`) or export the complete study in open formats (`Markdown`, `CSV`, `JSON`, and `JSON Lines`) with no interview cap

## What happens to participants' data

When you run a study:

- you write the consent clauses yourself and preview the exact consent page participants read
- interview and analysis requests go through your Cloudflare AI Gateway with logging and caching turned off
- studies, turns, passages, readings, comparisons, and memos stay in one SQLite Durable Object in your Cloudflare account
- each turn, reading, and comparison records the provider, requested model and thinking level, and served model for your methods section

Read [what happens to participants' data in the research guide](docs/research-guide.md#what-happens-to-participants-data) for storage jurisdictions, provider retention flags, and voice options.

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
- [run a study with the research guide](docs/research-guide.md) to design protocols, collect or import interviews, analyze transcripts, and export files
- [maintain an installation with the operator runbook](docs/operations/runbook.md) to verify readiness, update releases, and run backups or restores
- [check the installer reference](docs/operations/installer.md) for every installer command, option, exit code, and refusal
- [upgrade from 5.4.x to 6.0.0](docs/operations/upgrade-to-6.md) for the one-way migration from 5.4.6
- [use the Cloudflare operator skill](skills/openinterviewer-cloudflare/SKILL.md) when an AI coding agent runs the installer or operator CLI for you

## What changed

Read the [release notes](docs/releases/), including [OpenInterviewer 6.10.0](docs/releases/v6.10.0.md), [6.9.0](docs/releases/v6.9.0.md), [6.8.0](docs/releases/v6.8.0.md), [6.7.0](docs/releases/v6.7.0.md), [6.6.0](docs/releases/v6.6.0.md), [6.5.0](docs/releases/v6.5.0.md), [6.4.0](docs/releases/v6.4.0.md), [6.3.0](docs/releases/v6.3.0.md), [6.2.0](docs/releases/v6.2.0.md), [6.1.0](docs/releases/v6.1.0.md), [6.0.1](docs/releases/v6.0.1.md), and [6.0.0](docs/releases/v6.0.0.md).

## Contribute

Start with [`CONTRIBUTING.md`](.github/CONTRIBUTING.md), the [contributor roadmap](docs/contributor-roadmap.md), and the architecture map in [`AGENTS.md`](AGENTS.md). Read the [development and verification guide](docs/development.md) for test lanes, local preview, and release steps.

## Acknowledgments

Thank you to Yinghua Zhang ([@8888oukaouka-spec](https://github.com/8888oukaouka-spec)) for the [openinterviewerver02 fork](https://github.com/8888oukaouka-spec/openinterviewerver02), and to Yinghua Zhang and Karl Xiong for fieldwork and prototype-testing notes that shaped multilingual and spoken interviews, interactive stimuli, field transcript imports, projects, and cross-version analysis. Read the [project acknowledgments](docs/acknowledgments.md) for every contribution and source reference.

## License

MIT
