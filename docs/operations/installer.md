# Installer reference

The installer, `npm run setup:cloudflare`, creates and updates an OpenInterviewer installation on Cloudflare. This page lists every command and option, what each prints, and each refusal and what to do about it.

For step-by-step procedures, use these guides instead:

- [Install OpenInterviewer](../install.md) for a first installation
- the [operator runbook](runbook.md) to update, back up, restore and look after an installation
- [Upgrade from 5.4.x to 6.0.0](upgrade-to-6.md) for the one-time move to 6.0.0

An installation is one Cloudflare Worker with these parts:

- the web app
- the analysis Queue consumer
- the workspace store, a Durable Object that holds every study and interview
- one analysis Queue and its dead-letter queue
- the installation's own Cloudflare AI Gateway, which every AI provider request goes through

OpenNext and the local workerd harness still use the locked Wrangler build tools and the generic `wrangler.jsonc`. The installer writes an installation-specific `cloudflare.config.ts` (a JSON literal, never executed by the installer or CI). Release tooling packages the checked modules and static assets as Cloudflare Build Output and runs `cf deploy --prebuilt --no-provision`. Do not run `cf build` at the Next.js project root: cf 1.0 does not build OpenNext projects. On the first update, the installer also reads the previous Wrangler profile when checking installation identity.

## Commands

```bash
npm run setup:cloudflare -- <command> --install <name> --env <production|staging> [options]
npm run setup:cloudflare -- verify --config <installation cloudflare.config.ts> [--wait-seconds <n>] [--verify-access-edge] [--json]
```

| Command | What it does |
| --- | --- |
| `plan` | Shows what `apply` would create, reuse or collide with: resources, vars, secret names, billing and jurisdiction notes, and whether the release artifact is ready. Changes nothing. |
| `apply` | Creates a new installation. On an existing receipt it behaves as `resume`. |
| `resume` | Continues an interrupted `apply` from its first unfinished phase. Does not repeat completed work; it can also bootstrap an owner requested later. |
| `update` | Deploys the current checked release to an existing installation, or runs one key or token operation without deploying, or changes the default provider or Access configuration and deploys. |
| `config` | Rewrites the installation config from the receipt and prints its path. Makes no remote call. |
| `verify` | Checks that the deployed installation is ready. Changes nothing. With `--config`, checks a config file without a receipt. |

`npm run setup:cloudflare -- --help` prints the same list.

## Options

| Option | Commands | Meaning |
| --- | --- | --- |
| `--install <name>` | all except `verify --config` | The installation name: 1 to 24 of `a` to `z`, `0` to `9` and `-`, starting and ending with a letter or digit. The `-staging` suffix is reserved. |
| `--env <production\|staging>` | all except `verify --config` | Staging always gets its own Worker, queues, secrets, workspace store, gateway and web address. |
| `--provider <gemini\|claude\|openai\|openrouter>` | `plan`, `apply`, `update` | The default AI provider (`AI_PROVIDER`). Its key is always required. With `update`, it needs `--change-provider`. |
| `--provider-keys <p[,p…]\|all>` | `apply` | The provider keys to bind, comma-separated or `all`. Defaults to the `--provider` key and must include it. On `resume` it must match the receipt. |
| `--jurisdiction <eu\|fedramp\|none>` | `plan`, `apply` | Where Cloudflare stores the workspace store. It does not cover AI Gateway processing ([AI Gateway policy](#ai-gateway-policy)). Required on the first `apply`. `update` refuses any change. |
| `--origin <https://host>` | `plan`, `apply`, `resume` | The installation's custom domain, protected by Cloudflare Access (`workers.dev` is disabled so Access cannot be bypassed). HTTPS only, with no credentials, path, query, fragment, IP address or local host. |
| `--access-team-domain <host>` | `plan`, `apply`, `update`, `config`, `verify --install` | The manual team hostname, or an optional cross-check against the discovered organization in provisioned mode. |
| `--access-aud <aud>` | `plan`, `apply`, `update`, `config`, `verify --install` | Cloudflare Access application AUD tag for researcher sign-in, written to `CF_ACCESS_AUD`. |
| `--access-operator-aud <aud>` | `plan`, `apply`, `update`, `config`, `verify --install` | Distinct Cloudflare Access application AUD tag for operator service tokens, written to `CF_ACCESS_OPERATOR_AUD`. |
| `--access-emails <csv>`, `--access-domains <csv>` | `plan`, `apply`, `resume`, `update --change-access` | Provision Access on the custom origin. Give one or both lists; no wildcards. On update the lists supplied replace the whole invitation list. |
| `--service-token-file <path>` | `plan`, `apply`, `resume`, `update --change-access` | New private JSON destination for the service token. A provisioned plan can check the path without creating it. On a managed update a new path requests rotation; the last delivered path does not. In manual mode this can be an existing private JSON file for owner bootstrap. |
| `--owner-email <email>` | `apply`, `resume` | Name the first owner after verification. Not for recovery/import targets. Does not add an invitation. |
| `--change-access` | `update` | Reconcile provisioned apps, invitations and service credentials, or change manual team/AUD settings, then deploy. |
| `--verify-access-edge` | `verify` (including `--config`) | Probe anonymous landing, participant and researcher routes. Automatic for a custom origin with Access configured. |
| `--account-id <id>` | `plan`, `apply`, `resume`, `update` | The Cloudflare account. Required when your credentials reach several accounts. Must match the receipt and `CLOUDFLARE_ACCOUNT_ID` if set. |
| `--import-target` | `apply` | Starts the new workspace store in `recovery`, ready to import a backup ([restore a backup](runbook.md#restore-a-backup-into-a-new-installation)). |
| `--secrets-stdin` | `apply`, `resume`, `update` | Read credentials as one JSON object from standard input instead of asking ([credentials](#credentials)). |
| `--operator-token-file <path>` | `apply`, `resume` | Write the generated operator token once to this file, mode 0600 ([where the operator token goes](#where-the-operator-token-goes)). |
| `--reveal-operator-token` | `apply`, `resume` | Print the generated operator token once. Only to an interactive terminal, and not with `--json`. |
| `--change-provider` | `update` | With `--provider <name>`: change the default provider and deploy ([change the default provider](#change-the-default-provider)). |
| `--add-provider-key <p[,p…]>` | `update` | Bind the named provider keys. One secret upload, no deploy. |
| `--rotate-provider-key <p>` | `update` | Replace one recorded provider key. One secret upload, no deploy. |
| `--forget-provider-key <p[,p…]>` | `update` | Remove providers whose keys you deleted by hand from the receipt. No upload, no deploy. |
| `--rotate-ai-gateway-token` | `update` | Replace the AI Gateway Run token after testing the new one. One secret upload, no deploy. |
| `--yes` | `apply`, `resume`, `update` | Confirms the plan you reviewed. Required. |
| `--wait-seconds <n>` | `apply`, `resume`, `update`, `verify` | How long to wait for the installation to become ready. The default is 180, and 0 for `verify`. |
| `--config <file>` | `verify` | An installation config to check without a receipt. It also accepts `--json`, `--wait-seconds` and `--verify-access-edge`. |
| `--json` | all | Print one JSON result on standard output. Progress goes to standard error. |
| `--state-dir <dir>` | all | Where the installer records live. The default is `cloudflare/installations` in the checkout, which git ignores. |
| `--artifact-dir <dir>` | all | Where the release artifact is. The default is `dist/cloudflare/artifact`. |
| `--cf`, `--deploy-script`, `--git` | all | Replacement executables. The tests use them. Keep the defaults. |

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Done. |
| `1` | Failed. The message says what failed. |
| `2` | Refused before changing anything: wrong usage, a name collision, drift, invalid input or a missing receipt. |
| `3` | The workspace store is held in a maintenance state. `verify` reports it, and so does `update` after a successful deploy. |

A refusal or failure prints `error: <message>` on standard error, followed by indented hints that name the next step.

## What every command needs

### A clean checkout and a checked release

Run the installer from a clean checkout of the commit you deploy, after `npm ci`, with Node 24.22+ (24.x) or 26.12+ (26.x). Clean means no uncommitted changes and no untracked files that `.gitignore` does not cover. Keep files you add for the installation outside the checkout.

`apply`, `resume` and `update` deploy only a checked release artifact for the current commit. Build and check it first:

```bash
npm run build:cloudflare
npm run check:cloudflare -- --skip-build
```

Without `--skip-build`, `check:cloudflare` builds the artifact again. A passing check writes `dist/cloudflare/artifact/receipt.json`.

In a dirty checkout:

- `build:cloudflare` still builds, but marks the artifact `dirty`, and its `Artifact ready` line shows `source <commit> dirty`. A dirty artifact can never be deployed.
- `check:cloudflare` stops before any check with `error: check:cloudflare requires a clean checkout: commit, stash (git stash -u) or remove uncommitted and untracked files first`.
- `plan` reports the artifact as `not ready`, with the line `checkout has uncommitted or untracked files`.
- `apply`, `resume` and `update` refuse with exit 2 and `error: the release artifact is not ready for deployment`, followed by that line.

### Cloudflare credentials

The installer runs `node_modules/.bin/cf`, signed in with `node_modules/.bin/cf auth login`, or with `CLOUDFLARE_API_TOKEN` in the environment. The smallest set of API token permissions has not been worked out.

Every `cf` the installer starts gets a minimal environment plus `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The installer ignores these variables and says so: `XDG_CONFIG_HOME`, the proxy variables and `NODE_EXTRA_CA_CERTS`. It refuses a non-public `CLOUDFLARE_COMPLIANCE_REGION`.

### Provisioned Access

Set `CF_ACCESS_ADMIN_TOKEN` in the installer's environment and pass a custom `--origin` plus `--access-emails` and/or `--access-domains`. Use a token scoped to this account with Access: Organizations Read, Access: Apps and Policies Write, and Access: Service Tokens Write. The installer reads the organization's `auth_domain` and lists Access apps before creating anything. An existing app on the host or any path (including a matching wildcard host or secondary destination) is a collision unless its ID belongs to this receipt. An equivalent app name or policy is not ownership. The installer never sends this token to the Worker or its child processes, prints it or saves it.

The installer configures three self-hosted applications. More-specific [application paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) override the host application:

| Application | Destination | Who can reach it |
| --- | --- | --- |
| Researcher | The custom host, including `/studies`, `/projects`, `/installation`, `/mcp` and the researcher APIs | Allow only the listed emails or email domains. A domain admits everyone with an address at that domain. Do not use Everyone or an unrestricted one-time-PIN rule for researcher sign-in. |
| Public | `/p`, `/demo` and `/self-host` including descendants; `/_next/static/*`, `/api/health/*` | Bypass → Everyone. Participants never sign in or take a Zero Trust seat. |
| Operator | `/api/operator/*` | Service Auth → the installation's specific service token. The Worker independently checks the operator audience and bearer token. |

The researcher host destination also has exact public overrides for `/`, `/favicon.ico` and `/api/config/readiness`. An ordinary Bypass application at the bare host or `host/` is **not** an exact landing-page exception. The [Access API](https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/create/) uses `destinations` (successor to `self_hosted_domains`); a public override without a wildcard does not include descendants. This keeps the rest of the host protected by default. Access invitations do not give people roles in the research workspace.

### Manual Access

If you manage Zero Trust yourself, configure the same three path/policy sets above, create the operator service token, and copy the team hostname and the **distinct** researcher and operator AUD tags. Pass `--access-team-domain`, `--access-aud` and `--access-operator-aud` instead of invitation flags. No Access admin token is required, and the installer does not create, adopt or modify your Access resources. The existing manual workers.dev-origin flow is unchanged; to use the protected custom host, supply `--origin`.

### First owner

`apply --owner-email <email>` calls `POST /api/operator/bootstrap` at the final origin after verification, with only `{"email":"…"}` in the body. It uses the installation's bearer token and, when supplied, both Access service headers. Provisioned mode reads the private service JSON; in manual mode provide the same JSON via `--service-token-file` or set both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` in the installer's environment. An explicit service file or the recorded file, if still present, takes precedence over the environment. The generated operator token is used in memory or read from its private file on resume. If it was revealed instead, supply the saved token in a private `--operator-token-file` or the `OPERATOR_TOKEN` environment variable.

A created owner (HTTP 200) or an existing owner (409 `ALREADY_BOOTSTRAPPED`) finishes this step. No existing owner is replaced. Other responses leave it pending for `resume`. Without the option, use the [operator CLI](runbook.md#operator-cli) separately. Do not bootstrap an import target; its owners come from the restored records.

### Credentials

The installer never takes a secret as a command-line argument. It reads provider keys and the AI Gateway Run token in one of two ways:

- without `--secrets-stdin`, it asks for each one at a hidden prompt
- with `--secrets-stdin`, it reads one JSON object from standard input

The JSON object for `apply` holds the provider key(s) and the AI Gateway Run token:

```json
{
  "GEMINI_API_KEY": "…",
  "CF_AI_GATEWAY_TOKEN": "…"
}
```

Put one key for each provider in `--provider-keys`: `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY`. An `update` operation reads only the names it changes.

The AI Gateway management token, `CF_AI_GATEWAY_ADMIN_TOKEN`, is read from the installer's environment only. It is never sent to the Worker, `cf` or the deploy script, written to a file or printed. To set it without leaving it in your shell history:

```bash
read -rs CF_AI_GATEWAY_ADMIN_TOKEN   # paste the token, then press Enter
export CF_AI_GATEWAY_ADMIN_TOKEN
```

The installer refuses a credential, before any remote write, when:

- a value is blank, has surrounding whitespace or control characters, or looks like a template placeholder
- the Run token is shorter than 32 characters or contains whitespace
- 2 credentials have the same value

A refused value is never printed.

### Where the operator token goes

`apply` generates the operator token that the [operator CLI](runbook.md#operator-cli) needs. Give it a destination:

- `--operator-token-file <path>` writes it once, mode 0600. The path must be outside the checkout and the installer records, in an existing directory that other users cannot write to, or one with the sticky bit. The file is created new, never through a symbolic link. The provisioned `--service-token-file` follows the same location and permissions rules, must be a different file, and contains only `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` as JSON.
- `--reveal-operator-token` prints it once to an interactive terminal.

## plan

```bash
npm run setup:cloudflare -- plan --install acme --env production --provider gemini --jurisdiction eu
```

`plan` changes nothing. It prints:

- the resources it would create or reuse, and any that collide
- the vars and the secret names (never values)
- billing and jurisdiction notes, including that AI Gateway is not covered by `--jurisdiction`, that the Run token works for every gateway in the account, and that each provider bills you directly
- whether the release artifact is ready
- notes about an unfinished change and the command that finishes it

It reads the gateway only when `CF_AI_GATEWAY_ADMIN_TOKEN` is set. For provisioned Access it also shows the three applications, their destinations, the operator service token and the researcher invitation list.

An Access collision requires a different host or the matching receipt, not a different installation name. Other collisions mean a resource with the installation's name exists without a receipt that shows it is this installation's. `plan` exits 2. Do not adopt the resource: choose another name, or delete the resource deliberately if you know it is unused.

## apply

```bash
npm run setup:cloudflare -- apply --install acme --env production \
  --provider gemini --jurisdiction eu \
  --origin https://interviews.example.org --access-emails owner@example.org \
  --service-token-file ~/acme-service.json --owner-email owner@example.org \
  --operator-token-file ~/acme-operator-token --yes
```

`apply` needs `--provider`, `--jurisdiction`, `--yes`, manual or provisioned Access settings, an operator token destination, `CF_AI_GATEWAY_ADMIN_TOKEN` in the environment and the [credentials](#credentials). The [install guide](../install.md) walks through it.

### What apply does, phase by phase

Each phase is recorded in the receipt only after its effect is observed, and every phase is safe to run again.

| Phase | What it does |
| --- | --- |
| 1. `preflight` | Checks the environment, `cf auth whoami`, the account, provider, jurisdiction and web address, the release artifact, collisions on a new installation, and the credentials and operator token destination. Writes nothing remote. |
| 2. `identity` | Derives the names and generates `WORKSPACE_ID` (`ws_` and 32 hex characters) and the recovery epoch (`ep_` and 32 hex characters). Writes the receipt before any remote write. In provisioned mode it then creates the Access service token, apps and policies, recording their IDs. |
| 3. `resources` | Creates each absent queue with `cf queues create --queue-name <name>`, recording the attempt first and the queue id after. Refuses an existing queue it cannot show it created. |
| 4. `ai-gateway` | Creates the gateway, or adopts it only on evidence ([what resume reuses](#resume)). Checks it against the [AI Gateway policy](#ai-gateway-policy) and records a digest of its settings. Tests it twice without a provider call: with no token it must answer 401 `AiGatewayError` 2009, and with the Run token 400 `AiGatewayError`. Any other answer, including any 2xx, stops the installer. |
| 5. `config` | Writes the installation config, with `CF_AI_GATEWAY_ACCOUNT_ID` set to the account and `CF_AI_GATEWAY_ID` to the gateway. |
| 6. `deploy-initial` | Deploys with `WORKSPACE_BOOTSTRAP=open` (`recovery` for `--import-target`) and records the `workers.dev` address from the deploy output. Refuses an existing Worker it cannot show it deployed. |
| 7. `secrets` | Generates `PARTICIPANT_TOKEN_SECRET`, `RATE_LIMIT_SALT` and `OPERATOR_TOKEN`, writes the operator token destination, and uploads them with every provider key, the Run token and the epoch in one `cf workers secrets bulk-edit` call on standard input. |
| 8. `origin` | Sets `APP_BASE_URL` and deploys again if it changed. Without `--origin`, uses the `https://<worker>.<subdomain>.workers.dev` address of the first deploy. |
| 9. `workspace-init` | Waits at the Worker's own `workers.dev` address, never the custom domain, until the new workspace store has started in its bootstrap state. Stops at once on `workspace_identity_mismatch`, `workspace_recovery_epoch_mismatch` or `workspace_schema_unsupported`. |
| 10. `bootstrap-clear` | Waits for the custom domain to answer if supplied, then clears `WORKSPACE_BOOTSTRAP`. For a custom origin the same deploy sets `workers_dev: false`; Wrangler disables the script subdomain through its Workers API using the existing Wrangler login. Preview URLs remain disabled. |
| 11. `verify` | Runs the [verify](#verify) checks. A custom domain must answer by then. With the gateway management token, also checks gateway settings and stored logs. If requested, bootstraps the owner after verification. |

Names are derived on the first `apply` and read from the receipt afterwards:

- Worker: `oi-<install>`, or `oi-<install>-staging`
- queue: `<worker>-analysis`
- dead-letter queue: `<worker>-analysis-dlq`
- AI Gateway: `<worker>`, never `default`

Without `--origin`, the first deploy goes out with an empty `APP_BASE_URL`. Until the `origin` phase sets it, the Worker reports not ready and refuses participant and researcher writes. If a deploy refuses the empty address, the installer stops with nothing uploaded and asks for `--origin`.

A custom domain is attached in the Cloudflare dashboard after the first deploy. The installer does not create the custom domain or change DNS. Cutover waits for the domain to answer: run `resume` once it is routed.

On success, `apply` prints `Installation <install> (<env>) is ready.`, then the web address, the Worker, queue and gateway names, the deployed commit, the receipt path and what `verify` does not check.

## resume

```bash
npm run setup:cloudflare -- resume --install acme --env production --yes
```

`resume` continues from the first unfinished phase. If the `ai-gateway` or `secrets` phase is unfinished, pass the credentials and the operator token destination again. A new operator token file may use the same path if this installation wrote it.

`resume` keeps these and never generates them again:

- the workspace ID and the names
- the epoch and generated secrets, once the `secrets` phase is done. Before that, the epoch exists only in memory, so `resume` generates a new one

The installer never deletes anything and adopts an existing resource only on evidence that this installation created it:

- a queue whose id matches the one recorded, or, after a lost reply, whose creation time falls within a recorded attempt: from 5 minutes before it to 7 minutes after it
- a Worker observed after this installation's own deploy, or, after a lost reply, whose every deployment falls within a recorded deploy attempt (from 5 minutes before it to 20 minutes after it) and carries the message `openinterviewer <commit>` for an attempted commit
- a gateway observed earlier with the same creation time, or, after a lost reply, created within a recorded attempt: from 5 minutes before it to 5 minutes and 30 seconds after it. The account's `default` gateway is never adopted
- secrets, only when the whole set is bound and this installation recorded an upload attempt

`resume` refuses, with exit 2:

- a queue, Worker or gateway it cannot show it created. Someone else creating a resource with the same name within those minutes looks the same as a lost reply. If a refused resource is yours, delete it deliberately and run `resume`
- a partly bound set of secrets. Inspect it with `cf workers secrets list` and decide what to do
- a Run token the gateway rejects, before any upload
- a jurisdiction, provider key list or Access invitation list different from the receipt's

Other rules:

- If the secrets upload landed but its reply was lost, `resume` keeps the bound secrets. An operator token that was to be printed was then never shown: replace it with `cf workers secrets update OPERATOR_TOKEN --worker <worker> --type secret_text`.
- The operator token file is rewritten only if this installation wrote it and it is still the same private file. A file that appeared at the path later is never written: choose another path.
- In manual mode, `--origin` may be given or corrected until the `origin` phase is done. A provisioned host is fixed once its Access resources are recorded.
- If the installation config was lost, `resume` and `update` write it again from the receipt.
- Only one installer run per installation at a time. The lock is `<state-dir>/.<install>-<env>.lock`. Delete it only if no installer process is running.

### Re-bootstrapping a workspace

The installer never starts a finished installation's workspace store again on its own. Do it only when all of these are true:

- `verify` reports `workspace_uninitialized` at the custom origin (or at the Worker's own address on a workers.dev install)
- the receipt's workspace ID, jurisdiction and names match the installation config
- no data is expected in the workspace store, for example because it was deleted

Never do it for `workspace_identity_mismatch`, `workspace_recovery_epoch_mismatch` or `workspace_schema_unsupported`. Those are configuration or restore problems ([readiness codes](runbook.md#readiness-codes)).

To re-bootstrap, remove `workspace-init`, `bootstrap-clear` and `verify` from `phases` in the receipt, then run `resume --yes`. It deploys in the recorded bootstrap state, waits for the workspace store, clears the bootstrap and verifies. Secrets and the epoch do not change.

A receipt that records `bootstrap-clear` without `workspace-init` is inconsistent. `update` refuses it with exit 2 and `refusing to deploy (update) with WORKSPACE_BOOTSTRAP …`, before it deploys or rewrites anything.

To bring data back, create a new installation with `--import-target` instead.

## Installer records

The installer records live in `<state-dir>/<install>-<env>/`. They hold no secret values. Keep a copy: `update` and `resume` cannot run without the receipt.

### receipt.json

The receipt is the installation's identity. Its fields:

- `formatVersion` (2), `install`, `env`, `accountId`, `names`, `workspaceId` and `jurisdiction`
- `provider`, the default provider, and `providerKeys`, every provider whose key is bound
- `aiGateway`: `id`, `accountId`, `attempts`, `createdAt`, `observedAt`, `settingsDigest`, `settingsCheckedAt`, `probedAt`, and `superseded` for a gateway that was deleted by hand and replaced
- `bootstrap`, `origin`, `originSource` and `workersDevUrl`
- `access`: team domain and the two AUDs. In provisioned mode, `accessResources` records invitations, app/policy and service token IDs, and the private credential file path, not its contents. Optional `ownerBootstrap` records the requested email and outcome.
- `resources`: for each resource, its kind, create attempts, queue id and when it was created and observed
- `secrets` and `operatorToken`: when the upload was attempted and where the token file was written (the path only)
- `providerHistory`: each default provider change
- `secretEvents`: each key, token and password operation, with the secret names, never values
- `pendingChange`: an `update` operation that has not finished
- `phases`, `deployments` and `lastVerification`

The installer refuses, with exit 2, a receipt that:

- has an unknown format
- has `providerKeys` without the default provider
- records the `ai-gateway` phase without an observed gateway
- records a gateway with another id or account
- belongs to an installation without its AI Gateway ([before you upgrade from 5.4.x](#before-you-upgrade-from-54x))

A format-1 receipt is read and upgraded in memory, and written as format 2 by the next command that saves the receipt. Before that first save, the installer copies the old file byte for byte to `receipt.format1.json`. An earlier, different copy is kept as `receipt.format1.<n>.json`. No copy is overwritten. The copy is a record, not a way back.

A receipt written before 6.0 may also carry `epochFingerprint`. Nothing reads it. The installer never reads or changes the recovery epoch.

### cloudflare.config.ts

The native installation config names the Worker, account, bindings, custom routes, queue consumer and SQLite Durable Object export. Do not edit it.

On `update`, a changed installation name, account or queue is refused as drift. Access settings change through `--change-access`, not by editing the config. A var the template does not define is removed when `update` rewrites the file. `config` rewrites it without deploying.

## update

```bash
npm run setup:cloudflare -- update --install acme --env production --yes
```

`update` needs the receipt, a finished installation, `--yes` and, for a deploy, a checked release artifact. It runs one operation at a time.

### What update checks and refuses

Before it changes anything, `update` checks that:

- the Worker exists
- both queues exist with the ids recorded when they were created
- every required secret is bound, including every recorded provider key
- the installation config still matches the receipt
- when `CF_AI_GATEWAY_ADMIN_TOKEN` is set, the gateway exists, is the recorded one and meets the [AI Gateway policy](#ai-gateway-policy)

Without the management token, it prints `Note: the settings of AI Gateway <id> were not checked: CF_AI_GATEWAY_ADMIN_TOKEN (AI Gateway Read) is not set for this run.`

A provider key bound on the Worker but not recorded in the receipt gives a warning. The installer never uses or changes it.

Any difference stops `update` with exit 2 and `error: drift detected; nothing was changed:`, followed by one line for each difference. Restore what the receipt records, then run `update` again. The installer never corrects drift and never recreates a missing queue or gateway.

`update` also refuses, with exit 2 and `update refused:`, followed by one line for each of these:

- a jurisdiction change, which is a data migration
- a web address or account change
- `--import-target`
- a provider change without `--change-provider`
- a key operation that does not fit the receipt, for example adding a key already recorded

Outside explicitly requested Access provisioning, `update` never creates resources. It never deletes resources or changes the generated Worker secrets or epoch.

### Change Access

For manual Access, use `update --change-access` with the changed team or AUD flags; the other values come from the receipt. For provisioned Access, set `CF_ACCESS_ADMIN_TOKEN` and use, for example:

```bash
npm run setup:cloudflare -- update --install acme --env production --yes \
  --change-access --access-emails owner@example.org,colleague@example.org
```

This replaces the complete invitation list, including any previous domain invitations. Supply both flags to keep both kinds. Omit both to keep the recorded list. Plain updates do not need the Access admin token.

To rotate the operator service secret, add `--service-token-file <new-private-file>` to this command. Cloudflare keeps the client ID and expires the previous secret immediately. Repeating the command with the last delivered path does not rotate twice or overwrite a file. After an interruption, rerun the same update. A pending delivery records a digest only until the installer recognizes the file it wrote; a copy of the old credentials is not accepted. If an Access app or token create reply was lost before its ID was recorded, inspect the resource in Zero Trust: a matching name alone is not adopted.

### What update prints

A deploy prints `Checking <worker> for drift`, deploys, runs `verify` and ends with `Updated <worker> to <commit>.`

When the workspace store is `draining`, `frozen` or `recovery`, the deploy still happens. `update` then exits 3 and prints:

```
Deployed <commit> to <worker>; the workspace is held in a maintenance state (draining, frozen or recovery).
Run verify after reopening it (docs/operations/runbook.md, maintenance states).
```

Any other failed check after the deploy gives exit 1 and points to [rolling back a release](runbook.md#roll-back-a-release).

### Change the default provider

```bash
npm run setup:cloudflare -- update --install acme --env production --provider claude --change-provider --yes
```

It asks for the new provider's key only if that key is not bound yet. It then deploys.

Before it uploads or deploys, it records a `pendingChange` in the receipt. If it stops part way, run the same command again to finish it. While the change is pending:

- the installation config may name either provider
- every other `update`, and `resume`, `apply` and `config`, refuse with the command that finishes it

To go back, finish the change, then change to the old provider. Both keys stay bound.

### Provider keys

```bash
# Bind more keys. Standard input: {"ANTHROPIC_API_KEY": "…", "OPENAI_API_KEY": "…"}
npm run setup:cloudflare -- update --install acme --env production --add-provider-key claude,openai --secrets-stdin --yes

# Replace one key. Standard input: {"GEMINI_API_KEY": "…"}
npm run setup:cloudflare -- update --install acme --env production --rotate-provider-key gemini --secrets-stdin --yes
```

Without `--secrets-stdin`, the installer asks for each key at a hidden prompt.

Both operations upload only the named keys and never deploy. The Worker reads keys on each request, so a new key works at once. The study form offers only providers whose key is bound.

`--add-provider-key` refuses:

- a provider already recorded: use `--rotate-provider-key`
- a key already bound on the Worker without a record. The receipt cannot vouch for its value: delete it deliberately with `cf workers secrets delete` and add it again

`--rotate-provider-key` refuses a provider that is not recorded.

To remove a key, delete it on Cloudflare by hand, then record that:

```bash
node_modules/.bin/cf workers secrets delete OPENAI_API_KEY --worker oi-acme
npm run setup:cloudflare -- update --install acme --env production --forget-provider-key openai --yes
```

Until you run `--forget-provider-key`, `update` reports the missing key as drift and names the command. `--forget-provider-key` uploads and deploys nothing. It refuses, before any Cloudflare call:

- a provider that is not recorded
- the default provider: change it first with `--change-provider`
- a list that would leave no key, or `all`
- any other operation in the same run, or a pending change

If a named key is still bound, it prints the exact `cf workers secrets delete` command for each and changes nothing. Forget every key you deleted in one run, for example `--forget-provider-key claude,openai`.

Studies that use a forgotten provider fail at their next request to it.

### AI Gateway Run token

```bash
# Standard input: {"CF_AI_GATEWAY_TOKEN": "…"}
npm run setup:cloudflare -- update --install acme --env production --rotate-ai-gateway-token --secrets-stdin --yes
```

Before it records or uploads anything, it tests the new token against the gateway and expects 400 `AiGatewayError`, with no provider key sent. A token the gateway does not accept is refused with nothing uploaded. It needs no management token.

### Rules for key and token operations

These rules apply to `--add-provider-key`, `--rotate-provider-key` and `--rotate-ai-gateway-token`:

- They run the drift checks, need no release artifact and never deploy.
- Cloudflare applies a secret by deploying a new version built from the Worker's latest version. So the newest deployment must be a checked release: one with the deploy script's `openinterviewer <commit>` message, or the one recorded after the previous key operation.
- A dashboard deploy, `wrangler rollback`, a gradual deployment or a manual secret update is refused with exit 2 and `the newest deployment of <worker> (…) is neither a deploy.mjs release nor one this installer recorded`. Deploy a checked release first with a plain `update`.
- Each records a `pendingChange` before the upload, reads the secret names back, records the event and runs `verify`.
- A failed upload or lost reply leaves the change pending. Run the same command again. A pending rotation asks for the new value again.
- While it is pending, every other `update`, and `resume`, `apply` and `config`, refuse with the command that finishes it.

`--forget-provider-key` is not blocked by the newest-deployment rule. A manual `cf workers secrets delete` is expected to deploy a new version, so run a plain `update` before the next key operation.

### Before you upgrade from 5.4.x

This release requires every installation to send AI requests through its own AI Gateway. It never adds a gateway to a Worker that is already deployed.

A receipt belongs to an installation without its gateway when it records the `direct` transport or an unfinished transport change, at any phase, or records `deploy-initial` but no `ai-gateway` phase. Every command that acts on it refuses with exit 2, before any remote call:

```
error: installation <install> (<env>) does not send provider requests through a Cloudflare AI Gateway; OpenInterviewer 6.0 requires one, and this installer does not add one to a deployed Worker
```

The hints name the 5.4.6 command that moves the installation to its gateway. `plan` shows the same message as a note. Follow [upgrade from 5.4.x to 6.0.0](upgrade-to-6.md).

## AI Gateway policy

The installer uses a gateway only when it meets this policy. It never changes or deletes a gateway. Correct a refused setting in the Cloudflare dashboard, then run the command again.

The installer creates the gateway with these settings:

- `authentication`: `true`
- `collect_logs`: `false`
- `cache_ttl`: 0
- `cache_invalidate_on_update`: `false`
- rate limiting: 0
- `byok_only`: `true`
- retries, DLP, Guardrails, Logpush, OTel, `store_id` and `zdr`: unset

It refuses a gateway when:

- it has another id, or is the account's default gateway
- `authentication` is not `true`
- `collect_logs` is not `false`
- `byok_only` is not `true`
- `cache_ttl` is not 0 or unset
- `retry_max_attempts` is not unset or 1
- Logpush is on
- DLP is configured and not disabled
- Guardrails are configured
- an OTel exporter is configured
- a `store_id` is attached

It warns, and carries on, when:

- rate limiting is not 0: the gateway may answer 429 before the installation's own limits
- spend limits, Stripe usage events or `log_classification` are configured
- `internal` is set to anything other than `false`
- the gateway has a field the installer does not know, listed by name

The Worker also sends `cf-aig-collect-log: false`, `cf-aig-skip-cache: true`, `cf-aig-max-attempts: 1` and `cf-aig-no-wholesale: true` on every request, whatever the gateway settings say.

AI Gateway is not covered by `--jurisdiction`: Cloudflare may process gateway requests in any location. The app does not tell participants this. Where participants must be told, the researcher says so in the study's consent text.

## config

```bash
npm run setup:cloudflare -- config --install acme --env production [--json]
```

`config` writes `<state-dir>/<install>-<env>/cloudflare.config.ts` from the receipt and the current template, with an empty `WORKSPACE_BOOTSTRAP`. It is the same file `update` writes. `config` refuses to write a file that fails the local check `verify --config` applies.

For a receipt that predates Access, pass `--access-team-domain`, `--access-aud` and `--access-operator-aud` to `config` and to `verify --install`. Neither command writes those settings to the receipt.

It prints the file's path as the last line. With `--json`, it prints one JSON result with `path`, `worker`, `appBaseUrl`, `provider`, `providerKeys` and `aiGateway`.

`config` makes no Cloudflare CLI, deploy, git or network call, and does not change the receipt.

It refuses with exit 2, and writes nothing:

- without a receipt: `no receipt for <install> (<env>) at …`
- before the installation is finished: `installation <install> (<env>) is not complete: WORKSPACE_BOOTSTRAP has not been cleared`. Finish it with `resume`
- with any option that asks for a change, such as `--provider`, `--secrets-stdin` or `--yes`
- while an `update` operation is pending: finish it with the command the refusal names
- when the file it would write fails its own check

Use it to make `CLOUDFLARE_INSTALL_CONFIG` for [deploying from GitHub Actions](#appendix-deploy-from-github-actions-instead-of-the-installer), or to replace a lost or edited config without deploying.

## Verify

```bash
npm run setup:cloudflare -- verify --install acme --env production [--json] [--wait-seconds <n>] [--verify-access-edge]
```

`verify` reads `/api/health/ready` and `/api/config/readiness` at the custom origin when `workers_dev: false`. If its former workers.dev address is known, the readiness path there must be gone (404, 410 or no DNS record); a timeout is not proof of closure. On a workers.dev installation it still checks the Worker's own address. On a custom Access origin, or with `--verify-access-edge`, it additionally checks that anonymous requests to `/` and `/p` get HTML and `/studies` redirects to the configured team's HTTPS origin or returns 401/403. It also compares the local installation config with the receipt. It never signs in, writes, starts work or calls a provider, and never prints secrets.

It prints one line for each check, then a result:

```
Verification of acme (production) at https://oi-acme.fixture-sub.workers.dev
  Worker (workers.dev) https://oi-acme.fixture-sub.workers.dev  READY
  ✓ health.response                HTTP 200
  ✓ health.ready                   ready=true
  …
Result: READY
```

It requires:

- from `/api/health/ready`: `ready: true`, and the `configuration`, `workspaceStore` and `analysisQueue` checks
- from `/api/config/readiness`: `ready: true` and no errors. A failing `readiness.ready` line lists the [readiness codes](runbook.md#readiness-codes)
- with `CF_AI_GATEWAY_ADMIN_TOKEN` set (AI Gateway Read is enough): `gateway.settings`, which means the gateway exists, is the recorded one and meets the policy, and `gateway.logs`, which means the gateway stored no logs

Without the management token, `verify` says it did not read the gateway.

| Result | Exit | Meaning |
| --- | --- | --- |
| `READY` | 0 | Every check passed. |
| `HELD (workspace in a maintenance state)` | 3 | The only readiness error is `workspace_maintenance`, and the configuration and queue checks pass. |
| `NOT READY` | 1 | A check failed. A Worker without valid gateway settings fails the `configuration` check, held or not. |
| `UNREACHABLE` | 1 | Neither endpoint answered. |
| `CONFIG MISMATCH` | 1 | The local installation config does not match the receipt. |
| `AI GATEWAY MISMATCH (settings break the policy, or logs are stored)` | 1 | The gateway was read, and its settings break the policy, it is not this installation's, or it stored logs. |
| `AI GATEWAY NOT READ (the Cloudflare API did not give its settings or log count; see the gateway check)` | 1 | Nothing read breaks the policy, but the gateway's settings or its log count could not be read: an outage after the installer's retries, or a management token without AI Gateway Read (the check says which). An `update` that reports this has made its change; run `verify` again rather than rolling back. |

For older custom-domain receipts created with workers.dev still enabled, run `resume --yes` with the installation identity to deploy the cutover once. A closed workers.dev address is not required in the receipt. Without a recorded address on an installation that still enables workers.dev, `verify` reports not ready.

### verify --config

```bash
npm run setup:cloudflare -- verify --config <installation cloudflare.config.ts> [--wait-seconds <n>] [--verify-access-edge] [--json]
```

This form checks a deploy made outside the installer, such as from GitHub Actions. It reads no receipt and writes nothing.

It checks that:

- the required vars are set and `WORKSPACE_BOOTSTRAP` is empty
- the gateway account ID is 32 lowercase hex characters and the gateway ID is not `default`
- `WORKSPACE_ID` is `ws_` and 32 hex characters, the jurisdiction is `eu`, `fedramp` or empty, and `APP_BASE_URL` is HTTPS
- the config does not leave `workers_dev: true` on a custom origin; `APP_BASE_URL` passes the same readiness and anonymous Access checks as `verify`

It also reports any difference from the current template. A leftover `AI_TRANSPORT` var is ignored.

Exit codes: 0 ready, 1 not ready or a config problem, 2 refused (a missing file, or other options), 3 held.

It cannot tie `APP_BASE_URL` to the Worker, read the deployed version, vars or secrets, or read the gateway, even with `CF_AI_GATEWAY_ADMIN_TOKEN` set. Its result lists these limits.

### What verify does not check

- That the queue is being consumed: `analysisQueue` only shows the binding is present.
- That the workspace store wakes up on its own after a quiet period.
- That logs hold no invocation records or raw participant addresses.
- Point-in-time restore and backup import.
- That each AI provider accepts requests through the gateway, and that the bound Run token works.
- Sign-in, cookies at the web address, and the participant journey.
- The deployed version, vars and secrets. The version it reports is the last deploy the installer recorded, so a deploy from GitHub Actions, `wrangler rollback` or the dashboard goes unnoticed.
- For a custom domain, that it is routed to this Worker.

## Appendix: deploy from GitHub Actions instead of the installer

An installation can let the `promote-cloudflare` job in `.github/workflows/ci.yml` deploy it instead of the installer. You still create the installation with `apply`. After that, GitHub Actions deploys it and your computer does not. The one exception is a provider change, which you make with `update --change-provider` from the computer that holds the receipt, while no promotion runs.

The job has been checked only by reading the workflow. It has never run on GitHub Actions. Its variables are not masked, so in a public repository the installation config can appear in run logs.

Never connect Workers Builds to the Worker as well. An installation has one deployment owner.

### Set up the job once

In the GitHub repository settings, add:

| Item | Kind | Value |
| --- | --- | --- |
| `cloudflare-production` | Environment | Required reviewers, so the job waits for approval. Limit deployment branches to `main`. |
| `CLOUDFLARE_API_TOKEN` | Environment secret | An API token for the installation's account that can deploy this Worker. Only the deploy step receives it. |
| `CLOUDFLARE_ACCOUNT_ID` | Environment variable | The receipt's `accountId`. |
| `CLOUDFLARE_INSTALL_CONFIG` | Environment variable | The whole file that `config` writes. It holds names, vars and queue names, and no secrets. |

### Keep the stored config current

Run `config` again and replace `CLOUDFLARE_INSTALL_CONFIG` with the new file:

- after `update --change-provider`. Otherwise the job deploys the old default provider again. Key and token operations change no var
- after any release that changes `wrangler.jsonc` outside the installation's own fields (`name`, var values, `routes`, `workers_dev`, `account_id` and queue names), for example the compatibility date, Durable Object migrations, bindings, var names or queue settings. The job's config check refuses the stored copy with `installation config drifts from wrangler.jsonc in: …`. Run `config` from a checkout of the new release

`config` never writes a bootstrap value. The job refuses a config with one.

### What the job checks

1. The other required jobs pass for the dispatched `main` commit.
2. `node scripts/cloudflare/deploy.mjs --install <config> --check-config` checks the config after npm installs the locked CLI dependencies and before the release build. It checks the template, the required vars (`APP_BASE_URL`, `WORKSPACE_ID` and `AI_PROVIDER`), the gateway vars and an empty `WORKSPACE_BOOTSTRAP`.
3. `npm run check:cloudflare` builds and checks the release.
4. `npm run deploy:cloudflare -- --install <config> --confirm` checks the config, the release check and the artifact against the checkout again, then deploys.
5. `node scripts/cloudflare/setup.mjs verify --config <config> --wait-seconds 180` checks readiness at `APP_BASE_URL`. A held workspace store gives a warning. Any other failure fails the job.

The job does not:

- update the receipt, so the receipt's `deployments` and the version `verify` reports stay at the last installer deploy
- check queue ids, secret names or the installation identity against the receipt
- show that `APP_BASE_URL` is served by this Worker
- read the AI Gateway's settings or logs
- drain the workspace store before it deploys

The [runbook](runbook.md#deploy-from-github-actions) describes how to dispatch the job and what to do with each outcome.
