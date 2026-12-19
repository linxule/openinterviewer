# OpenInterviewer agent guide

This is the canonical repository guide for coding agents and contributors. `README.md` and the guides it links in `docs/` own product, setup, environment, and operator guidance. Keep this file focused on code navigation, trust boundaries, and verification; do not copy volatile deployment IDs, model availability claims, or test counts into it.

## Purpose

OpenInterviewer is a vessel for a researcher's vision: it helps them run the best AI-assisted interviews and analysis they can, with participants who are kind enough to take part. Put these tests to every feature, refusal, stored record and sentence on a screen:

- **The researcher's study, not ours.** They answer to their ethics board and their institution. The app does not audit them, ask them to confirm or justify, lecture them, or put its own words in front of their participants. It stores plainly what happened, so their methods section can say it, and gets out of the way.
- **A study is made of blocks the researcher composes**: consent clauses, the guide, the interviewer's instructions, the models, the codebook. The app ships defaults they can see, change or remove, never walls or one-off switches. Stored words are theirs; nothing rewords them.
- **The participant gave their time freely.** Nothing wastes or loses it, they are told things in plain words, and a fault on our side or the researcher's is not theirs to recover from.
- **The researcher owns the files.** Everything they collected and made leaves the installation in formats that need no platform to read.
- **Effort goes to the interview and the analysis**, not to ceremony around them. Prefer the design that removes the need for a check over a better-worded check, and when a safeguard is removed, do not put a smaller one in its place.

## Start here

1. Run `git status --short --branch` and preserve unrelated work. The local `.claude/` directory is user-owned unless the user explicitly puts it in scope.
2. Read the relevant implementation and its paired tests before editing. Do not infer current production state from source code.
3. Use Node 24.22+ (`.nvmrc` is `24.22.0`) and npm. `package-lock.json` is authoritative.
4. For Next.js behavior, consult the version-matched guides in `node_modules/next/dist/docs/`; this is Next.js 16, not an older App Router contract.
5. Never use production credentials, real participant content, or a writable production database for tests.

## Design rules

Use these to decide where a change belongs. They apply to every change, and a change that needs to break one says so in its description.

1. One deployment shape. An installation is one Cloudflare Worker with one Durable Object. Do not add a second target, storage backend, mode or transport: a branch on "which kind of installation is this" is the defect.
2. A rule lives in one place that cannot be skipped. A check repeated in every route belongs in the layer every route passes through. If each route needs a test to prove a gate ran, the gate is in the wrong place.
3. Make the wrong state unwritable before testing for it. Many near-identical test cases, a manifest that tracks other files by name, a field that exists so one layer can re-check another, a script that polices a convention: each marks a rule kept by vigilance. Replace it with a type, a closed union or a single function. A good change deletes tests because the case can no longer occur, and keeps one test that fails when the rule is broken.
4. Let the platform own what it already does. Before writing sign-in, sessions, secret handling, rate limiting, scheduling, backup or an install step, check whether Cloudflare provides it. Write security code by hand only where nothing on the platform can express the rule: participant links and sessions, consent bound to the text a participant read, exact budgets.
5. Keep no copy of something that changes elsewhere. Model ids, model capabilities and provider limits belong to the provider: read them from its listing at run time and cache them. Keep only the rules no listing states, such as a privacy rule and a default. Never use such a copy as a gate: the model lists in `src/types.ts` are what the study form offers, and a model the provider does not serve is reported by the provider. Send a provider one value chosen by the operation, not a per-model special case.
6. The researcher owns the files. Research records, consent records and analysis results live in the installation's own store and leave through an export in open formats that needs no OpenInterviewer code to read. A platform feature may be a convenience (recovery, logs); it is never the only copy or the only way out.
7. Configurable must not mean weakenable. A privacy setting travels with every request the app makes, so a dashboard switch cannot turn it off. A surface for a researcher's own agent changes settings and returns links; it never accepts, returns or relays a secret, and it returns participant text only when the researcher has turned that on.
8. Clean breaks. No compatibility layer for an old client, an old response shape or a removed option, and no version stamp that has one value and no reader. A stored record is read by projecting it onto the current shape (fields this version does not know are dropped in one place, never refused); a change that needs more than that migrates stored data once by a tested upgrade. Delete what is unused, documents included; git history is the archive.
9. Comments state what the code guarantees or why. They do not narrate history or cite a ticket, a review or a specification id.
10. Check the primary source. Platform and provider behaviour changes faster than anyone's memory of it: read the current documentation or call the listing endpoint before building on a claim. A mock cannot show that a provider accepts a request: a change to what an adapter sends is confirmed by a live call, with small models and synthetic data, covering a greeting and a conversation turn as well as analysis.
11. Record, don't gate on the researcher's behalf. The researcher handles their data under their own guidelines. A refusal that only the researcher can hit, on their own data, with no integrity consequence, is ceremony: store the fact, export it, and let them decide. Keep the refusals that stop someone else (sign-in, link authority, participant spend limits) or protect integrity (idempotency keys, revision compare-and-set, size bounds, a participant's session pinned to the revision they consented under). The same test applies to a hash, a receipt, a frozen copy or a signature: keep it when a reader acts on it to prevent a real fault or a methods section needs it, delete it when it verifies what the same code just produced.
12. Trust what the app stored. Validate input once, where it is written. Do not re-validate a stored record against anything a release can narrow, do not load the same thing twice in one request, and do not have one layer compare its copy with another layer's: have one layer own the value.
13. Focus that follows an awaited reply moves in the commit that draws it: ask for it with the change through `useFocusNext` (`src/components/ui/focus.ts`), or in a layout effect, never in a passive effect, which runs a task later with focus left on the page.
14. Every state the store can reach restores from its own backup. A deletion or a cleanup removes every row that names what it removes, or waits while one does; it never leaves a reference the importer refuses. A test of such a step ends with the importer's own check (`danglingReferences` in `cloudflare/workspace/operator.ts`) finding nothing, not with a copy of it.

## Writing a change

What reviews of this codebase keep finding. Check a change against it before handing it over.

- Search before adding. A helper, constant, list, type or response body probably exists: `src/lib/digest.ts`, `src/lib/byteSize.ts`, `src/lib/noStoreJson.ts`, `src/lib/storeResponses.ts`, the state and reason arrays in `src/lib/storage/types.ts`, the reasoning rule in `src/lib/providers/shared.ts`. A set of allowed values is a `const` array the type derives from.
- Delete as you go. When a change makes a function, constant, error code, outcome, parameter, type member, translation string, doc paragraph or test dead, remove it in the same change, and search `src/`, `cloudflare/`, `scripts/`, `tests/`, `docs/`, `README.md`, this file and the allowlists in `src/lib/requestLog.ts` for its name.
- No optional parameter every caller passes, no default nobody reaches, no `?? x` on a required field, no fallback to an environment variable nothing sets.
- No function that returns constants or only forwards, no field derivable from another, no branch identical to its fall-through, no two functions that differ in a word.
- A schema reaches a provider in that provider's dialect, including behind OpenRouter (`wireSchema`).
- Tests cover behaviour a user, a script or the store can observe, in a few sharp cases. Route tests use `tests/fixtures/workerRuntime.ts` (everything real except the scripted object, whose handlers are typed by the store's method names). Never mock the module under test or a module that does not exist. No test scans source text or lists other tests' titles. When a behaviour is fixed or removed, the failing test comes first and is seen to fail.
- The Worker and the Durable Object are deployed together but not at the same instant: an old object can serve a new Worker for minutes. A change to a method's arguments or results in `cloudflare/workspace/**`, to `rpcTypes.ts`, or to the input builders and closed reply tables in `src/lib/storage/durableObject.ts` states what each side does with the other's old shape.

## Sources of truth

- Product journeys and privacy boundaries: `README.md`; research workflow: `docs/research-guide.md`; installation: `docs/install.md`; verification, release and provider contract: `docs/development.md`
- Contributor workflow: `.github/CONTRIBUTING.md`
- Commands and dependency versions: `package.json`
- Deployability contract: `scripts/check-setup.mjs`
- Installer contract and operator runbook: `docs/operations/installer.md`, `docs/operations/runbook.md`
- CI gates: `.github/workflows/ci.yml`
- Shared domain shapes: `src/types.ts`
- Design system, vocabulary and laws: `docs/design/SYSTEM.md`; the parts are in `src/components/ui/` and shown at `/dev/system` under `next dev`. The mechanical laws are lint-enforced in `eslint.config.mjs`; each law's message names the section of the design docs it keeps.

Production is external state. Verify it through the deployment provider and public readiness endpoints; do not preserve a live snapshot in repository guidance.

## Product surfaces

- Public landing: `src/app/page.tsx` -> `src/components/Landing.tsx`
- Keyless synthetic demo: `src/app/demo/page.tsx` -> `src/components/DemoSimulation.tsx`
- Self-host guide: `src/app/self-host/page.tsx`
- Researcher workspace: `src/app/(researcher)/{studies,projects,installation}` and `/api/rpc`, `/api/studies/[id]/{try,ask,followup,stimuli}`, `/api/export/{studies,projects}/[id]`, `/mcp` (`src/app/mcp/route.ts`, `src/lib/mcp/`)
- Participant link entry and conversation: `src/app/p/page.tsx` (serving 43-character `/p/<code>` links through a rewrite in `next.config.js` so the client router's state and request headers never hold the code), `src/app/p/interview/page.tsx`, and `src/app/p/api/*` (including `/p/api/stimulus` for revision-pinned HTML prototypes)

`/demo` is component-memory-only: it performs no authentication, API, provider, or persistence request.

## Architecture map

### Deployment and request authority

- Configuration and readiness: `src/lib/deploymentConfig.ts`, `src/lib/appBaseUrl.ts`
- Participant-cookie contracts: `src/lib/auth.ts`
- Researcher sign-in and page protection: Cloudflare Access RS256 JWT verification (`Cf-Access-Jwt-Assertion` verified against `<team>.cloudflareaccess.com/cdn-cgi/access/certs`, `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` in `src/lib/accessAuth.ts`, `src/proxy.ts`, and `src/lib/researcherActor.ts`; loopback-only dev JWKS in `src/lib/accessDevJwks.ts`)
- Worker invocation context, admission identity and the not-ready gate: `src/lib/runtime/`
- Operator credential and routes: `src/lib/operatorAuth.ts` (requires both `OPERATOR_TOKEN` and a Cloudflare Access service-token assertion for `CF_ACCESS_OPERATOR_AUD`), `src/app/api/operator/`

There is one deployment shape. An installation is one Cloudflare Worker behind Cloudflare Access on a custom domain (`workers.dev` disabled), one SQLite-backed Durable Object holding every research record, a Queue for analysis, and the installation's own provider keys, sent through the installation's own Cloudflare AI Gateway. Configuration validation is always strict: it never depends on `NODE_ENV`.

### Storage

- The research-store port, analysis protocol and the Durable Object client: `src/lib/storage/` (`types.ts`, `methods.ts`, `analysisProtocol.ts`, `resolve.ts`, `durableObject.ts`). `durableObject.ts` validates every RPC reply against a closed status table; a reply outside the table is `unavailable`, or `ambiguous` for a mutation that may have committed
- Store outcomes as HTTP responses: `src/lib/storeResponses.ts`; held-workspace responses: `src/lib/canonicalStudy.ts`
- Study and project exports: `src/lib/export/v6/` and `src/app/api/export/{studies,projects}/[id]/route.ts`
- Worker entry (OpenNext wrapper, Queue handler): `cloudflare/worker.ts`; it strips the reserved `x-openinterviewer-internal-*` headers from every request before OpenNext with `cloudflare/internalHeaders.ts`, and sends every page marked `no-transform` and gzipped by the Worker (`cloudflare/untransformed.ts`), so the edge adds no script a zone setting injects (Web Analytics, an in-page agent bridge)
- `WorkspaceStore` Durable Object and its domain modules (Schema 8, people/access, projects, study revisions, prototype stimuli, participant links, server-turn conversation, imported transcripts, queued reading & cross-case runs, passages, memos, single-alarm scheduler, export snapshots, maintenance/backup/import, participant and researcher AI budget windows): `cloudflare/workspace/`
- Queue consumer and queued provider execution policy: `cloudflare/analysis/`
- Operational backup format (Format 8, importing Formats 1..8): `src/lib/backup/format.ts`

The Worker-only graph (`cloudflare/analysis/consumer.ts`, `cloudflare/workspace/WorkspaceStore.ts`) must never reach Next.js; `scripts/cloudflare/check-import-boundary.mjs` enforces this. Durable Object state changes that must happen together (rows, mutation sequence, alarm) happen in one storage transaction; never split them across RPC calls.

Queued analysis never retries a provider request automatically: the SDK retry policy is zero, a request that may have reached the provider (timeout, network loss, HTTP 5xx after start) becomes `recovery-required`, and only a researcher action with an `Idempotency-Key` and the expected generation starts another paid attempt. Keep Queue messages identifier-only.

### Participant and AI flow

- Opaque participant links, server-turn sessions, and revision-pinned HTML prototype stimuli: `cloudflare/workspace/conversation.ts`, `src/lib/stimulus/`, `/api/studies/[id]/stimuli`, and `src/app/p/api/*` (`/p/api/stimulus`)
- Researcher `/mcp` Code Mode surface (`search` and `execute` over `WorkspaceMethods`, Export v2 snapshots, and packed skills): `src/app/mcp/route.ts`, `src/lib/mcp/`, `skills/`
- Participant voice input and spoken interviewer questions: `src/lib/voice/` (browser recording to 16 kHz WAV, browser dictation, local-only device dictation, and local/provider spoken interviewer playback), `src/lib/transcription/workersAi.ts` (Workers AI for `'installation'`) and `src/lib/transcription/providerAudio.ts` (Cloudflare AI Gateway for `'provider'`) with `src/app/p/api/transcribe/route.ts`, plus `src/lib/speech/synthesizeSpeech.ts` with `src/app/p/api/speak/route.ts` and `src/app/api/studies/[id]/speak/route.ts` (Cloudflare AI Gateway)
- Interview languages and participant text: `src/lib/i18n/` (`languages.ts` is pure and shared with the Durable Object; `messages/en.ts` is the source every translation must match)
- Bounded request parsing: `src/lib/requestBody.ts`
- Providers and prompts: `src/lib/providers/`, `src/lib/prompts/`, `src/lib/ai.ts`
- The 6.0 interviewer turn: `interviewerTurn` in `src/lib/ai.ts` over each adapter's one `structured` call (the provider's schema dialect, the served model, never a retry), the prompt from `buildInterviewerPrompt` in `src/lib/prompts/interview.ts`. Every turn records `RELEASE` (`src/lib/release.ts`), a build-time constant from `scripts/release.cjs` that every bundler defines: `next.config.js`, the wrangler bundle in `scripts/cloudflare/build.mjs`, and each vitest config that runs source. "Try it" (`src/app/api/studies/[id]/try/route.ts`) runs the same turn on an unsaved draft after `validateProtocol`, charged to the researcher budget and stored nowhere
- Provider endpoints (explicit per-adapter endpoints on the installation's Cloudflare AI Gateway with the exact `cf-aig-*` header set, route resolution shared by readiness, the fetch path and the Queue consumer, refused SDK environment overrides): `src/lib/providers/endpoint.ts`
- Provider result validation/errors: `src/lib/providerValidation.ts`, `src/lib/providerErrors.ts`
- Evidence citation matching (render-time classification; verdicts never stored): `src/lib/evidence.ts`
- Readings, passages, cross-case comparisons and transcript exploration: `src/lib/reading/`, `src/lib/exploration/`, `cloudflare/workspace/{analysis,passages,memos}.ts`, and `src/app/api/studies/[id]/{ask,followup}/route.ts`
- Participant limits: `src/lib/rateLimit.ts`; the researcher AI budget (`RESEARCHER_AI_POLICY`, charged before every researcher-initiated provider call): `src/lib/researcherAiBudget.ts`
- Browser API clients: `src/services/{participantApi,participantHeaders,researcherRpc}.ts`

The participant sequence is link entry (`/p/api/enter`) -> signed consent offer -> `/p/api/consent` (starts session under the offered study revision and sets the HttpOnly participant session cookie) -> `/p/api/turn` (saves each answer before calling the model) -> conclusion or `/p/api/finish` -> queued reading in `analysis_runs`, executed in the background by the Queue consumer.

## Non-negotiable invariants

- Browser-supplied study configuration, provider/model choice, identity, timestamps, synthesis, and ownership are untrusted.
- Researcher requests verify `Cf-Access-Jwt-Assertion` (RS256, `CF_ACCESS_AUD`) to a person email; operator routes verify an Access service-token assertion (`CF_ACCESS_OPERATOR_AUD`) plus `OPERATOR_TOKEN`; participant sessions use `PARTICIPANT_TOKEN_SECRET`. Never mix person tokens, service tokens, and participant cookies.
- Participant URLs contain only opaque high-entropy codes. Do not put study configuration or reusable bearer credentials back in URLs or browser storage.
- The non-secret participant session selector must accompany participant API calls so parallel tabs remain isolated.
- Consent is bound on the server to the study revision and language offered to the participant (`sessions` in SQLite).
- Voice transcription runs only for a study whose `voice` is `installation` (Workers AI directly, never through AI Gateway) or `provider` (the study's provider over Cloudflare AI Gateway with the six `cf-aig-*` headers: `gemini-3.5-transcribe` or `gpt-transcribe`), after participant session verification and admission (`transcribe` operation). Neither audio nor transcript is stored or logged.
- Voice modes are `off`, `installation`, `provider`, `browser` and `device`. Device needs no server capability. Its mic is gated by local pack availability; every recognition uses `processLocally = true`, never a remote fallback. Terminal device failures hide the mic for the participant session. `SPEECH_TAGS` in `src/lib/voice/useVoiceInput.ts` is the single speech-tag table (Chinese needs manual Chrome verification).
- Spoken interviewer questions (`interviewerVoice`) are `off`, `provider`, and `device`. `'provider'` admits stored interviewer turns through `WorkspaceStore.admitSpeech` (and researcher rehearsal through `/api/studies/[id]/speak`) and synthesizes audio once via Cloudflare AI Gateway with the six `cf-aig-*` headers (`gemini-3.8-flash-lite-tts` WAV or `gpt-audio-1.5` MP3); `'device'` uses local browser `SpeechSynthesis` with `localService === true` only (shared sentence chunking and voice matching in `src/lib/voice/localSpeech.ts`) and never falls back to a remote voice.
- Ephemeral prototype snapshots (`stimulusImage`, `<= 256 KiB` decoded PNG/JPEG/WebP checked by magic bytes) travel on `/p/api/turn`, `/api/studies/[id]/try`, and `/mcp` `tryStudy` as single-turn visual context for multimodal interviewer turns (`gemini-4-*`, `claude-*-5*`, `gpt-6*`, `openrouter`), and are never persisted or replayed as images.
- Protocol deploy skew: `createDurableWorkspaceMethods.saveRevision` calls `saveRevisionV8` first so a 6.6 Worker can both set and turn back off 6.6 protocol fields (`interviewerVoice`, `voice: 'provider'`, HTML `observeInteractions`), falling back to `saveRevisionV7`/`saveRevision` only on missing-method from an older DO when no 6.6 fields are set, while older `saveRevision`/`saveRevisionV7` fail closed with `unavailable` if the current revision holds 6.6 fields.
- Researcher practice ("Try it") may call the real provider on a validated draft, charged to the researcher budget, and must never persist or increment study results.
- Study revision, link status, ownership, consent, rate limits, and storage uncertainty fail closed.
- Provider requests go only to the installation's Cloudflare AI Gateway on each provider's native path, carry exactly the six `cf-aig-*` headers, and record `aiTransport: 'cloudflare-gateway'`. Without valid gateway settings the Worker is not ready and sends nothing; a stored record without `aiTransport` ran direct (5.x).
- AI/provider failure is an error. Never substitute a plausible research response, reading, or greeting.
- Session finish, turn recording, and study revision saving remain atomic and idempotent under retries and concurrency.
- Project membership governs study access (`owner`, `write`, `read`) and never participant link authority. Moving a study between projects does not advance study revision. Project export requires its distinct final marker, not an inner study marker.
- Saving a protocol change writes a new revision. Links keep working; open interviews keep the revision they consented under.
- Each job (`interview`, `reading`, `crossCase`, `explore`) defaults to the revision's configured provider and model — never a hard-coded model override — while researcher `reading` and `crossCase` runs may explicitly request a contrasting provider and model; every run records both the requested model and, when reported, the served model.
- Transcript exploration ("Ask about whole transcripts") uses the exact selected raw corpus, never a sampled or summary-only substitute, reserving a durable attempt before provider execution. A selected interview that cannot be read stops the question before anything is reserved or charged, and is named. Located quotes are not semantic-entailment verdicts.
- Pausing collection changes access, not protocol revision. Study deletion fences late content writes and removes live derived artifacts.

## Change map and focused gates

| Area | Primary paths | Minimum focused verification |
| --- | --- | --- |
| Public demo | `DemoSimulation.tsx`, `app/demo`, demo tests | accessibility unit test + `npm run test:e2e:cloudflare` |
| Configuration/setup | `deploymentConfig.ts`, `scripts/check-setup.mjs`, docs | config and setup tests + `npm run test:setup` |
| Auth/participant authority | `accessAuth.ts`, `operatorAuth.ts`, `auth.ts`, `proxy.ts`, `src/app/p/api/` | matching auth/participant tests + `npm run test:cloudflare` + `npm run check` |
| Providers/provenance | `providers/`, `prompts/`, `ai.ts`, `cloudflare/analysis/` | provider/endpoint/fault tests + `npm run test:cloudflare` + `npm run check` |
| Conversation, reading and export | `cloudflare/workspace/{conversation,analysis,exports}.ts`, `src/lib/export/v6/` | worker conversation/reading/export tests + `npm run test:cloudflare` + `npm run test:e2e:cloudflare` |
| Structured request logs | `src/lib/requestLog.ts`, `providerErrors.ts`, API catch sites | `requestLog.test.ts` + `providerErrors.test.ts` + health/config contract tests |
| Participant headers | `src/services/participantHeaders.ts`, `participantApi.ts` | `participantHeaders.test.ts` + participant route suites |
| Researcher UI | components, services, page entry | paired component/API tests; inspect 375px when layout changes |
| Runtime/storage | `cloudflare/`, `src/lib/runtime/`, `src/lib/storage/`, `researcherContext.ts` | `npm run test:cloudflare` + `npm run typecheck` + `node scripts/cloudflare/check-import-boundary.mjs` + `npm run check` |
| Artifact, installer and operations | `scripts/cloudflare/`, `wrangler.jsonc`, `src/app/api/operator/`, `docs/operations/` | `npm run build:cloudflare` + `npm run test:cloudflare:artifact` + `npm run test:e2e:cloudflare` + `npm run test:setup:cloudflare` |
| Design system | `src/components/ui/`, `src/app/globals.css`, `src/fonts/`, `eslint.config.mjs` | `tests/unit/ui.*.test.tsx`; new visual vocabulary is added as a primitive here, never inline in a screen; changes follow `docs/design/SYSTEM.md`; `node docs/design/contrast.mjs` after a token change |

Every test tier is credential-free except the smoke tier.

`tests/unit/` runs under the base vitest config (jsdom) and mirrors the security or product boundary it protects; prefer a realistic regression at that boundary over snapshots of implementation detail. Route tests named `*.cloudflare.test.ts` or `*.durable.test.ts` run the real configuration, readiness gate, authentication, request context and Durable Object client, with only the object behind `WORKSPACE_STORE` scripted. Do not `vi.mock` an internal module that contains the behaviour under test; `scripts/check-mock-targets.mjs` fails the gate when a test mocks a module that does not exist, because such a mock passes without checking anything.

`tests/workers/` runs inside workerd through `@cloudflare/vitest-plugin` (`tests/workers/vitest.config.mts`, `cloudflare/test/`) with the same wrangler and workerd pins as production; it owns the Durable Object, scheduler, fault-cut and provider-request-count claims. `tests/cloudflare-artifact/`, `tests/cloudflare-restart/` and `tests/e2e-cloudflare/` run the built bundle in `dist/cloudflare/artifact` (never a separate development build) through wrangler's test harness; outbound requests are proxied through Node, where only synthetic provider responses answer and every other destination is refused and recorded. Do not mock internal save/analyze APIs in the browser journeys: they must exercise transcript persistence, queued analysis and researcher recovery across that boundary. The launchers of those lanes (`tests/cloudflare-artifact/harness.ts`, `tests/e2e-cloudflare/server.mjs`, `tests/cloudflare-restart/runner.mjs`) remove credential-like environment variables from their own process before wrangler is loaded and print the removed names, never values; the restart runner is also spawned with an allowlisted environment. `npm run check:cloudflare` removes them from every lane's environment and the build's, and prints the names once. The Worker under test receives only the synthetic bindings its launcher passes. One rule defines "credential-like" for all of them: `CREDENTIAL_NAME` in `scripts/cloudflare/credential-env.mjs`. `tests/setup-cloudflare/` exercises the installer against fake cf and Cloudflare API boundaries. `npm run check:cloudflare` runs every lane against a clean commit (untracked files that are not ignored count as dirty) and writes the receipt that `npm run deploy:cloudflare` verifies.

`tests/smoke/` is the paid tier and is excluded from `npm run check`: `tests/smoke/vitest.config.mts` runs one live `synthesizeInterview` through the real adapter, built in test code on the provider's own API, to confirm the served response names a model. It is gated on `SMOKE_PROVIDER`, refuses if any other provider credential is present, reads no gateway setting, constructs no store client, and reports metadata or a failure class only. Run it when a provider adapter, SDK, or the provenance requirement changes; fixtures cannot establish live-provider compatibility.

## Canonical commands

```bash
npm ci
npm run check
npm run test:setup
npm run test:cloudflare
npm run build:cloudflare
npm run test:cloudflare:artifact
npm run test:cloudflare:restart
npm run test:e2e:cloudflare
npm run test:setup:cloudflare
npm run check:cloudflare
git diff --check
```

After multi-surface or security-sensitive changes, run `npm run check:cloudflare` rather than only the focused test.

## Local and generated paths

- Preserve `.claude/` unless explicitly authorized; it is not part of the application contract.
- Never commit or print `.env*.local` or `.dev.vars`.
- `.open-next/`, `.wrangler/` and `dist/cloudflare/` are generated. `npm run build:cloudflare` refuses to build while any `.env*` or `.dev.vars*` file other than the `.example` templates is in the repository root, because OpenNext would inline its values into the Worker.
- `.next/`, `next-env.d.ts`, `tsconfig.tsbuildinfo`, `playwright-report/`, `test-results/`, and `node_modules/` are generated.
- Keep the Next-managed block in `CLAUDE.md`; `next dev` may restore it.
- The checkout lives in iCloud Drive, which leaves sync-conflict copies named `<file> 2.<ext>` anywhere, including `.next/types/` and `tests/`. `npm run check` starts with `scripts/check-sync-artifacts.mjs`, which fails on any such file; delete them, never commit them.

## Definition of done

- Preserve unrelated dirty files and review the scoped diff.
- Add or update the smallest realistic regression for changed behavior.
- Run focused verification, then the proportional full gate.
- Update `README.md`, the `docs/` guides it links, and this guide only when their contracts actually changed.
- Report remaining operational or migration caveats explicitly.
- Do not commit, push, merge, deploy, rotate credentials, or mutate external data without user authorization.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
