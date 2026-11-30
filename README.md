# OpenInterviewer

OpenInterviewer is an open-source platform for adaptive, AI-assisted qualitative interviews. Researchers configure a study, share an opaque participant link, and review transcripts and synthesis in a dashboard. An AI interviewer conducts each interview, and the transcript is saved before any analysis runs.

The latest release is [5.4.6](docs/releases/v5.4.6.md). This branch is 6.0 in development: it runs on Cloudflare only. 5.4.6 is the last release that also ran on Node or Vercel with Upstash Redis, and the last with hosted researcher accounts. Browse [all release notes](docs/releases/).

The project's own instance is [open-interview.linxule.com](https://open-interview.linxule.com). It runs on Cloudflare, with an EU-jurisdiction workspace and provider calls through its own Cloudflare AI Gateway.

## What it does

OpenInterviewer offers:

- adaptive interviews with 3 structure modes and an editable interviewer manner
- 4 AI providers (Google Gemini, Anthropic Claude, OpenAI and OpenRouter), called directly or through your own Cloudflare AI Gateway
- opaque participant links bound to their study, and server-recorded consent
- a per-study choice of what participants are told about the AI provider
- interviews in English, Simplified Chinese, French, Japanese, Korean and Spanish, with analysis in a per-installation language
- voice input, transcribed by the installation, by the browser's dictation, or locally in desktop Chrome
- save-first completion, with per-interview synthesis, aggregate analysis and follow-up study generation
- **Explore**, which answers questions against saved transcripts with located quotations
- study and workspace ZIP exports with analysis-ready JSONL and CSV files, and Markdown transcript exports
- projects to group studies
- study pause, resume and deletion, and limits on researcher AI requests
- a keyless demo that calls no provider and stores nothing

The [research guide](docs/research-guide.md) explains how each of these works.

## Ways to use it

| Option | Credentials | Where data is stored | Use it to |
| --- | --- | --- | --- |
| Keyless public demo (`/demo`) | None | Nowhere | See the participant and analysis experience with scripted sample data |
| Your own installation | Server-side provider keys: the default provider's, plus any of the other 3 | A SQLite Durable Object in your Cloudflare account | Run studies on Cloudflare Workers with durable background analysis; the project's own instance runs this way |

### Try the keyless demo

Open `/demo` on a running instance. It needs no login and no provider key. The demo is deterministic, calls no AI provider and saves nothing. Every response, follow-up and insight is pre-written and visibly labeled as synthetic. It shows the participant-to-researcher workflow, not model quality. Real interviews need configured inference access and storage.

### Self-host an instance

An installation has one researcher login (`ADMIN_PASSWORD`) and its own provider keys. It is one Cloudflare Worker:

| | |
| --- | --- |
| Runtime | The Next.js app via OpenNext, a SQLite Durable Object workspace, and a Queue for background analysis |
| Storage | The Durable Object in your Cloudflare account, with a chosen jurisdiction (`eu` recommended) |
| Provider requests | Through your installation's own Cloudflare AI Gateway |
| Install and update | `npm run setup:cloudflare` (guided installer: plan, apply, resume, update, verify) |
| Operations | Maintenance modes, backup/import and point-in-time restore via `npm run operator:cloudflare` |

To try the application locally without any account or credentials, run `npm ci && npm run build:cloudflare && npm run preview:cloudflare`. The built Worker runs in local workerd with synthetic provider responses and throwaway storage.

To install, build and check a release artifact on a clean checkout, then plan the installation:

```bash
npm ci
npm run build:cloudflare
npm run check:cloudflare -- --skip-build
npm run setup:cloudflare -- plan --install <name> --env production --provider openai --jurisdiction eu
```

Then run `apply` with credentials piped on stdin from a secret manager, and `verify`. Never keep credentials in a file inside the checkout. Choose the jurisdiction before the first install, because changing it later is a migration. Follow [Self-host on Cloudflare](docs/self-hosting-cloudflare.md) for the full steps.

### Check a running instance

Configuration and workspace health are runtime state, so check them on the instance:

- `/api/config/readiness` reports whether the configuration is valid, as booleans and error identifiers only
- `/api/health/ready` also checks the workspace store and the analysis Queue binding, and returns `503` when the installation cannot serve researcher workflows

## Security and data boundaries

OpenInterviewer is built to keep participants' data and researchers' credentials within known limits:

- Provider and storage credentials stay server-side. No secret belongs in a `NEXT_PUBLIC_` variable.
- Researcher and participant sessions use separate signing secrets and token types.
- Participant URLs contain high-entropy opaque codes, not study configuration or reusable API bearer JWTs.
- The opaque code is exchanged for a short-lived HttpOnly, `SameSite=Strict` cookie and removed from the address bar.
- Participant APIs resolve the live, server-owned study revision and recheck link status.
- AI failures are errors, not fabricated research responses.
- Researcher sign-in allows 10 failed attempts per client per 15 minutes, and 200 across all clients per hour. A client is its IPv4 address, or its /64 for IPv6. Every attempt is counted before the password is compared, and a correct password is not counted.
- Over a sign-in limit, sign-in answers 429 with `Retry-After`, even for the correct password. If the workspace store or `RATE_LIMIT_SALT` is unavailable, it answers 503 rather than skipping the limit.
- Rate limits use only the validated `CF-Connecting-IP`. Automatic invocation logs are disabled, because they would record participant link codes in URLs.
- Researchers remain responsible for consent language, retention, deletion, provider terms, and applicable research/privacy governance.

Do not place real credentials in issues, logs, screenshots, chat transcripts or diagnostic output.

## Contribute

Contributing or working with a coding agent? Start with [`CONTRIBUTING.md`](.github/CONTRIBUTING.md) and the repository map in [`AGENTS.md`](AGENTS.md). The [development guide](docs/development.md) lists the verification commands, test lanes and release steps.

## Documentation

For researchers:

- [Research guide](docs/research-guide.md): the demo and sample study, running a study, interviewer control and question craft, consent and the AI provider, languages, voice input, revisions, Explore, exports, projects and researcher AI request limits

For people running an instance:

- [Self-host on Cloudflare](docs/self-hosting-cloudflare.md): requirements, plan choice, install, credentials, jurisdiction and updates
- [Installer guide](docs/operations/installer.md) and [operator runbook](docs/operations/runbook.md): every installer command, maintenance modes, backup/import, restore and rollback
- [Agent skill for installing and operating a Cloudflare instance](skills/openinterviewer-cloudflare/SKILL.md)

For contributors:

- [Development and verification](docs/development.md): checks, test lanes, live-provider smoke test, releases, provider API and model contract, and project structure
- [Contributing guide](.github/CONTRIBUTING.md) and [agent and architecture guide](AGENTS.md)
- [Release notes](docs/releases/), latest [5.4.6](docs/releases/v5.4.6.md)
- [Translation review, October 2026](docs/translations/REVIEW-2026-10.md)

## Acknowledgments

Thank you to [@8888oukaouka-spec](https://github.com/8888oukaouka-spec) for the
[openinterviewerver02 fork](https://github.com/8888oukaouka-spec/openinterviewerver02),
its study-deletion prototype and historical-analysis change, and the research
workflow proposal that helped shape v5's evidence exploration, and for the ideas
behind interview languages, voice input, Markdown export (5.1) and projects (5.3). See
[the acknowledgments](docs/acknowledgments.md) for the contributions and source commits.

## License

MIT
