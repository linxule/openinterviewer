# Install OpenInterviewer

This guide takes you from a Cloudflare account to a signed-in installation of OpenInterviewer. You run the installer from a terminal on your own computer. It creates everything in your Cloudflare account and tells you the web address where you sign in.

You do not need to be a developer. You do need to copy commands into a terminal and keep a few secrets safe.

For every installer option and every refusal, see the [installer reference](operations/installer.md).

## What you need before you start

- A Cloudflare account on the Workers Paid plan, which is the plan OpenInterviewer is supported on. The Free plan limits each request to 10 ms of CPU time, which is too little for OpenInterviewer.
- Cloudflare Zero Trust (Access) on that account, so researchers sign in with their email address while `/p/*` participant links bypass Access, and a custom domain routed to the installation's Worker (`workers.dev` is disabled so Access cannot be bypassed).
- An API key from at least one AI provider: Google Gemini, Anthropic Claude, OpenAI or OpenRouter. Create it on the provider's own website. The provider bills this key for every interview and analysis.
- 2 Cloudflare API tokens for AI Gateway, both created for the account you install into. Every AI request your installation makes goes through your own Cloudflare AI Gateway.
- A computer with git, Node.js 24.19 or newer, and a terminal.
- The email address of the first installation owner, who can create projects and invite collaborators.

### The 2 AI Gateway tokens

| Token | Cloudflare permission | What it is for | How you give it to the installer |
| --- | --- | --- | --- |
| Management token | AI Gateway Read and Edit | The installer uses it to create and check your gateway. It is never stored in your installation. | In the environment variable `CF_AI_GATEWAY_ADMIN_TOKEN` |
| Run token | AI Gateway Run | Your installation uses it to send each AI request through the gateway. | Typed at a hidden prompt as `CF_AI_GATEWAY_TOKEN` |

The Run token must be at least 32 characters with no spaces. It can send through every gateway in the account, so create it for this account only. Each token must be different from every other secret you use.

## What it costs

- Cloudflare charges for the Workers Paid plan. Storage, requests and background analysis count against that plan.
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
node_modules/.bin/wrangler login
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

### 6. Preview what the installer will create

This example uses the name `acme`, the provider `gemini` and EU storage. Replace them with your own choices.

```bash
npm run setup:cloudflare -- plan --install acme --env production --provider gemini --jurisdiction eu
```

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

Choose where the installer should save your operator token. The operator token lets you run maintenance commands later, such as backups. The installer writes it once to a new file. The file must be outside the `openinterviewer` folder, and must not exist yet. The [installer reference](operations/installer.md#where-the-operator-token-goes) lists the other rules. This example puts it in your home folder:

```bash
npm run setup:cloudflare -- apply --install acme --env production \
  --origin https://interviews.example.org \
  --access-team-domain acme.cloudflareaccess.com \
  --access-aud <researcher-app-aud> \
  --access-operator-aud <operator-app-aud> \
  --provider gemini --jurisdiction eu \
  --operator-token-file ~/openinterviewer-acme-operator-token --yes
```

The installer asks for your provider key (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY`), your AI Gateway Run token (`CF_AI_GATEWAY_TOKEN`), and any installation credentials not passed on standard input. Nothing appears while you type or paste.

The installer then creates your installation step by step and prints a line for each step. One line says:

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

### 9. Bootstrap the first installation owner and sign in

1. Using a Cloudflare Access service token (`CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`) for the operator Access application and the `OPERATOR_TOKEN` written in step 8, bootstrap the first installation owner:

   ```bash
   npm run operator:cloudflare -- bootstrap-owner --email you@example.org --origin https://interviews.example.org
   ```

2. Open `https://interviews.example.org/studies` in a browser.
3. Sign in through Cloudflare Access with `you@example.org` (using a one-time code or an identity provider configured in Cloudflare Zero Trust).
4. Set your display name on first visit, then select **Create project** to create your first project and invite teammates as **Owner**, **Can edit** or **Can read**.

## Keep your records safe

The installer keeps its records of your installation in the folder `cloudflare/installations` inside `openinterviewer`. Keep that folder, and back it up. You need it to update, check or repair the installation. It holds no passwords or keys.

Move the operator token from its file to somewhere safe, such as a password manager, then delete the file.

## Check your installation later

To check that your installation is working, run:

```bash
npm run setup:cloudflare -- verify --install acme --env production
```

The [operator runbook](operations/runbook.md#check-that-an-installation-is-working) explains what each result means.

## Use your own web address

To use your own domain instead of the `workers.dev` address, add `--origin` followed by the full address, such as `--origin https://interviews.example.org`, to the `apply` command in step 8. Before the installation can pass its final check, you must route that domain to the installation's Worker in the Cloudflare dashboard: open the Worker, then **Settings**, then **Domains & Routes**. The installer stops and tells you this if the domain is not routed yet.

## If the install stops part way

The installer records each step it finishes. If it stops, read the message it prints: it says what went wrong and what to do. Fix that, then run the same `apply` command from step 8 again. It continues from the first step that did not finish, and asks only for the secrets it still needs.

## Next steps

- Run your first study with the [research guide](research-guide.md).
- Learn how to update, back up and look after your installation in the [operator runbook](operations/runbook.md).
