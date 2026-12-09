# Contributing to OpenInterviewer

Thanks for improving OpenInterviewer. This application handles research consent, participant transcripts, researcher credentials, and provider-backed analysis, so small-looking changes can cross important trust boundaries.

Read [`AGENTS.md`](../AGENTS.md) first for the architecture map, security invariants, and area-specific tests. Use [`README.md`](../README.md) and the guides it links for product behavior and setup.

## Local development

Use Node 24.22+ (24.x) or 26.12+ (26.x) and npm.

Typechecking uses TypeScript 7 through the `@typescript/native` npm alias. The
`typescript` alias supplies the TypeScript 6 API needed by ESLint and Next.js
tooling; keep both aliases when updating the compiler.

To run the application on your computer without any account or credentials, follow [Run the application locally](../docs/development.md#run-the-application-locally).

Never commit credentials or real participant content. Use synthetic fixtures only.

## Making a change

1. Inspect `git status` and preserve unrelated work.
2. Read the implementation and the tests protecting the same boundary.
3. Keep the change narrow; avoid mixing dependency, architecture, and visual refactors without a reason.
4. Add a realistic regression for behavior changes.
5. Update documentation only when a user, operator, or code contract changed.

For visual changes, inspect the actual page at desktop and 375px. For participant, auth, storage, or provider changes, test failure and retry paths as well as success.

## Verification

Run the focused test while iterating, then the repository gate:

```bash
npm run check
npm run test:setup
npm run test:cloudflare
git diff --check
```

`npm run test:cloudflare` runs the Durable Object, scheduler and Queue tests inside local workerd. Run it for any change to authority, storage, completion or provider execution.

For completion, synthesis, persistence, or export changes, run the browser journeys as well as focused unit tests:

```bash
npx playwright install chromium
npm run build:cloudflare
npm run test:cloudflare:artifact
npm run test:e2e:cloudflare
```

The journeys run the built Worker with real save and analysis handlers and real Durable Object storage, including recovery after analysis fails. Mocking each service independently can hide incompatible contracts. Provider HTTP responses are synthetic, so no provider key or paid request is needed.

Before a release, or after a change that crosses several of these areas, run `npm run check:cloudflare` on a clean checkout. It runs every lane against one built artifact.

## Pull requests

Describe:

- the user-visible or trust-boundary outcome;
- the focused regression added;
- the full verification run;
- any migration, rollout, privacy, or operational caveat.

Do not include secrets, provider responses containing participant data, or production database output in issues, logs, screenshots, or pull requests.

## Credit and provenance

When a change builds on a contributor's fork, prototype or feedback, name and
link the contributor and original work in the pull request, release notes and
[the acknowledgments](../docs/acknowledgments.md). Distinguish reused code from interaction
design or product ideas.

When importing code, preserve its authorship and license notices, and retain
the original commit reference (for example, with `git cherry-pick -x`). For
genuinely co-authored commits, use the contributor's preferred name and
GitHub-linked email in a `Co-authored-by` trailer, following
[GitHub's guidance](https://docs.github.com/en/pull-requests/how-tos/commit-changes/creating-a-commit-with-multiple-authors).

Add missing acknowledgments in a follow-up commit rather than rewriting
published release history just to add credit.
