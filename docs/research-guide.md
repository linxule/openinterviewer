# Research guide

This guide takes you through a study in OpenInterviewer, from signing in to exporting your data. It is for researchers. It assumes someone has already installed OpenInterviewer: if not, start with the [install guide](install.md).

The sections follow the order you will need them:

1. [Sign in](#sign-in)
2. [Create a study](#create-a-study)
3. [Write your consent text](#write-your-consent-text)
4. [Set up the interviewer](#set-up-the-interviewer)
5. [Choose the AI model and how much it reasons](#choose-the-ai-model-and-how-much-it-reasons)
6. [Preview the study](#preview-the-study)
7. [Share a participant link](#share-a-participant-link)
8. [Change a study after you start collecting](#change-a-study-after-you-start-collecting)
9. [Watch interviews arrive](#watch-interviews-arrive)
10. [Read each interview and its analysis](#read-each-interview-and-its-analysis)
11. [Analyze several interviews together](#analyze-several-interviews-together)
12. [Ask questions with Explore](#ask-questions-with-explore)
13. [Export your data](#export-your-data)

Reference sections follow: [what happens to participants' data](#what-happens-to-participants-data), [text for your ethics application or methods section](#text-for-your-ethics-application-or-methods-section), languages, voice, projects, limits, the sample study and the interviewer's built-in instructions.

## Sign in

1. Open your installation's web address and select **Researcher sign in**.
2. Type the administrator password in **Password** and select **Login**.

You see **My Studies**, the list of your studies. You stay signed in on that browser for 7 days, or until you select **Log out**. Every researcher on an installation signs in with the same administrator password.

## Create a study

1. On **My Studies**, select **Create Study**. The **Study Setup** page opens.
2. Under **Study Details**, fill in **Study Name** and **Research Question**. Both are required. **Researcher Contact** is optional: participants see it on the consent page and after they finish.
3. Work through the other sections, described in the rest of this guide. To see a filled-in study first, select **Load Example**.
4. Select **Save Study**. The button reads **Saved** once your changes are stored.

You can save a draft before your installation has a key for the provider you chose. You need the key to preview the study and to create a participant link. While the installation has no key for a study's provider, participants cannot open the study: its link page says the study is not available yet.

## Write your consent text

Write your consent text in the **Consent Text** section. Participants read it exactly as you write it. If you leave it blank, OpenInterviewer writes one from your research question when you save. That default text says: "An AI interviewer conducts this conversation, and your responses are processed by AI services chosen by the researcher." Edit it as your ethics approval requires.

**What participants will read** shows your text as it will appear.

The consent page always adds these, whatever your text says:

- the study name and an outline of the interview: background questions, your core questions, possible follow-up questions and a final feedback question
- "Estimated time: 10-15 minutes", which is the same for every study
- a data notice that starts: "The interviewer is an AI system. Your responses are processed by AI services the researcher has chosen."
- if the study offers voice input, a sentence saying who turns speech into text
- a sentence naming you as the study's data controller and asking participants to contact you about retention, access and deletion
- your researcher contact, if you gave one

The participant agrees by selecting **I consent — begin the interview**. OpenInterviewer records a fingerprint (a hash) of the consent text they accepted and the time they accepted it.

The page names no AI provider or model, and says nothing about where AI requests are processed. Your installation's Cloudflare AI Gateway may process requests at any location, including outside the European Union, whatever storage location was chosen at install. If your ethics approval or data protection rules require participants to be told which provider or model you use, or where their answers are processed, say so in your consent text.

You can also write the text participants see after they finish, in **Thank-You Screen**. If you leave it blank, they see a short default.

## Set up the interviewer

You shape the interview in these sections of **Study Setup**:

- **Profile Fields**: background facts the interviewer gathers first, such as current role or industry. Select **Add Custom** to add your own, and mark each one required or optional.
- **Core Questions**: the questions every interview covers. Select **Add Question** to add one.
- **Topic Areas**: areas the interviewer may explore. Select **Add Topic** to add one.
- **Interview Structure**: choose **Cover every question (Structured)**, **Balance coverage and depth (Standard)** or **Go deep (Exploratory)**.
- **Interviewer Manner**: how the interviewer phrases questions. By default it asks brief, open, non-leading questions, one at a time, without praise. Start from a preset (**Neutral**, **Warm**, **Formal**, **Plain language** or **Concrete incidents**) or write your own instructions, up to 4,000 characters. Participants never see them.

Your manner instructions go to the AI word for word with every turn. They can override the built-in question craft, such as asking one question at a time. They cannot change the interview's phases, its ending or the profile fields it collects. Instructions steer the AI but do not bind it, so read your first transcripts closely.

2 examples you can paste into **Instructions to the interviewer**:

- "Use polite (desu/masu) register." This changes how the interviewer speaks in Japanese. The language itself is a [study setting](#offer-the-interview-in-other-languages).
- "Ask two short, open questions per turn. Do not suggest answers or evaluate responses." This overrides the one-question rule. Preview the study to check the result.

The full built-in instructions are at the end of this guide, in [the interviewer's built-in instructions](#the-interviewers-built-in-instructions).

## Choose the AI model and how much it reasons

In **AI Provider**, choose the provider and the model. Every request goes through your installation's Cloudflare AI Gateway. You can only choose providers whose key your installation holds. If a study's provider has no key, the section says so, for example "Anthropic Claude is not available", and shows the command that adds the key. Ask whoever runs your installation to run it, as the [operator runbook](operations/runbook.md#add-replace-or-remove-provider-keys) describes.

The **Model** list shows suggested models for each provider. For OpenRouter, you can also choose **Custom provider/model ID…** and type any OpenRouter model ID in the form `provider/model`.

A study keeps the model you saved. If a later release no longer lists it, the form shows it as "(saved; not one of the listed models)" and keeps using it. If the provider stops serving a model, interview turns and analysis that use it fail with the provider's error. Choose another model when that happens.

**Interviewer reasoning** sets how much the AI reasons before each reply to a participant:

- **Low (default)** keeps replies quick.
- **Medium** can improve follow-up questions, but each reply is slower and costs more.

Analysis always runs at medium. A custom OpenRouter model ignores this setting and runs at its own default.

## Preview the study

Before you share a link, select **Preview** at the top of **Study Setup**, or **Preview Saved Study** at the bottom. You take the interview as a participant would, then see a preview of the analysis.

Preview runs the study as you last saved it, so save first. Preview interviews are not added to your study data. They do count toward your [AI request limits](#limits-on-the-ai-requests-you-start), and your provider charges for them.

## Share a participant link

1. On **Study Setup**, save the study.
2. Under **Participant Link**, select **Generate Participant Link**.
3. Select **Copy** and send the link to your participants.

Copy the link when you create it. You cannot see it again later.

To create more links, open the study, select **Study settings**, then **Generate New Link** under **Link Management**. **Generated links** lists every link with its status: **Active**, **Revoked**, **Expired** or **Globally disabled**.

In **Link Settings**, **Link Expiration** sets how long new links work: **Never expire**, or 7, 30 or 90 days after you create them.

Before you send the link to anyone, open it in a private browser window and take the interview yourself. This is a real interview: it is saved and analyzed like any other.

### What participants do

1. Open the link. If the study offers more than one language, choose one.
2. Read the consent page and select **I consent — begin the interview**.
3. Answer the interviewer's questions.
4. Select **Continue to save interview** at the end, or **Finish early** to stop sooner.
5. Wait for "Your responses have been saved. It is now safe to close this tab."

If saving fails, the participant keeps the tab open and selects **Retry save**. Once it is saved, they can close the tab. Analysis runs afterwards and does not need them.

## Change a study after you start collecting

You can edit a study at any time: open it, select **Study settings**, then **Edit study**. When you save a change, **Study Setup** reminds you: "Saving changes keeps completed interviews as they were collected. Anyone in the middle of an interview will have to start again."

When you save a change:

- The study's revision number goes up by one.
- Links you have shared keep working. Anyone who opens one afterwards sees the study as it is now, including your new consent text.
- Completed interviews keep the settings, consent text and revision they were collected under.
- A participant in the middle of an interview cannot continue. They see "This study was updated, so this interview cannot continue. Reopen your study link and start again." What they already wrote stays on their screen, but it is not saved.

Saving without any change does not change the revision.

To avoid restarting anyone's interview, make changes before you share links, or pause the study first.

### When a link expires

An expired link stops new participants from starting. A participant who opened it before it expired can finish and save their interview: their session lasts up to 4 hours. To stop participants who are already inside, revoke the link or pause participant access, as described below.

Expired links stay in **Generated links** for a while, and you can revoke them there.

### Pause, resume or revoke

- To stop everyone, including participants in the middle of an interview, open **Study settings** and use the **Participant Access** switch. It shows **OPEN · PAUSE** while open and **PAUSED · RESUME** while paused. Pausing does not change the revision, and your links work again when you resume.
- To stop one link, select **Revoke** next to it in **Generated links**. Anyone using that link stops, including participants in the middle of an interview. A revoked link does not work again.

### Delete a study

Open **Study settings**, go to **Danger Zone** and select **Delete study**. Select **Continue to permanent deletion**, tick the confirmation and select **Permanently delete study and data**.

This deletes the study, its interviews, analyses, links, aggregate analysis and Explore notebook from your installation. It cannot delete files you have already downloaded, backups the operator holds, or requests already sent to an AI provider.

## Watch interviews arrive

Open the study from **My Studies**. The **Interviews** tab lists every saved interview with when it was conducted and its analysis status. The page does not refresh by itself: reload it to see new interviews.

**Interviews**, at the top of every page, lists interviews from all your studies.

## Read each interview and its analysis

Select an interview to open it. You see:

- the **Transcript** and **Analysis** tabs
- **Conducting provider and model**: the provider and model the study was set to use when the interview was saved
- the interviewer instructions in force when it was saved
- **Download transcript** and **Download JSON**

Analysis starts by itself after the participant saves. The **Analysis** tab shows its state:

- **Analysis pending** or **Analysis queued**: waiting to start
- **Analysis running**: in progress
- **Analysis failed**: select **Run analysis**
- **Analysis needs recovery**: the request may have reached the provider, but OpenInterviewer could not confirm the result. See [when analysis needs recovery](#when-analysis-needs-recovery).

To analyze every interview still waiting in a study, select **Analyze N pending** on the **Interviews** tab, where N is the number waiting.

Analysis uses the study's provider and model at the time it runs. If you change the model after an interview was collected, analyzing it again uses the new model. The analysis records the model it asked for and the model the provider reported serving.

### When analysis needs recovery

The interview is saved. The page says: "This interview is saved, but we could not confirm the analysis result. Running it again may make another paid provider request." Select **Run analysis again** when you are ready to pay for that request.

## Analyze several interviews together

On the study's **Overview** tab, **Aggregate Analysis** looks for themes across interviews.

1. Select **Choose analysis dataset** to pick which interviews to include, by revision, by interview or by profile field. Without a choice, it uses the interviews from the study's current revision.
2. Select **Analyze selected interviews**. It reads **Re-analyze selected interviews** once there is a result.

Every selected interview needs a finished analysis first. One analyzed interview is enough.

After an aggregate analysis, **Create Follow-up Study** drafts a new study from its findings, for you to review and save.

## Ask questions with Explore

The **Explore** tab answers your own questions about the interviews in one study, with quotations from the transcripts.

1. Under **Choose the research dataset**, pick the interviews: by revision, by interview or by profile field. Select **Apply dataset selection**.
2. Under **Ask of the selected transcripts**, write your question. For example, ask for provisional groupings of participants, common concerns, unexpected themes, or evidence for and against a hypothesis.
3. Read the answer. It separates quotations that support, challenge or leave the answer uncertain.

Explore reads the saved transcripts, including interviews whose own analysis is pending or failed. A quotation it finds in a transcript is real. That does not prove its interpretation is right or that a theme is common.

Each answer is saved in the **Study notebook** with your question, the interviews it read and the model that answered. You can select **Download answer** or **Continue from this question**.

Explore reads at most 100 interviews in one question, and less if they are long. If your selection is too large, it refuses before contacting the provider: choose fewer interviews or export them. It never samples your selection without telling you. Each study keeps at most 500 answers.

If an answer is interrupted, it is marked as needing recovery. Select **Start a new paid attempt** to try again; the provider charges for it.

## Export your data

| What you want | Where to find it | What you get |
| --- | --- | --- |
| Everything in one study | **Study settings**, then **Export this study** | A ZIP file |
| Every study, or one chosen study | **Interviews** page, then **Export All** or **Export selected study** | A ZIP file |
| Transcripts to read | **Study settings**, then **Export transcripts (.md)** | One Markdown file |
| A project's transcripts | **···** next to the project on **My Studies**, then **Export transcripts** | One Markdown file |
| One interview | The interview page, **Download transcript** or **Download JSON** | One file |

Each ZIP file contains:

| File | What it holds | Open it with |
| --- | --- | --- |
| `analysis/README.md` | The data dictionary: what every column and field means | Any text editor |
| `analysis/interviews.csv` | One row per interview: study settings at collection, AI models used, consent record, analysis summary and one column per profile field | A spreadsheet |
| `analysis/interviews.jsonl` | The same, one interview per line, with every turn's exact text | A coding tool such as R or Python |
| `analysis/turns/001.csv` and so on | One file per interview, one row per turn | A spreadsheet |
| `analysis/profile_fields.csv` | One row per profile answer, with the field's label at collection | A spreadsheet |
| `summary.csv` | One row per interview: date, length in minutes, number of messages and themes, key insight and analysis status | A spreadsheet |
| `001_<date>_<id>.json` and so on | The full stored record of each interview | A coding tool |
| `001_<date>_<id>.md` and so on | Each interview's transcript and analysis | Any text editor |
| `aggregates/` | The aggregate analysis | A coding tool |
| `explorations/` | The Explore notebook answers | A coding tool |

The files are plain CSV, JSON, JSON Lines and Markdown. You do not need OpenInterviewer, or any of its code, to read them.

Spreadsheet programs can treat text that starts with `=`, `+`, `-` or `@` as a formula. To prevent this, the CSV files add an apostrophe at the start of such text. For exact quotations, use `interviews.jsonl`, which keeps every word as the participant wrote it.

The Markdown transcript file starts with a warning to check it against your consent text before you share it with an AI tool. Each interview in it names the provider and model the study was set to use for the conversation.

## What happens to participants' data

- The interviewer is an AI. The consent page always says so.
- Interview text goes to the AI provider you chose for the study, through your installation's own Cloudflare AI Gateway. The installer sets the gateway to keep no logs and no cache.
- OpenInterviewer asks providers not to store or train on interview text where they offer that setting: OpenAI and Gemini requests ask not to be stored, and OpenRouter requests allow only providers that keep no data. Each provider's own terms decide what happens.
- Studies and interviews are stored in your Cloudflare account, in the storage location chosen at install. That choice does not control where Cloudflare runs requests, where the AI Gateway processes them (it may be outside the European Union), or where AI providers process text. The consent page does not mention location.
- Each interview records the provider and model the study was set to use for the conversation. Each analysis records its provider, the model it asked for and the model the provider reported serving.
- OpenInterviewer refuses nothing because of which provider or model you use, and makes participants no promise about one. That choice is yours and your research team's.
- Voice input, if you turn it on, is handled as described in [let participants speak their answers](#let-participants-speak-their-answers).

## Text for your ethics application or methods section

You can adapt this text:

> Interviews were conducted with OpenInterviewer, an open-source AI interviewing tool, installed on the research team's own Cloudflare account. Before each interview, participants read the consent text written by the research team and a fixed notice stating that the interviewer is an AI system. OpenInterviewer recorded a hash of the consent text each participant accepted and the time of acceptance. For each interview, it recorded the AI provider and model selected to conduct the conversation, the interviewer instructions in force, and the study settings at the time of collection. For each analysis, it recorded the provider, the model requested, the model the provider reported, and, for routed providers, the upstream provider that served the request.

Where each record is in the export:

| Record | `analysis/interviews.csv` and `interviews.jsonl` | Per-interview `.json` file |
| --- | --- | --- |
| Provider selected for the conversation | `conducted_by_provider` | `conductedByProvider` |
| Model selected for the conversation | `conducted_by_model` | `conductedByModel` |
| Interviewer reasoning for the conversation | Not included | `collectionConfig.enableReasoning`: `true` means medium; absent or `false` means low |
| Interviewer instructions in force | Not included | `conductedWithInstructions` |
| Study settings at collection | `study_revision`, `research_question`, `core_questions`, `topic_areas` | `collectionConfig` |
| Consent fingerprint and time | `consent_hash`, `consent_accepted_at_utc` | `consentHash`, `consentAcceptedAt` |
| Analysis provider | `analysis_provider` | `aiProvider` |
| Model the analysis requested | `analysis_requested_model` | `requestedAiModel` |
| Model the provider reported | `analysis_model` | `aiModel` |
| Upstream provider, for OpenRouter | `analysis_routed_provider` | `routedProvider` |

Analysis always runs at medium reasoning. The conversation fields record the model the study requested, not a model the provider reported. The data dictionary in `analysis/README.md` defines every field.

Interviews collected with OpenInterviewer 5.x may also carry `provider_commitment` and `consent_transport`. These record what that version's consent notice told participants about the AI provider. Read [the 6.0.0 release notes](releases/v6.0.0.md) if your study has such interviews.

## Offer the interview in other languages

**Interview Languages** lists the languages participants may choose: English, Simplified Chinese, French, Japanese, Korean and Spanish. With more than one, the consent page opens with a language choice. The consent page, data notice, interview and thank-you screen then use that language, and the interviewer conducts the whole interview in it.

- Write consent text for each language. If you leave one blank, it is written from your research question in that language when you save.
- Analysis is written in your installation's analysis language, which the operator sets. It is English unless the operator changes it. Quotations stay in the participant's language. **Interview Languages** shows the current setting.
- Each interview records the language it was conducted in.

The participant screens and the data notice were translated and reviewed with AI models. They are not certified translations. Have your consent text, and the data notice, checked in each language as your ethics process requires. The [translation review record](translations/REVIEW-2026-10.md) lists what was reviewed.

## Let participants speak their answers

**Voice Input** lets participants speak an answer instead of typing it. The text appears in their answer box, and they can check and edit it before selecting **Send**. Nothing is sent until they do. The consent page says who turns speech into text.

| Option | Who turns speech into text | Where it works |
| --- | --- | --- |
| **Off** (default) | Nobody: participants type | Everywhere |
| **Transcribed by this installation (Cloudflare Workers AI)** | Cloudflare, in your account. Recordings of up to 1 minute are sent once and not kept by OpenInterviewer. | Current browsers on phones and computers |
| **On the participant’s computer (desktop Chrome only)** | The participant's browser, on their computer | Desktop Chrome. Other browsers show no microphone, so participants type. |
| **The browser’s own dictation** | Google in Chrome, Apple in Safari, under their terms | Chrome and Safari. Not Firefox. |

Read the description under each option in **Voice Input** before you choose. Use browser dictation only where your ethics approval allows Google or Apple to process the audio.

With **Transcribed by this installation**, each participant can send up to 40 recordings an hour, and each study up to 1,500 a day. Cloudflare's terms say it does not train on the recordings, but they state no retention period.

With **On the participant’s computer**, the browser may first download a speech pack of about 60 MB. Chrome promises the audio stays on the computer. OpenInterviewer cannot check that promise.

Speech recognition can occasionally turn a noise into words. The participant's check before sending is the safeguard.

## Group studies into projects

On **My Studies**, you can group studies into projects:

- Select **New project** and give it a name. Select **+ Study** in a project to create a study in it.
- In a study's actions menu, select **Move to project…** or **Ungroup**.
- In a project's **···** menu, select **Rename**, **Export transcripts** or **Delete project**.

Projects only organize your list. Moving a study does not change its revision, settings, links or interviews. Deleting a project moves its studies to **Ungrouped** and deletes no study or interview.

## Limits on the AI requests you start

OpenInterviewer limits the AI requests researchers start, so that a mistake cannot run up a large bill. Each limit applies to your signed-in session and to the whole installation. Signing in again does not reset the installation's limit.

| Request | Per session | Per installation |
| --- | --- | --- |
| Preview greeting | 10 per 10 minutes | 200 per day |
| Preview turn | 60 per hour | 1,000 per day |
| Preview voice clip | 40 per hour | 300 per day |
| Preview analysis | 10 per hour | 100 per day |
| Aggregate analysis | 20 per hour | 100 per day |
| Explore question | 20 per hour | 100 per day |
| Follow-up study | 20 per hour | 100 per day |
| Run analysis | 100 per hour | 500 per day |

At a limit, you see "Too many AI requests from this workspace. Please wait before trying again." Nothing is sent to the provider, so nothing is charged. Each period starts at your first request and resets when it ends.

**Run analysis** counts only when it starts new work. Asking again while an analysis is already running does not count. Participants' interviews have their own limits and never count here.

## Load the sample study

On **My Studies**, select **Load Sample** to add a made-up study with made-up interviews. Use it to explore the study pages and aggregate analysis without collecting data. Loading it makes no AI request. Select **Clear Sample** to remove it. **Clear Sample** removes only the sample, not other studies.

To try a test version of your own study, select **Duplicate as test study** in its actions menu. This copies the settings only, not interviews, links or analyses.

## The interviewer's built-in instructions

This is the interviewer's built-in guidance on asking questions, as the AI receives it. The capital letters are part of the prompt. You can quote it in a methods appendix. Your **Interviewer Manner** instructions can override it.

```
QUESTION CRAFT:
- Ask ONE question per turn. Never stack two questions, and never offer either/or alternatives inside a question. (Exception: a profile field that has preset options may be asked as a closed question listing those options.)
- Keep each turn short: at most one brief sentence before the question, then the question in a single sentence.
- Ask open, non-leading questions. Do not suggest an answer, offer example answers, or embed your own interpretation in the question. Prefer "What was that like?" over "Was that frustrating?"
- Do not evaluate answers. No "great point", "interesting", "that makes sense". A brief acknowledgement ("Thank you.") is enough.
- Do not summarise or paraphrase what the participant said before the next question, except briefly to check your understanding at a natural transition. To anchor a follow-up, quote their own words exactly and briefly.
- Follow the participant's vocabulary. Use their terms for things, not yours.
- Use plain language. No jargon from the research question or topic areas unless the participant used it first.
- If the participant seems distressed or reluctant, say so plainly, remind them they may skip any question, and do not press.
- Do not ask for personal identifying information beyond the profile fields listed.
```
