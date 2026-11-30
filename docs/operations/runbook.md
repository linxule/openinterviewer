# Operator runbook

Use this runbook to keep an OpenInterviewer installation working and to recover it. Each procedure gives the commands to run, what they print and what to do if they refuse.

The [installer reference](installer.md) lists every installer option and refusal. To install for the first time, follow [install OpenInterviewer](../install.md). To move an installation from 5.4.x, follow [upgrade from 5.4.x to 6.0.0](upgrade-to-6.md).

Rehearse a procedure on a staging installation before you rely on it in production. Never test with production credentials or real participant data.

## What you need for these procedures

- a clean checkout of the release your installation runs, with `npm ci` done
- the installer records folder, `<state-dir>/<install>-<env>/`, for installer commands. The examples use the installation `acme`, so the folder is `cloudflare/installations/acme-production/`
- the administrator password and the operator token, for operator commands
- the AI Gateway management token, `CF_AI_GATEWAY_ADMIN_TOKEN`, when you want the installer to check the gateway

The installer and the operator CLI never take a secret as a command-line argument. Run them in a terminal and they ask for each secret at a hidden prompt. Or pass one JSON object on standard input:

- installer: see [credentials](installer.md#credentials)
- operator CLI: `{"ADMIN_PASSWORD": "…", "OPERATOR_TOKEN": "…"}`

In the commands below, `https://<installation>` is your installation's web address, and `oi-acme` is the Worker name of the installation `acme`.

## Check that an installation is working

1. Run `verify`:

   ```bash
   npm run setup:cloudflare -- verify --install acme --env production
   ```

   It prints one line for each check and ends with `Result: READY` and exit 0. Exit 3 means the workspace store is held in a [maintenance state](#maintenance-states). Exit 1 means a check failed: the `readiness.ready` line lists [readiness codes](#readiness-codes).

2. To check the AI Gateway as well, set `CF_AI_GATEWAY_ADMIN_TOKEN` and run `verify` again:

   ```bash
   read -rs CF_AI_GATEWAY_ADMIN_TOKEN   # paste the token, then press Enter
   export CF_AI_GATEWAY_ADMIN_TOKEN
   npm run setup:cloudflare -- verify --install acme --env production
   ```

   The `gateway.settings` and `gateway.logs` lines must pass. If they do not, see [if the gateway stored logs or its settings changed](#if-the-gateway-stored-logs-or-its-settings-changed).

3. Read the workspace store's state:

   ```bash
   npm run operator:cloudflare -- status --origin https://<installation>
   ```

   It prints one JSON result. `maintenance.state` is `open` when participants can take part. `jobs` counts analyses that are `pending`, `claimed`, `started` or `recoveryRequired`. `schemaVersion` is the workspace store's schema.

Anyone can read the 2 public readiness endpoints without signing in:

- `https://<installation>/api/health/ready` answers `{"ready": true, …}` with HTTP 200 when the installation is ready, and HTTP 503 when it is not
- `https://<installation>/api/config/readiness` answers `{"ready": true, "errors": []}`. When it is not ready, `errors` lists [readiness codes](#readiness-codes)

`verify` does not check everything. Its [limits](installer.md#what-verify-does-not-check) are listed in the installer reference.

## Update to a new release

First find out whether the release changes the workspace store's schema. The release notes say so. To check:

1. Build the new release (step 3 below), then read `schema.current` in `dist/cloudflare/artifact/manifest.json`.
2. Compare it with `schemaVersion` from `status`.

If the new number is higher, follow [update to a release that changes the schema](#update-to-a-release-that-changes-the-schema). Otherwise follow these steps.

1. Read the release notes in `docs/releases/`.
2. Check out the release in a clean checkout: `git checkout <release tag>`.
3. Install, build and check it:

   ```bash
   npm ci
   npm run build:cloudflare
   npm run check:cloudflare -- --skip-build
   ```

4. If you have a staging installation, update it first and check it, as in steps 6 and 7.
5. If you want no analysis to end as needs recovery during the deploy, [drain the workspace store](#pause-and-reopen-collection) first and wait until `status` shows no claimed or started jobs.
6. Update production:

   ```bash
   npm run setup:cloudflare -- update --install acme --env production --yes
   ```

   It prints `Checking oi-acme for drift`, deploys, checks the installation and ends with `Updated oi-acme to <commit>.` If you drained the workspace store, it exits 3 with `the workspace is held in a maintenance state`: reopen it, as in [pause and reopen collection](#pause-and-reopen-collection).
7. Run `verify`.

For a minute or two after a deploy, requests can still reach a workspace store running the previous release. Routes the new release adds may answer 503, and `status` may report the previous schema. Wait before you treat either as a failure.

If `update` refuses with `drift detected; nothing was changed:`, the installation no longer matches the receipt. Each line names the difference. Restore what the receipt records, then run `update` again. See [what update checks and refuses](installer.md#what-update-checks-and-refuses).

### Update to a release that changes the schema

A schema change is one-way. Once the new release opens the workspace store, the previous release cannot read it. Take a backup first.

1. Run `status` and note `maintenance.version`.
2. Stop new participants from starting:

   ```bash
   npm run operator:cloudflare -- maintenance draining --expected-state open --expected-version <version> --origin https://<installation>
   ```

3. Run `status` until `jobs.claimed` and `jobs.started` are 0. Participants who are already in an interview can finish it while the store is draining. A participant session lasts up to 4 hours.
4. Stop all writes:

   ```bash
   npm run operator:cloudflare -- maintenance frozen --expected-state draining --expected-version <version> --origin https://<installation>
   ```

5. [Back up the installation](#back-up-an-installation) from the checkout of the release that is still deployed.
6. From a clean checkout of the new release, build and check it, then run `update`. It deploys and exits 3, because the workspace store is frozen.
7. Run `status` until `schemaVersion` equals the new release's `schema.current`.
8. Reopen:

   ```bash
   npm run operator:cloudflare -- maintenance open --expected-state frozen --expected-version <version> --origin https://<installation>
   ```

9. Run `verify`.

Keep the backup. It is the only way back to the previous release ([roll back a release](#roll-back-a-release)).

## Classify a release

Before you deploy a release, compare it with the one that is deployed. Its class decides how you can roll it back.

| Class | How to recognize it | How to roll it back |
| --- | --- | --- |
| Code only | No new migration in `cloudflare/workspace/schema.ts`. No change to the queue message, job states or the calls between the Worker and the workspace store. No change to `durable_objects`, `migrations` or bindings in `wrangler.jsonc`. | Run `update` from the previous release's checkout. |
| Compatible schema change | A new migration that declares `minReaderVersion` equal to the previous release's `schema.current`, so the previous release can still read the database. | Run `update` from the previous release's checkout. |
| One-way schema change | A new migration without `minReaderVersion`. The previous release refuses the database with `workspace_schema_unsupported`. | Fix forward, or restore the backup into a new installation on the previous release. |
| Durable Object change | A change to `durable_objects` or `migrations` in `wrangler.jsonc`, or a removed binding. | Cloudflare may not allow a rollback. Plan a forward fix. |

`schema.minReadable` in the artifact manifest is the oldest schema a build reads. It says nothing about whether an older build can read a newer database.

Record these before each deploy, with the installer records:

- the release class and how you would roll it back
- the previous and new commit, `artifact.workerSha256` and `schema.current`, from each `dist/cloudflare/artifact/manifest.json`
- the `status` output

## Roll back a release

Roll back by deploying the previous release with the installer:

1. Check out the previous release in a clean checkout.
2. Run `npm ci`, `npm run build:cloudflare` and `npm run check:cloudflare -- --skip-build` there.
3. Run `update` from that checkout.
4. Run `verify`.

This keeps the secrets, the recovery epoch, the gateway and the configuration.

After a one-way schema change, the previous release cannot read the workspace store. Fix forward instead, or [restore the backup](#restore-a-backup-into-a-new-installation) you took before the update into a new installation running the previous release. Anything collected after the backup is not in it.

Do not use `wrangler rollback`, `wrangler versions deploy` or a rollback in the dashboard. The installer does not see them, so its records and `verify` report the wrong version. If you cannot avoid one, because the deploy path itself is broken:

- run it in an interactive terminal only, never from a script, an agent or GitHub Actions, where `wrangler` answers its own prompts yes
- answer no if the prompt lists `ANALYSIS_RECOVERY_EPOCH`
- never roll back across a recovery epoch change ([point-in-time restore](#undo-recent-changes-with-a-point-in-time-restore), step 3)

Never use percentage deployments for this Worker.

## Pause and reopen collection

Pause collection with the operator CLI. Each change compares the state and version you pass with the current ones, so read them with `status` first.

```bash
npm run operator:cloudflare -- status --origin https://<installation>
npm run operator:cloudflare -- maintenance draining --expected-state open --expected-version <version> --origin https://<installation>
npm run operator:cloudflare -- maintenance frozen --expected-state draining --expected-version <version> --origin https://<installation>
npm run operator:cloudflare -- maintenance open --expected-state frozen --expected-version <version> --origin https://<installation>
```

A successful change prints `"status": "transitioned"` with the new state and version. If the state or version differs, the change is refused with exit 2 and the current state and version.

### Maintenance states

| State | Participants | Researchers | Analysis |
| --- | --- | --- | --- |
| `open` | Normal. | Normal. | Normal. |
| `draining` | No one new can start. Participants already in an interview can consent, answer and save. | Can read and export, preview a study and generate follow-up questions. Cannot change studies or links, run aggregate analysis or retry analysis. | Analyses already queued, and those of newly saved interviews, finish. |
| `frozen` | Every write is refused. | Can read and export. Cannot preview or generate follow-up questions. | Nothing is sent, started or recorded. |
| `recovery` | As `frozen`. | As `frozen`. | As `frozen`. Import and recovery epoch activation are allowed. |

Allowed changes:

- `open` to `draining`
- `draining` to `open` or `frozen`
- `frozen` to `open` or `draining`
- `recovery` to `frozen` or `open`
- any state to `recovery`

Other rules:

- Moving to `frozen` while analyses are claimed or started is refused with `ANALYSIS_IN_FLIGHT`. Wait, or pass `--classify-in-flight`, which returns unstarted analyses to the queue and marks started ones as needs recovery. A started analysis may already have made a paid request, so researchers see the cost warning before they run it again.
- Leaving `recovery` is refused while an import is in progress.
- After a recovery epoch change, before activation, only a move to `recovery` is accepted.
- A move that resumes work, to `open` or from `frozen` to `draining`, is refused with `DEPLOYMENT_NOT_READY` while the installation is not ready. Tightening a hold, `status`, backup, import and activation work while it is not ready.
- Reopening from `frozen` or `recovery` restarts queued work at once.

## Back up an installation

A backup holds every study, interview, analysis, link, consent and project in the workspace store. It holds no secrets: none are stored there. It does not hold the sign-in limits or the operator audit log.

Researchers' ZIP exports are not a backup.

1. Move the workspace store to `draining`, wait until `status` shows no claimed or started jobs, then move it to `frozen` ([pause and reopen collection](#pause-and-reopen-collection)).
2. From a checkout of the release that is deployed, export:

   ```bash
   npm run operator:cloudflare -- backup export --out /path/outside/the/checkout/acme-backup --origin https://<installation>
   ```

   It prints a JSON result with `"complete": true`, the number of chunks and a count for each kind of record.
3. Store the folder where you keep participant data. The checksums detect damage. They do not encrypt the data.
4. Reopen the workspace store.

The `--out` folder must be new or empty and outside the checkout. The CLI checks this before it asks for credentials.

Run the export from a checkout of the release that is deployed. From another release, it refuses with exit 2 before writing anything, and ends its message with `run the operator CLI from the release deployed there`. The export also refuses with exit 2 when the workspace store is not `frozen` or `recovery`.

A folder without `trailer.json` is incomplete. Do not use it: import refuses it. If an export stops, the workspace store stays frozen. Run the export again into a new folder, then reopen.

## Restore a backup into a new installation

A backup can only be imported into a new, empty installation, running the release that made the backup or a later one. A backup made by a later release is refused.

Importing a backup made by a release before 6.0.0 records as revoked every participant link that a study edit had replaced. Those links could not be used before the import either. The link list shows them as revoked, dated at the import.

1. Create the new installation with `--import-target`. Give it a name of its own. Follow [install OpenInterviewer](../install.md) and add `--import-target` to `apply`. The installation finishes held in `recovery` and prints `Next       import the operational backup and activate the recovery epoch.`
2. Import the backup:

   ```bash
   npm run operator:cloudflare -- backup import --in /path/to/acme-backup --origin https://<new installation>
   ```

   The CLI checks the whole folder before it asks for credentials. It prints `"finalized": true` with the counts.
3. Run `status` and note `epoch.activated`.
4. Activate the recovery epoch:

   ```bash
   npm run operator:cloudflare -- recovery activate --expected-epoch <epoch.activated> --origin https://<new installation>
   ```

   Activation marks every unfinished analysis in the backup as needs recovery.
5. Run `status`, then reopen:

   ```bash
   npm run operator:cloudflare -- maintenance open --expected-state recovery --expected-version <version> --origin https://<new installation>
   ```

6. Run `verify` for the new installation.

If the import stops, run the same command again. Chunks already accepted come back as duplicates, and a finished import answers `finalized` again. Expiry times are kept as they were, never renewed.

## Undo recent changes with a point-in-time restore

Cloudflare can return the workspace store to a point within the last 30 days. A restore rewinds every table, including sign-in attempts and the operator audit log. It does not rewind queue deliveries, AI provider requests or the Worker's secrets.

A time is approximate. Cloudflare resolves it to a nearby point, which can be before a change you expected to keep. Check the studies, interviews and analyses after the restore and before activation. Keep both bookmarks the restore prints.

1. Stop all writers. Move to `draining`, wait until `status` shows no claimed or started jobs, then move to `frozen`, or pass `--classify-in-flight`. Make sure no deploy can start: no `update`, and no deploy from GitHub Actions running or queued.
2. Record, with the installer records:
   - the `status` output
   - the time or bookmark you will restore to
   - the Worker's current deployment, from `node_modules/.bin/wrangler deployments list --name oi-acme`
3. Change the recovery epoch before you touch the data. Generate a new value, record it, then bind it:

   ```bash
   node -e "console.log('ep_' + require('node:crypto').randomBytes(16).toString('hex'))"
   node_modules/.bin/wrangler secret put ANALYSIS_RECOVERY_EPOCH --name oi-acme   # paste the value at the hidden prompt
   ```

   The value is not sensitive. `status` must now report `epoch.configuredMatches: false`. From this point every write, alarm and analysis is held. From this step until activation in step 7, never roll the Worker back: an earlier version binds the old epoch, which the restored data also carries, and it would restart that data without the checks in step 7.
4. Schedule the restore:

   ```bash
   npm run operator:cloudflare -- recovery restore --expected-state frozen --expected-version <version> --at 2026-09-21T14:30:00Z --origin https://<installation>
   ```

   Use `--bookmark <bookmark>` instead of `--at` to restore to a bookmark. The time needs a zone, must not be in the future and must be within 30 days.

   It prints `bookmark` and `undoBookmark`. Record both. The workspace store restarts on the restored data.

   Nothing is scheduled, and the CLI exits 2, when:
   - the state or version differs: `MAINTENANCE_CONFLICT` or `NOT_HELD`
   - the epoch was not changed, or was activated before: `EPOCH_NOT_ROTATED`. Go back to step 3
   - Cloudflare refuses the time or bookmark: `BOOKMARK_REFUSED`

   If the reply is lost, the CLI exits 1 with `restore outcome unknown`. Read `status`. A different state or version means the restore ran. If both are unchanged and the counts match step 2, run the same command again.
5. Run `status`. It must report the restored state and version with `epoch.configuredMatches: false`. If it reports `true`, a deploy or rollback brought the old epoch back. Run nothing else, bind the step 3 value again with `wrangler secret put`, and repeat this check.
6. Move to recovery:

   ```bash
   npm run operator:cloudflare -- maintenance recovery --expected-state <restored state> --expected-version <restored version> --origin https://<installation>
   ```

7. Activate the epoch:

   ```bash
   npm run operator:cloudflare -- recovery activate --expected-epoch <epoch.activated from status> --origin https://<installation>
   ```

   Activation marks every restored unfinished analysis as needs recovery, because provider requests and queue deliveries were not rewound. Old queue messages and late results are then refused.
8. Run `status` and check `epoch.configuredMatches: true`. Then reopen with `maintenance open --expected-state recovery`.
9. Deploy a checked release before any key, token or password operation. The `wrangler secret put` in step 3 made a deployment the installer did not record, so those operations refuse until a checked release is the newest deployment again. Run a plain `update` from a checkout of the deployed release. Do this only after step 7.

What participants see after a restore: consents, links and sessions created after the restore point are gone. Those participants have to consent again or need a new link. Researchers may need to run analyses marked as needs recovery again.

### Undo a restore

Before activation, you can reverse a restore:

1. If the workspace store is not `frozen` or `recovery`, move it to `recovery`.
2. Run `recovery restore` with `--bookmark <undoBookmark>`.
3. Continue from step 5.

After activation, change the epoch again (step 3) before you restore.

### If no restore point works

If you changed the epoch in step 3 but cannot restore, do not put the old epoch back. Activate the new epoch on the current data:

1. Move to `recovery`.
2. Run `recovery activate` with `epoch.activated` from `status`.
3. Run `status`.
4. Reopen.

Every pending, claimed or started analysis becomes needs recovery.

If a deploy or rollback later binds an older epoch, the workspace store holds every write and refuses to activate it. Bind the activated epoch again with `wrangler secret put ANALYSIS_RECOVERY_EPOCH`, or change to a new epoch and follow steps 6 to 8.

## Add, replace or remove provider keys

Any of the 4 provider keys can be bound. The default provider's key is required. Researchers can choose only providers whose key is bound.

To add keys:

```bash
# Standard input: {"ANTHROPIC_API_KEY": "…", "OPENAI_API_KEY": "…"}
npm run setup:cloudflare -- update --install acme --env production --add-provider-key claude,openai --secrets-stdin --yes
```

To replace a key:

1. Create the new key at the provider.
2. Run:

   ```bash
   # Standard input: {"GEMINI_API_KEY": "…"}
   npm run setup:cloudflare -- update --install acme --env production --rotate-provider-key gemini --secrets-stdin --yes
   ```

3. Revoke the old key at the provider once the command has passed its checks. An interview turn already under way may still use the old key.

Without `--secrets-stdin`, the installer asks for each key at a hidden prompt. Each operation is one secret upload and no deploy.

To remove a key that is not the default provider's:

1. Delete it on Cloudflare. The installer never deletes a secret:

   ```bash
   node_modules/.bin/wrangler secret delete OPENAI_API_KEY --name oi-acme
   ```

2. Record that it is gone:

   ```bash
   npm run setup:cloudflare -- update --install acme --env production --forget-provider-key openai --yes
   ```

3. Run a plain `update` before the next key operation. The delete is expected to deploy a new version that the installer did not make.

Studies that use the removed provider fail at their next request to it.

If a key operation refuses with `the newest deployment of oi-acme (…) is neither a deploy.mjs release nor one this installer recorded`, someone deployed outside the installer. Run a plain `update`, then the key operation again. After a point-in-time restore, do this only after activation.

## Change the default provider

The default provider runs the sample study and every study that does not choose its own provider.

```bash
npm run setup:cloudflare -- update --install acme --env production --provider claude --change-provider --yes
```

It asks for the new provider's key only if it is not bound yet, then deploys. If it stops part way, run the same command again.

## Replace the AI Gateway Run token

1. In the Cloudflare dashboard, create a new AI Gateway authentication token.
2. Run:

   ```bash
   # Standard input: {"CF_AI_GATEWAY_TOKEN": "…"}
   npm run setup:cloudflare -- update --install acme --env production --rotate-ai-gateway-token --secrets-stdin --yes
   ```

   The installer tests the new token first and uploads nothing if the gateway rejects it.
3. Delete the old token in the dashboard after the command has passed its checks.

The Run token can send requests through every gateway in the account.

## Change the administrator password

1. Run:

   ```bash
   npm run setup:cloudflare -- update --install acme --env production --rotate-admin-password --yes
   ```

   The hidden prompt asks for the new password twice. To pass it on standard input instead, add `--secrets-stdin` and send `{"ADMIN_PASSWORD": "…"}`.
2. Store the new password wherever you keep the operator CLI's credentials.

The password needs at least 16 characters and must differ from every other credential. If it repeats a generated secret, the check after the upload fails with `secrets_not_independent` and exit 1: run the command again with another password.

Do not use `wrangler secret put ADMIN_PASSWORD`. It works, but its deployment makes every key operation refuse until you deploy a checked release again.

Changing the password does not sign anyone out. Researcher sessions last 7 days from sign-in, and they do not depend on the password. Operator commands need a sign-in from the last 15 minutes, so an old session loses operator access within 15 minutes of its sign-in. To sign everyone out, see [if a password, key or token leaks](#if-a-password-key-or-token-leaks).

## If a password, key or token leaks

A provider key:

1. Revoke it at the provider. Requests with it then fail, and queued analyses end as failed.
2. [Replace it](#add-replace-or-remove-provider-keys).

The AI Gateway Run token:

1. Delete it in the Cloudflare dashboard. Requests then fail.
2. [Replace it](#replace-the-ai-gateway-run-token).

The administrator password:

1. [Change it](#change-the-administrator-password).
2. If someone may have signed in with it, sign every researcher out. Replace the secret that signs researcher sessions, which the installer never changes:

   ```bash
   openssl rand -base64 32
   node_modules/.bin/wrangler secret put SESSION_SECRET --name oi-acme   # paste the value at the hidden prompt
   ```

   Every researcher, and the operator CLI, then signs in again. Participants are not affected.
3. Run a plain `update`, so a checked release is the newest deployment again before the next key operation.

The operator token: generate a new value of at least 32 characters, bind it with `wrangler secret put OPERATOR_TOKEN --name oi-acme`, then run a plain `update`.

## If researchers cannot sign in

Sign-in is limited:

- 10 failed attempts from one client in 15 minutes
- 200 failed attempts from all clients in one hour

A client is its IPv4 address, or its /64 range for IPv6. Over a limit, researchers see "Too many sign-in attempts. Please wait before trying again." and the operator CLI exits 1 with `retry after N seconds`. A client's lockout clears within 15 minutes. The all-clients limit blocks every sign-in, including the right password, for up to one hour.

Sign-in works in every maintenance state, and while the installation is not ready. When the workspace store cannot be used, researchers see "Sign-in is temporarily unavailable. Please try again later." Run `verify` to find out why.

"Invalid password" means the password is wrong. If no one knows it, [change it](#change-the-administrator-password).

## If AI requests fail

1. Run `verify`. If it reports [readiness codes](#readiness-codes), fix them first. With any provider or gateway code, no AI request runs, and queued analyses end as failed without a request.
2. If a provider rejects a key, replace the key.
3. If the gateway is down, interview turns fail as provider errors. Queued analyses whose request may have started become needs recovery, and are never retried on their own. Wait for the gateway to recover. There is no other route.

Researchers also have limits on the AI requests they start. The limits clear on their own, and there is no operator reset. The [research guide](../research-guide.md) describes them.

## If the gateway stored logs or its settings changed

Stored logs (`verify`: `gateway.logs` is not 0) need a look before anything else. Every request asks the gateway not to log, and the gateway honors that for requests it forwards. A request the gateway itself refuses (for example with "Customer-provided provider credentials are required") still leaves an entry, with no request or response text. Open the entries in the Cloudflare dashboard (AI Gateway, your gateway, Logs):

- If every entry is a refused request with empty request and response, no participant text was stored. Delete the entries, fix what the gateway refused ([If AI requests fail](#if-ai-requests-fail)) and run `verify` again.
- If any entry holds request or response text, treat it as a participant data incident: the gateway's settings or a request header were changed.

For an incident:

1. Stop collection: move to `draining` or `frozen`.
2. Delete the logs in the Cloudflare dashboard.
3. Find the cause. Compare `verify`'s `gateway.settings` line with the [AI Gateway policy](installer.md#ai-gateway-policy).
4. Record what happened.

Changed settings (`update` refuses, or `verify` reports `AI GATEWAY MISMATCH`): the installer never corrects a gateway. Put the refused settings back in the dashboard, as the [AI Gateway policy](installer.md#ai-gateway-policy) lists, then run the command again.

## Readiness codes

`/api/config/readiness`, `verify` and `update` report these codes when an installation is not ready. Most are fixed by deploying a checked release with a plain `update`, which writes the config again from the receipt.

To bind a missing generated secret, make a value of at least 32 characters with `openssl rand -base64 32`, bind it with `node_modules/.bin/wrangler secret put <NAME> --name oi-acme`, then run a plain `update`.

### Web address and secrets

| Code | What it means | What to do |
| --- | --- | --- |
| `missing_app_base_url`, `invalid_app_base_url`, `insecure_app_base_url` | `APP_BASE_URL` is missing, not a web address, not HTTPS or a local host. | Run `update`. During `apply`, wait for the `origin` phase. |
| `missing_session_secret`, `weak_session_secret` | `SESSION_SECRET` is missing or shorter than 32 characters. | Bind a new value. Researchers then sign in again. |
| `missing_participant_token_secret`, `weak_participant_token_secret` | `PARTICIPANT_TOKEN_SECRET` is missing or too short. | Bind a new value. Participants in an interview then have to start again. |
| `missing_rate_limit_salt`, `weak_rate_limit_salt` | `RATE_LIMIT_SALT` is missing or too short. | Bind a new value. |
| `weak_operator_token` | `OPERATOR_TOKEN` is shorter than 32 characters. | Bind a new value and store it for the operator CLI. |
| `missing_admin_password`, `weak_admin_password`, `admin_password_too_long` | The administrator password is missing, shorter than 16 characters, or too long to send at sign-in. | [Change the administrator password](#change-the-administrator-password). |
| `secrets_not_independent` | 2 secrets, or the Run token and a provider key, have the same value. | Change the one you chose by hand: the password, the Run token or the provider key. |
| `placeholder_secret` | A secret looks like a template value, such as `change-me`, `example` or `todo`. | Replace that secret. |

### AI providers and the gateway

| Code | What it means | What to do |
| --- | --- | --- |
| `invalid_ai_provider` | `AI_PROVIDER` is not `gemini`, `claude`, `openai` or `openrouter`. | Run `update`. |
| `missing_ai_provider_key` | The default provider's key is not bound. | `update` reports it as drift. Bind it with `wrangler secret put <NAME> --name oi-acme`, run `update`, then [replace it](#add-replace-or-remove-provider-keys) so the installer records it. |
| `provider_sdk_env_override` | A var or secret has a name a provider library would read instead of the installation's own settings, such as `OPENAI_BASE_URL` or `ANTHROPIC_LOG`. | Find it with `wrangler secret list --name oi-acme` and in the installation config. Delete the secret, or run `update` to remove the var. |
| `invalid_cf_ai_gateway_account_id` | `CF_AI_GATEWAY_ACCOUNT_ID` is missing or not 32 lowercase hex characters. | Run `update`. |
| `invalid_cf_ai_gateway_id` | `CF_AI_GATEWAY_ID` is missing, malformed or `default`. | Run `update`. |
| `missing_cf_ai_gateway_token`, `weak_cf_ai_gateway_token` | The Run token is not bound, shorter than 32 characters or contains whitespace. | Bind a token with `wrangler secret put CF_AI_GATEWAY_TOKEN --name oi-acme`, run `update`, then [replace it](#replace-the-ai-gateway-run-token) so the installer tests it. |

### Workspace store

| Code | What it means | What to do |
| --- | --- | --- |
| `missing_workspace_store_binding`, `missing_analysis_queue_binding` | The deployed Worker lacks the workspace store or queue binding. | Run `update`. |
| `invalid_workspace_id`, `invalid_workspace_jurisdiction`, `invalid_workspace_bootstrap` | A workspace var does not have a valid value. | Run `update`. If it refuses with drift, compare the installation config with the receipt. |
| `invalid_analysis_recovery_epoch` | `ANALYSIS_RECOVERY_EPOCH` is missing or malformed. | During `apply`, run `resume`. After a point-in-time restore, bind the epoch you recorded. |
| `workspace_maintenance` | The workspace store is `draining`, `frozen` or `recovery`. | [Reopen it](#pause-and-reopen-collection) when you are ready. |
| `workspace_unavailable` | The workspace store did not answer in time. | Run `verify` again. If it persists, check Cloudflare's status. |
| `workspace_uninitialized` | A new workspace store has not started yet. | During `apply`, wait. On a finished installation, see [re-bootstrapping a workspace](installer.md#re-bootstrapping-a-workspace). |
| `workspace_unconfigured` | The running version has no valid `WORKSPACE_ID` or recovery epoch yet. It can appear briefly after the secrets upload. | Wait. If it persists, check `wrangler secret list --name oi-acme` for `ANALYSIS_RECOVERY_EPOCH` and the installation config for `WORKSPACE_ID`. |
| `workspace_identity_mismatch` | The workspace store was opened under another name, or `WORKSPACE_ID` changed. | Compare the installation config with the receipt. Never re-bootstrap. |
| `workspace_recovery_epoch_mismatch` | The bound epoch differs from the activated one. | Follow [point-in-time restore](#undo-recent-changes-with-a-point-in-time-restore) from step 5. |
| `workspace_schema_unsupported` | The workspace store's schema is newer than this release reads. | Deploy a release that reads it. |

The installer keeps waiting through `workspace_uninitialized` and `workspace_unconfigured`, and stops at once on `workspace_identity_mismatch`, `workspace_recovery_epoch_mismatch` and `workspace_schema_unsupported`.

## Delete an installation

The installer never deletes anything. Delete an installation by hand, in this order.

1. If you need the data, [back it up](#back-up-an-installation) and check the backup.
2. Delete the Worker. `wrangler` asks `Are you sure you want to delete oi-acme? This action cannot be undone.`

   ```bash
   node_modules/.bin/wrangler delete --name oi-acme
   ```

3. Delete the 2 queues:

   ```bash
   node_modules/.bin/wrangler queues delete oi-acme-analysis
   node_modules/.bin/wrangler queues delete oi-acme-analysis-dlq
   ```

4. In the Cloudflare dashboard, delete the AI Gateway named `oi-acme`, the Run token and the management token, unless another installation uses them.
5. If the installation had a custom domain, remove its route and DNS record.
6. Revoke the provider keys at each provider, unless you use them elsewhere.
7. Delete the installer records folder and the operator token file.

Do the same for a staging installation: its names end in `-staging`.

This guide does not say when Cloudflare erases the workspace store's data after you delete the Worker. Check Cloudflare's Durable Objects documentation before you rely on deletion, for example for a data retention promise.

## Deploy from GitHub Actions

This section applies only to an installation that you set up to be deployed by the `promote-cloudflare` job ([appendix in the installer reference](installer.md#appendix-deploy-from-github-actions-instead-of-the-installer)). The job has never run on GitHub Actions.

To deploy a release:

1. [Classify the release](#classify-a-release) and record what it asks.
2. If you want no analysis to end as needs recovery, drain the workspace store and wait for no claimed or started jobs.
3. If the release changes `wrangler.jsonc` outside the installation's own fields, or you changed the default provider since you last stored it, update `CLOUDFLARE_INSTALL_CONFIG`. Run `config` from a checkout of the release, then store the file it prints in the variable:

   ```bash
   npm run setup:cloudflare -- config --install acme --env production
   ```

4. Start the `CI` workflow on `main` with `promote_cloudflare` set, from the Actions tab or with:

   ```bash
   gh workflow run ci.yml --ref main -f promote_cloudflare=true
   ```

5. Approve the `cloudflare-production` environment when GitHub asks.

| Outcome | What it means | What to do |
| --- | --- | --- |
| The job succeeds. | Deployed and ready. | Record the deployed commit. |
| It succeeds with the warning "held in a maintenance state". | Deployed, and the workspace store is held. | Reopen it, then run `verify --config` with the variable's contents in a file. |
| It fails in the config check or the release check. | Nothing was uploaded. | Fix the cause and start the workflow again. |
| The deploy or verify step fails, or the run is cancelled or times out. | The live version is unknown. | Follow the steps below. |

When the live version is unknown:

1. See which version serves: `node_modules/.bin/wrangler deployments list --name oi-acme`. A deploy by the job carries the message `openinterviewer <first 12 characters of the commit>`.
2. Check readiness: `npm run setup:cloudflare -- verify --config <file> --wait-seconds 180`.
3. If the new version is live and ready, you are done. If the previous version is live, fix the cause and start the workflow again. If it is not ready, revert on `main` and start the workflow again.

A second dispatch waits for the first. A third replaces a waiting second one. A push or pull request never cancels a dispatch.

To roll back, revert on `main` and start the workflow again. Use `update` from a computer only when GitHub Actions cannot run, and only as a deliberate decision.

The job does not read the AI Gateway. To check it, run `verify --install acme --env production` with `CF_AI_GATEWAY_ADMIN_TOKEN` from the computer that holds the receipt.

## Operator CLI

```bash
npm run operator:cloudflare -- status --origin https://<installation>
npm run operator:cloudflare -- maintenance <open|draining|frozen|recovery> --expected-state <state> --expected-version <n> [--classify-in-flight] --origin https://<installation>
npm run operator:cloudflare -- backup export --out <dir> --origin https://<installation>
npm run operator:cloudflare -- backup import --in <dir> --origin https://<installation>
npm run operator:cloudflare -- recovery restore --expected-state <frozen|recovery> --expected-version <n> (--at <time with zone> | --bookmark <bookmark>) --origin https://<installation>
npm run operator:cloudflare -- recovery activate --expected-epoch <ep_…> --origin https://<installation>
```

`--origin` is the scheme and host only. It must be HTTPS, or HTTP for a loopback host in a local rehearsal.

The CLI reads the administrator password and the operator token from standard input as `{"ADMIN_PASSWORD": "…", "OPERATOR_TOKEN": "…"}`, or asks for them at hidden prompts in a terminal. Never pass them as arguments or environment variables.

The CLI signs in and sends the operator token with each request. The Worker accepts an operator request only from a sign-in in the last 15 minutes. The CLI signs in again after 12 minutes, so long exports and imports keep working.

It prints one JSON result on standard output, and progress and errors on standard error. Output holds states, versions, counts, identifiers and error classes, never credentials or research content. The Worker logs every accepted or refused action without content, and the workspace store keeps an audit record of each state change, import and activation.

| Exit | Meaning |
| --- | --- |
| `0` | Done. |
| `1` | Failed, or the outcome is unknown: a network error, a sign-in lockout, a refused backup page or import chunk, or a change that may have happened. |
| `2` | Refused before anything changed: invalid arguments, an incomplete or damaged backup folder, a wrong password or token, the wrong maintenance state, or a definite refusal such as `MAINTENANCE_CONFLICT`, `BOOKMARK_REFUSED`, `DEPLOYMENT_NOT_READY` or `WORKSPACE_HELD`. |
| `130` | You cancelled a credential prompt. |

### When the outcome is unknown

A state change, activation, restore or import may have happened when the reply is lost or unclear. The CLI then exits 1 with `<action> outcome unknown (<reason>)` and `"outcome": "unknown"` in its detail. It reads `status` once and includes it.

Never repeat the command blindly. Read `status` first, and repeat it until it answers. Compare it with what you asked for: a changed state, version or activated epoch means the request ran.

An import is safe to repeat: run the same command again.
