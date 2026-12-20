---
name: openinterviewer-cloudflare
description: Install, update, back up or verify an OpenInterviewer installation on Cloudflare (one Worker, its workspace store Durable Object, an analysis Queue and its own AI Gateway) by running the repository's installer and operator CLI. Use when someone asks to deploy, install, set up, update, upgrade, redeploy or check OpenInterviewer on Cloudflare or Workers. Not for DNS changes or deleting infrastructure.
---

# OpenInterviewer on Cloudflare

You run the repository's installer (`npm run setup:cloudflare`) and operator CLI (`npm run operator:cloudflare`). Never use another way to deploy or change an installation.

Read the document for the task before you act:

- first installation: `docs/install.md`
- every installer command, option, refusal and exit code: `docs/operations/installer.md`
- updates, backups, restores, maintenance states, keys, Access service tokens, readiness codes and deleting an installation: `docs/operations/runbook.md`
- moving an installation from 5.4.x: `docs/operations/upgrade-to-6.md`

## Hard rules

- Get the person's explicit go-ahead before any action that touches their Cloudflare account, creates billable resources, deploys or uses a provider key. `plan` and `verify` are read-only and need none.
- Never delete resources, change DNS or custom domains, replace secrets or the recovery epoch, change the jurisdiction or make a paid provider request unless the person asks for that specific action.
- Pass secrets only on standard input with `--secrets-stdin`, or let the person type them at the hidden prompt. Never put a secret in a command-line argument, a file in the repository, a log or a chat message. Fetch a secret only when the person asks you to. Never read the operator token or service token files.
- `CF_AI_GATEWAY_ADMIN_TOKEN` and `CF_ACCESS_ADMIN_TOKEN` go in the installer's environment only.
- Deploy or roll back only with installer `update` from the checked release. Do not use bare `cf deploy`, switch Worker versions directly, or edit the Worker in the dashboard: those operations skip the installer checks for the artifact and the recovery epoch.
- Use the existing `cf auth login` session (`node_modules/.bin/cf auth whoami` shows it) or a `CLOUDFLARE_API_TOKEN` the person already set. If there is neither, ask the person to run `node_modules/.bin/cf auth login`. If the session reaches several accounts, ask which one and pass `--account-id`.
- Treat every refusal as a reason to stop and ask: a collision, drift, a resource the installer cannot show it created, or a gateway that breaks the policy. Never delete, rename, adopt or correct something to get past one.
- Report what `verify` does not check as unchecked (installer reference, "What verify does not check").

## Establish the task

Ask only what you cannot find out:

- Install, update, or one operation on an existing installation? An existing installation has a receipt at `cloudflare/installations/<install>-<env>/receipt.json`, or under the folder given with `--state-dir`.
- The installation name and environment (`production` or `staging`).
- For a first installation: the default provider, other provider keys, the jurisdiction and whether a web address exists. The install guide explains each. The jurisdiction cannot be changed later, and it does not cover AI Gateway processing: where participants must be told, the researcher says so in the consent text.
- For an update: which one operation. Each run does one thing: deploy the release, change the default provider, add, replace or forget provider keys, replace the Run token or change the Cloudflare Access settings (`--change-access`). Before deploying a release that raises the workspace schema floor (such as Schema 8 / Backup Format 8, a one-way upgrade), read `docs/operations/runbook.md` ("Update to a release that changes the schema") and drain, freeze, and take a backup first.

## Prepare the release

The checkout must be clean, with no uncommitted or untracked files. Never commit, stash or delete the person's files: ask them to.

```bash
npm ci
npm run build:cloudflare
npm run check:cloudflare -- --skip-build
```

`build:cloudflare` refuses while a `.env*` or `.dev.vars*` file other than the examples is in the repository root. Ask the person to move it. Never read it.

`check:cloudflare` removes credential-like environment variables from its own runs and prints their names.

## Run the installer

1. Run `plan` and show the person the resources, vars, secret names, notes and any collision.
2. With the person's go-ahead, run `apply`, `resume` or `update` as the installer reference describes.
3. Run `verify --install <name> --env <env>`.

Exit codes: 0 done, 1 failed, 2 refused before any change, 3 deployed but held in a maintenance state. On exit 3, report it and run `verify` after the person reopens the workspace store.

An installation from 5.4.x without its AI Gateway is refused by every command with the 5.4.6 command to run first. Point the person to the upgrade page. This release never adds a gateway to a deployed Worker.

If an `update` operation stops part way, the same command finishes it. Every other command refuses until it does.

## Run the operator CLI

The operator CLI changes maintenance states, backs up, imports and restores. It reads the Cloudflare Access service token (`CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`) and `OPERATOR_TOKEN` as one JSON object on standard input, or asks for them at hidden prompts in a terminal. It does not read them from the environment. Only the person supplies them.

A state change, restore or activation whose reply is lost exits 1 with `outcome unknown`. Never repeat it: run `status` first (runbook, "When the outcome is unknown").

## Report back

Report:

- the web address and the deployed commit
- the receipt path and the resource names, never secret values
- each `verify` result, and whether it read the gateway settings and logs, which needs `CF_AI_GATEWAY_ADMIN_TOKEN`
- what `verify` does not check

If `verify` fails, report the failing check and the installer's next step. Do not retry deploys in a loop. Never re-bootstrap a workspace store yourself: the installer reference describes the one safe case, and it needs the person's decision.
