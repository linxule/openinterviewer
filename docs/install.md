# Install OpenInterviewer

This guide takes you from a Cloudflare account to a signed-in installation of OpenInterviewer. You run the installer from a terminal on your own computer. It creates the Worker and research workspace in your Cloudflare account. You attach the custom domain where researchers sign in and participants join.

You do not need to be a developer. You do need to copy commands into a terminal and keep a few secrets safe.

For every installer option and every refusal, see the [installer reference](operations/installer.md).

## What you need before you start

- A Cloudflare account on the Workers Paid plan, which is the plan OpenInterviewer is supported on. The Free plan limits each request to 10 ms of CPU time, which is too little for OpenInterviewer.
- Cloudflare Zero Trust (Access) on that account, so researchers sign in with their email address while `/p/*` participant links bypass Access, and a custom domain routed to the installation's Worker (`workers.dev` is disabled so Access cannot be bypassed).
- An API key from at least one AI provider: Google Gemini, Anthropic Claude, OpenAI or OpenRouter. Create it on the provider's own website. The provider bills this key for every interview and analysis.
- 2 Cloudflare API tokens for AI Gateway, both created for the account you install into. Every AI request your installation makes goes through your own Cloudflare AI Gateway.
- A computer with git, Node.js 24.22+ (24.x) or 26.12+ (26.x), and a terminal.
- The email address of the first installation owner, who can create projects and invite collaborators.

### The 2 AI Gateway tokens

| Token | Cloudflare permission | What it is for | How you give it to the installer |
| --- | --- | --- | --- |
| Management token | AI Gateway Read and Edit | The installer uses it to create and check your gateway. It is never stored in your installation. | In the environment variable `CF_AI_GATEWAY_ADMIN_TOKEN` |
| Run token | AI Gateway Run | Your installation uses it to send each AI request through the gateway. | Typed at a hidden prompt as `CF_AI_GATEWAY_TOKEN` |

The Run token must be at least 32 characters with no spaces. It can send through every gateway in the account, so create it for this account only. Each token must be different from every other secret you use.

## What it costs

- Cloudflare charges for the Workers Paid plan. Storage, requests and background analysis count against that plan.
- Participants bypass Access and use none of the [50 free Zero Trust seats](https://www.cloudflare.com/sase/products/access/). Access seats are for people who sign in, not for participant links.
- Your AI provider charges for each interview turn and each analysis, to the API key you supply.
- If a study uses voice transcribed by the installation, Cloudflare Workers AI charges for each audio minute after a free daily allowance.

## Install

### 1. Download OpenInterviewer

In a terminal, run:

```bash
git clone https://github.com/linxule/openinterviewer.git
cd openinterviewer
```

This creates a folder called `openinterviewer`. Run every later command from inside it.

### 2. Install what the installer needs

```bash
npm ci
npx playwright install chromium
```

The first command installs OpenInterviewer's dependencies. The second installs the browser that the release check uses to test the app.

### 3. Connect to your Cloudflare account

```bash
node_modules/.bin/cf auth login
```

Your web browser opens and asks you to allow Wrangler, Cloudflare's command-line tool, to use your account. Allow it, then return to the terminal.

### 4. Build and check OpenInterviewer

```bash
npm run check:cloudflare
```

This builds OpenInterviewer and tests the build on your computer. It needs an internet connection. The last line is:

```text
✓ release check passed: N/N lanes passed
```

where N is the number of test lanes. The installer refuses to install a build that has not passed this check.

The check refuses to run if you have changed or added any file in the folder. If it fails for another reason, run it again once. If it still fails, report the output as an issue on GitHub.

### 5. Choose a name, a provider and where your data is stored

You will use 3 choices in every command that follows:

- A name for the installation, such as `acme`. Use 1 to 24 lowercase letters, numbers or hyphens. Do not end it with `-staging`.
- The default AI provider for new studies: `gemini`, `claude`, `openai` or `openrouter`. You need that provider's key.
- Where Cloudflare stores your study data: `eu` (in the European Union), `fedramp` (Cloudflare's FedRAMP jurisdiction) or `none` (no restriction). The installer recommends `eu`. You cannot change this after you install.

The storage choice covers the database that holds your studies and interviews. It does not control where Cloudflare runs requests or where your AI provider processes interview text. Cloudflare AI Gateway may process your installation's AI requests anywhere, including outside the European Union, whichever option you choose. The consent page does not say this. To tell participants, write it in your [consent text](research-guide.md#write-your-consent-text).

### 6. Choose who can sign in and preview the installation

For automatic setup, use a custom domain and list the researchers who should be able to sign in. The public pages and participant interviews do not require a seat. A domain invitation admits **every** email address at that domain; use individual addresses if you want to limit seats.

Create an API token for the installation's account with Access: Organizations Read, Access: Apps and Policies Write, and Access: Service Tokens Write. Give it to the installer in this terminal, not as a command-line argument:

```bash
read -rs CF_ACCESS_ADMIN_TOKEN && export CF_ACCESS_ADMIN_TOKEN
```

Paste the token and press Enter. The installer uses it to discover your Zero Trust team and manage the installation's Access apps; it does not store it or give it to the Worker. Replace the host and email in this example with yours:

```bash
npm run setup:cloudflare -- plan --install acme --env production --provider gemini --jurisdiction eu \
  --origin https://interviews.example.org --access-emails you@example.org
```

If you already manage Access in the dashboard, skip the Access admin token and use your existing team hostname and two application AUDs instead. The [manual Access instructions](operations/installer.md#manual-access) give the paths and policies to configure.

This changes nothing. It shows:

- the Cloudflare account it will use
- the resources it will create
- the secrets it will generate, and the ones you must supply
- notes on billing, storage and AI Gateway
- `Artifact      ready`, followed by a code, if step 4 passed

If your Cloudflare login can reach more than one account, the installer asks you to choose one. Add `--account-id` followed by the account's ID to this and every later command.

### 7. Give the installer your management token

Run:

```bash
read -rs CF_AI_GATEWAY_ADMIN_TOKEN && export CF_AI_GATEWAY_ADMIN_TOKEN
```

Paste the management token and press Enter. Nothing appears while you paste. The token stays in this terminal window only. If you close the window, repeat this step.

### 8. Install

Choose two new files outside the checkout: one for the maintenance bearer token and one for the operator's Access service credentials. The installer writes both privately (mode 0600). Include the future owner in your invitations; naming the owner does not grant them Access sign-in.

```bash
npm run setup:cloudflare -- apply --install acme --env production \
  --origin https://interviews.example.org --access-emails you@example.org \
  --provider gemini --jurisdiction eu --owner-email you@example.org \
  --service-token-file ~/openinterviewer-acme-service.json \
  --operator-token-file ~/openinterviewer-acme-operator-token --yes
```

Alternatively, manual Access uses `--access-team-domain <team>.cloudflareaccess.com --access-aud <researcher-aud> --access-operator-aud <operator-aud>` in place of the invitation flags. For automatic owner bootstrap in manual mode, supply the existing operator service credentials as described in the [installer reference](operations/installer.md#first-owner).

The installer asks for your provider key (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY`), your AI Gateway Run token (`CF_AI_GATEWAY_TOKEN`), and any installation credentials not passed on standard input. Nothing appears while you type or paste.

The installer then creates your installation step by step. When it waits for the custom domain, [attach the domain to your Worker](#use-your-own-web-address) in Cloudflare. One line says:

```text
OPERATOR_TOKEN written once to /Users/you/openinterviewer-acme-operator-token (mode 0600). Move it into your password manager.
```

When it finishes, it prints:

```text
Installation acme (production) is ready.
  URL        https://interviews.example.org
```

followed by lines for the Worker, AI Gateway, version and receipt. The URL is your installation's web address. Write it down.

If you keep your secrets in a password manager that can print them, you can pass them on standard input instead of typing them. Add `--secrets-stdin` and send a JSON object with the names above. The [installer reference](operations/installer.md#credentials) describes it.

### 9. Sign in as the first installation owner

If you passed `--owner-email`, the installer has already called the bootstrap endpoint. If an owner already existed it reports that and leaves ownership unchanged. If you omitted the option, run `npm run operator:cloudflare -- bootstrap-owner --email you@example.org --origin https://interviews.example.org` and supply the service credentials and bearer token at its protected prompts.

1. Open `https://interviews.example.org/studies`.
2. Sign in with the owner's invited email using your Zero Trust identity provider or one-time code.
3. Set your display name and select **Create project** to create your first project.

## Keep your records safe

The installer keeps its records of your installation in the folder `cloudflare/installations` inside `openinterviewer`. Keep that folder, and back it up. You need it to update, check or repair the installation. It holds no passwords or keys.

After bootstrap, move the bearer token and both values from the service JSON into your password manager. Removing the local credential files does not remove the service token or require another rotation.

## Check your installation later

To check that your installation is working, run:

```bash
npm run setup:cloudflare -- verify --install acme --env production
```

The [operator runbook](operations/runbook.md#check-that-an-installation-is-working) explains what each result means.

Cloudflare Security Insights may report a critical **Overprovisioned Access Policies** finding for your host's `/p` path. This is expected. The installer gives participant routes a Bypass policy for Everyone, so participants can join without signing in or using a Zero Trust seat, and the installation checks each participant link's own random code. Do not change this policy to Allow or limit it to researchers: every participant link would then open a Cloudflare sign-in page, and no interview could start. To confirm that only the intended routes are public, run the check above. With Access on your own web address, it tries the landing page, participant routes and researcher routes without signing in. Then, in Security Insights, select **Details** on the finding, select **Archive insight**, choose **Accept Risk** and give your reason, for example "Participant routes are public by design; each link is protected by its own code."

## Use your own web address

Attach the host you passed with `--origin` to this installation's Worker in Cloudflare: open the Worker, then **Settings → Domains & Routes → Add → Custom Domain**. The first deploy temporarily enables the Worker's own `workers.dev` address to initialize its workspace. Once the custom host answers, the installer clears bootstrap and disables that alternate address. If setup timed out waiting for routing, attach the domain and rerun the same command. Subsequent deploys keep `workers_dev: false`.

## If the install stops part way

The installer records each step it finishes. If it stops, read the message it prints: it says what went wrong and what to do. Fix that, then run the same `apply` command from step 8 again. It continues from the first step that did not finish, and asks only for the secrets it still needs.

## Next steps

- Run your first study with the [research guide](research-guide.md).
- Learn how to update, back up and look after your installation in the [operator runbook](operations/runbook.md).
