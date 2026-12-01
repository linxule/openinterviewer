# Upgrade from 5.4.x to 6.0.0

Use this page once, to move an OpenInterviewer installation from 5.4.x to 6.0.0. After that, the [operator runbook](runbook.md) covers every update.

Before you start, know these things:

- The upgrade is one-way. 6.0.0 changes the workspace store's schema, and 5.4.6 refuses the changed store with `workspace_schema_unsupported`. To go back, you restore the backup you take in this procedure into a new 5.4.6 installation, and lose everything collected after the backup.
- Take the backup from the 5.4.6 checkout. The 6.0.0 operator CLI cannot export a 5.4.6 workspace store: it refuses with exit 2 before writing anything.
- Drain collection before the update, as the steps below do. Draining means waiting until no interview is in progress, not only stopping new participants. An interview can last up to 4 hours.

Draining avoids these problems in the first minutes after the update:

- a participant who finishes an interview sees the save fail and has to try again
- a participant's save or a researcher's new study, sent on 5.4.x without an answer and sent again on 6.0.0, is refused as a different request
- a 5.x analysis still pending, claimed or started is marked as needing recovery. It does not restart automatically. The researcher can request a new reading in 6.0
- an interview whose participant consented on 5.4.x and finished on 6.0.0 does not keep the 5.4.x record of what its consent notice named

The [6.0.0 release notes](../releases/v6.0.0.md) list what changes for researchers, operators and participants.

## What you need

- the installer records folder of the installation. With 5.4.x defaults, it is `cloudflare/installations/<install>-<env>/` inside the checkout you installed from
- a clean checkout of 5.4.6 and a clean checkout of 6.0.0, in 2 separate folders, each with `npm ci` done
- Node 24.19 or later
- the 5.4.x administrator password (for 5.4.6 operator commands before the deploy), a Cloudflare Access service token (`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, for 6.0.0 operator commands after the deploy), the installation's `OPERATOR_TOKEN`, and the first installation owner's email address
- the AI Gateway management token, for `CF_AI_GATEWAY_ADMIN_TOKEN`, and, if the installation does not use its AI Gateway yet, the AI Gateway Run token. The [install guide](../install.md) says how to create both
- a folder outside both checkouts for the backup

The examples use the installation `acme`. Replace `/path/to/oi-5.4.6` with the folder of your 5.4.6 checkout. In the 6.0.0 checkout, every installer command takes `--state-dir /path/to/oi-5.4.6/cloudflare/installations`, so it reads the same records. If you keep the records somewhere else, pass that folder instead.

Make a copy of the installer records folder before you start, and keep it with the backup.

## Before you start

### Check that your installation uses the AI Gateway

6.0.0 sends every AI request through the installation's own Cloudflare AI Gateway. It does not move an installation to the gateway.

From the 6.0.0 checkout, run:

```bash
npm run setup:cloudflare -- verify --install acme --env production --state-dir /path/to/oi-5.4.6/cloudflare/installations
```

If the installation uses the gateway, `verify` runs its checks. Before the upgrade, a 5.4.x receipt without Access settings reports a config mismatch, and the installation config can differ from the 6.0 template. The upgrade supplies those settings. The gateway checks are separate.

If it does not, `verify` exits 2 with:

```
error: installation acme (production) does not send provider requests through a Cloudflare AI Gateway; OpenInterviewer 6.0 requires one, and this installer does not add one to a deployed Worker
```

Move it to the gateway on 5.4.6 first, as the next section describes. Do this for staging and production separately.

### Move to the AI Gateway first, on 5.4.6

Do this from the 5.4.6 checkout. The switch deploys, so the 5.4.6 release must be built and checked there.

1. Build and check 5.4.6:

   ```bash
   cd /path/to/oi-5.4.6
   npm run build:cloudflare
   npm run check:cloudflare -- --skip-build
   ```

2. Run `status` and note `maintenance.version`:

   ```bash
   npm run operator:cloudflare -- status --origin https://<installation>
   ```

3. Move the workspace store to `draining`:

   ```bash
   npm run operator:cloudflare -- maintenance draining --expected-state open --expected-version <version> --origin https://<installation>
   ```

4. Wait until `status` shows no pending, claimed or started jobs, and until every interview that was under way has finished. A participant can stay in an interview for up to 4 hours after consenting.
5. Set the management token in the installer's environment:

   ```bash
   read -rs CF_AI_GATEWAY_ADMIN_TOKEN   # paste the token, then press Enter
   export CF_AI_GATEWAY_ADMIN_TOKEN
   ```

6. Switch the installation to the gateway. The Run token is read from standard input as JSON. Leave it out if the 5.4.6 installer bound it before. Without `--secrets-stdin`, the installer asks for it at a hidden prompt.

   ```bash
   # Standard input: {"CF_AI_GATEWAY_TOKEN": "…"}
   npm run setup:cloudflare -- update --install acme --env production --change-ai-transport --ai-transport cloudflare-gateway --secrets-stdin --yes
   ```

   Before it acts, it prints what the switch means for participants. It creates or adopts the gateway, tests it, uploads the Run token and deploys. Because the workspace store is draining, it ends held, with exit 3.
7. If it stops part way, run the same command again to finish it. Do not start the upgrade while a change is pending. 5.4.6 `plan` lists a pending change in its notes:

   ```bash
   npm run setup:cloudflare -- plan --install acme --env production
   ```

8. Either continue straight to [upgrade production](#upgrade-production) from step 3 onwards, or reopen with `maintenance open --expected-state draining` and upgrade later.

Until the upgrade, 5.4.6 refuses to analyze again an interview whose participant consented before the switch. 6.0.0 does not check this.

### If GitHub Actions deploys your installation

If the `promote-cloudflare` job deploys your installation, store its config again once, from the 6.0.0 checkout. A 5.4.x config is refused by the job's config check with `installation config drifts from wrangler.jsonc in: …`.

Do this after any switch to the gateway, and before you start the workflow for 6.0.0:

```bash
npm run setup:cloudflare -- config --install acme --env production \
  --access-team-domain acme.cloudflareaccess.com \
  --access-aud <researcher-app-aud> --access-operator-aud <operator-app-aud> \
  --state-dir /path/to/oi-5.4.6/cloudflare/installations
```

The three Access settings supply what the 5.4.x receipt did not record; the receipt itself stays unchanged. The command prints the config file's path. Replace the `CLOUDFLARE_INSTALL_CONFIG` variable in the `cloudflare-production` environment with that file's contents. `config` deploys nothing.

## Tell your researchers what will change

Before you upgrade production, send your researchers the researchers' section of the [release notes](../releases/v6.0.0.md). Tell them when collection will be paused.

## What changes in the workspace store

6.0.0 changes the workspace store's schema once, when it first opens it. Participant links that a study edit had replaced before the upgrade are recorded as revoked. They still cannot be used, and the link list shows them as revoked, dated at the upgrade. Links that worked before the upgrade keep working.

Backups taken on 6.0.0 cannot be imported by 5.4.6. A 5.4.6 backup can be imported into a 6.0.0 installation, which revokes the same links.

## Prepare the 6.0.0 checkout

In the 6.0.0 checkout, run:

```bash
npm ci
npm run build:cloudflare
npm run check:cloudflare -- --skip-build
```

Note `schema.current` in `dist/cloudflare/artifact/manifest.json`. It is 6. You compare it with `status` during the upgrade.

## Upgrade your staging installation

If you have a staging installation, upgrade it first. Follow the production steps below with `--env staging`. Then sign in, create a study, take one interview with a small model through a participant link, and wait for its analysis. These are paid AI requests. Use only test data on staging.

## Upgrade production

Run the operator commands from the checkout the step names. Both checkouts have the same operator commands.

1. Set `CF_AI_GATEWAY_ADMIN_TOKEN` in your shell, as in [move to the AI Gateway first](#move-to-the-ai-gateway-first-on-546), step 5. The 6.0.0 `update` and `verify` then check the gateway as well.
2. From the 5.4.6 checkout, run `status` and note `maintenance.version`. Move the workspace store to `draining`:

   ```bash
   npm run operator:cloudflare -- maintenance draining --expected-state open --expected-version <version> --origin https://<installation>
   ```

3. Wait until no interview is in progress. A participant session lasts up to 4 hours, so wait 4 hours from the move to `draining` to be sure. Run `status` until `jobs.pending`, `jobs.claimed` and `jobs.started` are all 0.
4. Move the workspace store to `frozen`:

   ```bash
   npm run operator:cloudflare -- maintenance frozen --expected-state draining --expected-version <version> --origin https://<installation>
   ```

   If it refuses with `ANALYSIS_IN_FLIGHT`, wait and run `status` again. Or add `--classify-in-flight`, which marks started analyses as needs recovery.
5. From the 5.4.6 checkout, export the backup:

   ```bash
   npm run operator:cloudflare -- backup export --out /path/outside/both/checkouts/acme-backup-5.4.6 --origin https://<installation>
   ```

   It prints `"complete": true`. Keep this folder until you no longer need a way back.

   Use the 5.4.6 checkout. From the 6.0.0 checkout, the export writes nothing, exits 2 and prints:

   ```
   error: backup export interrupted: the installation is at schema 4; this CLI checkout writes backup format 6; run the operator CLI from the release deployed there. Nothing was written. The workspace stays held; return it to service explicitly with a maintenance transition.
   ```

6. From the 6.0.0 checkout, update with your Cloudflare Access application settings:

   ```bash
   npm run setup:cloudflare -- update --install acme --env production \
     --access-team-domain acme.cloudflareaccess.com \
     --access-aud <researcher-app-aud> \
     --access-operator-aud <operator-app-aud> \
     --state-dir /path/to/oi-5.4.6/cloudflare/installations --yes
   ```

   It prints `Checking oi-acme for drift`, then deploys. Because the workspace store is frozen, it ends with exit 3 and:

   ```
   Deployed <commit> to oi-acme; the workspace is held in a maintenance state (draining, frozen or recovery).
   Run verify after reopening it (docs/operations/runbook.md, maintenance states).
   ```

7. From the 6.0.0 checkout (supplying `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` and `OPERATOR_TOKEN`), run `status` until `schemaVersion` equals `6` (the `schema.current` you noted). For a minute or two after the deploy, it may still report the old value.
8. Bootstrap the first installation owner (which also assigns them as owner of every project converted from 5.4.x):

   ```bash
   npm run operator:cloudflare -- bootstrap-owner --email owner@example.org --origin https://<installation>
   ```

9. Reopen:

   ```bash
   npm run operator:cloudflare -- maintenance open --expected-state frozen --expected-version <version> --origin https://<installation>
   ```

   If it refuses with `DEPLOYMENT_NOT_READY`, run `verify` to see why.

If GitHub Actions deploys your installation, replace step 6: start the `CI` workflow on `main` at the 6.0.0 commit with `promote_cloudflare` set, and approve it. The job warns that the workspace store is held. Then continue from step 7. The [runbook](runbook.md#deploy-from-github-actions) describes each outcome of the job.

## Check the upgrade

1. From the 6.0.0 checkout, run `verify`:

   ```bash
   npm run setup:cloudflare -- verify --install acme --env production --state-dir /path/to/oi-5.4.6/cloudflare/installations
   ```

   It must end with `Result: READY`, and the `gateway.settings` and `gateway.logs` lines must pass. For an installation deployed by GitHub Actions, check the deployed file with `verify --config <file>`. To check the gateway too, run the `verify --install` command above with the management token and the same `--access-team-domain`, `--access-aud` and `--access-operator-aud` you supplied to `config`.
2. Sign in, open a study and check that its interviews and analyses are there. Do not start a new interview on production to test it.

From now on, use the 6.0.0 checkout and the [operator runbook](runbook.md). To stop passing `--state-dir`, copy the `acme-production` folder into the 6.0.0 checkout's `cloudflare/installations/` folder.

## If the upgrade fails

If `update` exits 1, or `verify` does not reach `READY`, the workspace store stays frozen. Read the error and the [readiness codes](runbook.md#readiness-codes). Fixing forward on 6.0.0 keeps everything collected. If the workspace store itself cannot be recovered, the 5.4.6 backup can be imported into a new 6.0.0 installation ([restore a backup into a new installation](runbook.md#restore-a-backup-into-a-new-installation)).

To go back to 5.4.6 instead:

1. Leave the upgraded installation frozen.
2. From the 5.4.6 checkout, create a new installation with a name of its own, on the AI Gateway, ready for import:

   ```bash
   npm run setup:cloudflare -- apply --install <new name> --env production \
     --provider <provider> --jurisdiction <jurisdiction> --ai-transport cloudflare-gateway --import-target \
     --operator-token-file /path/outside/the/checkout/<new name>-operator-token --secrets-stdin --yes
   ```

   Standard input holds `ADMIN_PASSWORD`, each provider key and `CF_AI_GATEWAY_TOKEN`. Use the same jurisdiction as the old installation.
3. From the 5.4.6 checkout, import the backup into it, activate its recovery epoch and reopen it, as in [restore a backup into a new installation](runbook.md#restore-a-backup-into-a-new-installation).
4. Give researchers the new installation's web address.

Everything collected after the backup is not in it. This way back has not been rehearsed.
