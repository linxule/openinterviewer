# Development and verification

This guide is for contributors. It covers the verification commands, the test lanes, the paid live-provider smoke test, releases, the provider contract and the project structure. Read [`CONTRIBUTING.md`](../.github/CONTRIBUTING.md) and [`AGENTS.md`](../AGENTS.md) first: `AGENTS.md` holds the architecture map, trust boundaries and focused test gates.

## Run the checks

```bash
npm ci
npm run check                       # sync-artifact and mock-target checks, lint, typecheck, unit tests
npm run test:setup                  # the setup checker
git diff --check
```

The other lanes need no Cloudflare account or credentials. Everything runs in local workerd with synthetic fixtures. Every provider request goes through the installation's Cloudflare AI Gateway, so each lane configures a fake account ID, gateway ID and Run token and answers requests to the gateway host itself; nothing reaches a provider:

```bash
npx playwright install chromium
npm run test:cloudflare             # real local Durable Object SQLite, alarms and Queue batches
npm run test:setup:cloudflare       # installer against a fake wrangler
npm run build:cloudflare
npm run test:cloudflare:artifact    # the built Worker artifact in local workerd
npm run test:cloudflare:restart     # the built artifact across process restarts
npm run test:e2e:cloudflare         # browser journeys against the built artifact
npm run check:cloudflare            # every lane above, on one artifact built from a clean commit
```

You do not need to unset credentials first. The artifact, browser and restart launchers remove credential-like environment variables from their own process before wrangler loads. One rule defines such a name: `CREDENTIAL_NAME` in `scripts/cloudflare/credential-env.mjs` (for example, a name that contains `API_KEY`, `SECRET` or `PASSWORD`, or ends in `_TOKEN`, in any letter case). The launchers print the names they removed, never the values. The Worker under test receives only synthetic bindings. `check:cloudflare` removes the same variables from every lane and the build, and prints the names once.

## Run the application locally

```bash
npm run build:cloudflare
npm run preview:cloudflare          # http://127.0.0.1:8787; add -- --port <port> to change it
```

The preview runs the built Worker in local workerd, through the same harness as the browser lane, with synthetic gateway settings. Provider calls to the gateway get synthetic responses, every other outbound request is refused, and storage is discarded on exit. It prints the synthetic researcher password.

A Worker without its gateway settings is not ready and sends no provider request. Its configuration needs `CF_AI_GATEWAY_ACCOUNT_ID` and `CF_AI_GATEWAY_ID` as vars and the gateway's Run token as the `CF_AI_GATEWAY_TOKEN` secret, besides the provider keys; `npm run setup:check -- --env-file .dev.vars` reports what is missing. The installer sets all three on every installation.

There is no hot-reload server for the full application: the preview serves the last build, and warns when that build does not match the current commit. `npm run dev` starts Next's development server without the Worker's bindings, so API routes that need configuration or storage refuse. It is useful only for screens that call no API, such as `/` and `/demo`.

## What the browser suite covers

The browser suite runs the built Worker in local workerd with real Durable Object storage, alarms and Queue consumption. It covers:

- the keyless demo, which makes no API or outbound request
- the research workflow: study creation, participant-link exchange, consent, interview, saving, background analysis, researcher recovery and review, pause and resume, exploration, and export
- researcher preview, which creates no research records or jobs
- analysis controls from the keyboard, and retries that race the automatic job
- participant navigation, including a browser whose `sessionStorage` is unavailable or full
- voice input set to off or to the participant's device
- projects and the study list

Outbound requests from the Worker are proxied through the test server. Only the synthetic provider fixture answers; every other destination is refused and recorded. These tests verify application behavior, not live provider availability or model quality.

Production logs are allowlisted JSON and never contain prompts, keys or bodies. A `workspace.store` event with `reason: corrupt-record` means a stored record did not decode and was left unchanged. It is not an outage (`reason: unavailable`) and will not resolve by retrying.

## Run the paid live-provider smoke test

Live-provider compatibility is a separate, paid check that the fixture suites cannot make. `tests/smoke/provider-provenance.smoke.test.ts` runs one real synthesis call for a single provider and confirms the served response names a model. It builds the adapter on the provider's own API in test code, not through a gateway.

Set `SMOKE_EXPLORATION=1` to add one exploration call; authorize 2 paid calls for that opt-in. Each test allows one HTTP attempt, disables automatic retries and uses synthetic interviews only:

```bash
SMOKE_PROVIDER=gemini GEMINI_API_KEY=... npx vitest run --config tests/smoke/vitest.config.mts
```

It refuses to run with more than one provider credential present, writes nothing, and prints only provider, requested and served model, and a failure class.

## Releases and deployment

Pushes to `main` deploy nothing. The maintainer deploys each release with the installer, staging first, after the full local release check on a clean checkout of the release commit (see [Maintained instance](operations/installer.md#maintained-instance)).

For ordinary updates, use a reviewed pull request and require CI before merging to `main`. To release, run `npm run check:cloudflare` on a clean checkout of the release commit. Then run `npm run setup:cloudflare -- update` for staging, check it, and then production. `update` runs `verify` itself.

This branch is 6.0 in development. 5.4.6 is the last release that also ran on Node or Vercel with Upstash Redis, and the last with hosted researcher accounts.

Release notes are in [`docs/releases/`](releases/). The [operator runbook](operations/runbook.md) says which procedures have run against a real account and which have not. Use the [runtime checks](../README.md#check-a-running-instance) for current health.

## Provider API and model contract

Each provider has a first-class native adapter, called through the installation's own Cloudflare AI Gateway on the provider's native path:

- Google Gemini uses [`@google/genai`](https://ai.google.dev/gemini-api/docs/libraries) and the Interactions API with `store: false` and a JSON response schema.
- Anthropic Claude uses [`@anthropic-ai/sdk`](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript), the Messages API, and native structured output through `output_config.format`.
- OpenAI uses the official [`openai`](https://github.com/openai/openai-node) SDK, the [Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses), strict structured output, and `store: false`.
- OpenRouter uses the official [`@openrouter/sdk`](https://openrouter.ai/docs/client-sdks/typescript/overview) stable Chat API. Its routing policy sets strict JSON Schema, `require_parameters`, `data_collection: "deny"`, zero-data-retention (`zdr`), and no model fallback.

OpenRouter is a routing service. Interview content is sent to the selected upstream inference endpoint under the researcher's OpenRouter account. The application records the OpenRouter adapter, requested model, resolved response model and routed upstream provider in generation provenance. Provenance is written server-side when the queued analysis attaches its result; the browser never supplies it. Privacy and structured-output routing constraints can make some models unavailable. The application reports that as a provider error instead of silently relaxing the policy.

No adapter sends sampling parameters (`temperature`, `top_p`, `top_k`), repairs a response, switches model or falls back to another provider. A Claude refusal fails the call even when the returned text would match the schema.

### Reasoning effort

The operation and the study decide how much a model reasons, never the model. A greeting and a conversation turn run at `low`, because a participant is waiting; a study's "Interviewer reasoning" setting raises its turns to `medium`. Analysis (synthesis, aggregate, exploration, follow-up studies) is queued and always runs at `medium`. Each adapter sends that one value in its provider's field. OpenRouter gets it only for the models study setup offers: OpenRouter refuses a request with a parameter the model's endpoints do not take, so a custom slug runs at the model's own default. Claude Haiku 4.5 is no longer offered; a study saved with it runs without thinking, because the model takes no effort setting.

### Default models

The defaults shown in study setup are `gemini-4-hydrogen`, `claude-sonnet-5-5`, `gpt-6.2-sol`, and `openai/gpt-6.2-sol`. A study stores its provider and model explicitly; adapters take them as arguments and read nothing from the environment.

The model lists in `src/types.ts` are what study setup offers and the defaults. They are never a gate. Saving a study checks only that the provider is one this version supports and that the model id is well formed: a non-empty id of at most 200 characters, or for OpenRouter a bounded `provider/model` slug that is not `openrouter/auto`. A stored study is not validated again when it is read, so a release that drops a model from a list does not stop studies, links, queued analysis or recorded provenance that use it. A model the provider no longer serves fails as that provider's error, through the same path as any provider rejection. Reading a stored study keeps only the configuration fields the running version knows (`src/lib/studyConfigFields.ts`), so removing a field needs no migration.

- GPT-6 Luna is available as a lower-cost OpenAI choice.
- OpenRouter offers curated entries plus a bounded `provider/model` slug. It does not support `openrouter/auto` or promise that every catalog model satisfies this application's strict-schema and zero-data-retention requirements.

## Project structure

```text
src/
├── app/                 Next.js pages and API routes
│   ├── api/             Auth, studies, links, interviews, synthesis, projects and operator routes
│   ├── demo/            Keyless scripted demo
│   └── p/               Opaque participant-link entry (/p/<code>, rewritten in next.config.js)
├── components/          Researcher and participant UI
├── lib/                 Auth, storage, provider and validation logic
├── services/            Browser-side API clients
├── store.ts             Participant/researcher client state
└── types.ts             Shared domain types

cloudflare/              Worker entry, Durable Object workspace, analysis Queue consumer, OpenNext wrapper
scripts/cloudflare/      Build, release check, deploy, installer (setup:cloudflare) and operator CLI
scripts/check-setup.mjs  Redacted setup diagnostics (npm run setup:check)
scripts/check-sync-artifacts.mjs  Fails the check gate on iCloud sync-conflict copies
docs/                    Research, self-hosting and development guides
docs/operations/         Installer guide and operator runbook
docs/design/             The decided design direction
docs/releases/           Release notes
skills/                  Agent skill for installing and operating a Cloudflare instance
tests/                   Unit, Workers, artifact, restart, installer and browser regressions
wrangler.jsonc           Cloudflare Worker template (installations are generated from it)
```
