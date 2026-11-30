# OpenInterviewer

OpenInterviewer runs qualitative research interviews in which an AI interviewer asks your questions and follows up on participants' answers. You install it on your own Cloudflare account, share a link with participants, and read, analyze and export the transcripts.

It is for researchers who want to run adaptive interviews at scale and keep the data in an account they control. You do not need to be a developer to install it or run a study.

## What you need

- a Cloudflare account on the Workers Paid plan
- an API key from Google Gemini, Anthropic Claude, OpenAI or OpenRouter
- 2 Cloudflare AI Gateway tokens, which the [install guide](docs/install.md) explains
- a computer with git and Node.js 24.19 or newer, to run the installer

## Try it without installing

Every installation has a demo at `/demo` that needs no sign-in. It walks through a made-up interview and the notes a researcher would get from it. Every answer in it is pre-written: it calls no AI and saves nothing.

To run the whole application on your own computer, with made-up AI replies and no accounts, see [run the application locally](docs/development.md#run-the-application-locally).

## Install it on your own Cloudflare account

Follow the [install guide](docs/install.md). It ends with you signed in to your installation.

## Run a study

Follow the [research guide](docs/research-guide.md): create a study, write your consent text, share links, analyze interviews and export your data.

## Look after an installation

To update, back up, restore or repair an installation, use the [operator runbook](docs/operations/runbook.md). The [installer reference](docs/operations/installer.md) lists every installer command and option. If you are upgrading from 5.4.x, follow [upgrade to 6.0](docs/operations/upgrade-to-6.md).

An AI agent that operates an installation can use the [agent skill](skills/openinterviewer-cloudflare/SKILL.md).

## What happens to participants' data

- The consent page always tells participants that the interviewer is an AI system.
- Interview text goes to the AI provider the researcher chose, through the installation's own Cloudflare AI Gateway, which keeps no logs.
- Studies and interviews are stored in the researcher's own Cloudflare account.
- Each interview records the AI provider and model the study was set to use for the conversation. Each analysis records the provider, the model it asked for and the model the provider reported serving. The export includes all of them.

The research guide explains [what happens to participants' data](docs/research-guide.md#what-happens-to-participants-data) in full. Researchers remain responsible for their consent text, retention, deletion, provider terms and research governance.

## What changed

Read the [release notes](docs/releases/). The latest is [6.0.0](docs/releases/v6.0.0.md).

## Contribute

Start with [`CONTRIBUTING.md`](.github/CONTRIBUTING.md) and the repository map in [`AGENTS.md`](AGENTS.md). The [development guide](docs/development.md) lists the checks, test lanes and release steps.

## Acknowledgments

Thank you to [@8888oukaouka-spec](https://github.com/8888oukaouka-spec) for the
[openinterviewerver02 fork](https://github.com/8888oukaouka-spec/openinterviewerver02),
its study-deletion prototype and historical-analysis change, and the research
workflow proposal that helped shape v5's evidence exploration, and for the ideas
behind interview languages, voice input, Markdown export (5.1) and projects (5.3). See
[the acknowledgments](docs/acknowledgments.md) for the contributions and source commits.

## License

MIT
