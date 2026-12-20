import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import { readDraft, writeDraft } from '@/components/protocol/draftStore';
import type { ProtocolPort } from '@/components/protocol/store';
import type { Person, ProjectRole } from '@/lib/people/types';
import { extractStudyFraming } from '@/lib/protocol/slices';
import { INTERVIEWER_VOICE_SENTENCES, VOICE_SENTENCES } from '@/lib/protocol/startingTexts';
import type { StudyRevision } from '@/lib/protocol/types';
import {
  fallbackProviderCatalog,
  resetProviderCatalogCache,
  type ProviderCatalog,
} from '@/lib/providers/catalogTypes';
import { liveResearcherPorts } from '@/services/researcherRpc';
import { ANA, BEN, MEI, newProtocol, PROJECT_ID, STUDY_ID, sharedStudy, tabStorage, upgradedProtocol, upgradedRevision } from './fixtures';

const region = (name: string | RegExp) => screen.getByRole('region', { name });
const guideStage = () => region('1. Interview guide');
const stimulusStage = () => region('2. Prototype or stimulus');
const interviewerStage = () => region('3. Live AI interviewer');
const consentStage = () => region('4. Participant consent and ending');
const voiceStage = () => region('5. Voice and unfinished interviews');
const consent = () => region('Consent page');
const preview = () => within(consentStage()).getByRole('region', { name: 'What a participant reads' });
const versionHref = (version: number | null) => (version === null ? '/interview-protocol' : `/interview-protocol?version=${version}`);

const openStage = (title: string) => fireEvent.click(screen.getByRole('button', { name: `Change ${title}` }));
const closeStage = (title: string) =>
  fireEvent.keyDown(region(new RegExp(`^\\d+\\.\\s+${title}$`)), { key: 'Escape' });

/** The place as the shell renders it, with its frame, for one person in one tab. */
function open({
  who = ANA,
  role = 'owner',
  study = sharedStudy(),
  drafts = tabStorage(),
  viewing = null,
  start,
  refresh,
  loadCatalog,
}: {
  who?: Person;
  role?: ProjectRole;
  study?: ReturnType<typeof sharedStudy>;
  drafts?: Storage;
  viewing?: number | null;
  start?: StudyRevision;
  refresh?: () => void;
  loadCatalog?: () => Promise<ProviderCatalog | null>;
} = {}) {
  const utils = render(
    <ProtocolPlace
      frame={{
        studyId: STUDY_ID,
        studyName: 'Classroom AI, spring',
        project: { name: 'Teachers and AI', href: '/projects/p' },
        place: 'interview-protocol',
        heading: 'Interview protocol',
        role,
      }}
      projectId={PROJECT_ID}
      person={who}
      start={study.start(start)}
      refresh={refresh}
      port={study.portFor(who)}
      versionHref={versionHref}
      viewing={viewing}
      loadCatalog={loadCatalog}
      drafts={drafts}
    />,
  );
  return { study, drafts, ...utils };
}

/** Opens Stage 4 if settled, locates the direct inline consent block textarea matching `shown`, and types `words`. */
function rewriteConsentBlock(shown: RegExp, words: string) {
  const changeBtn = screen.queryByRole('button', { name: 'Change Participant consent and ending' });
  if (changeBtn) fireEvent.click(changeBtn);
  const boxes = within(consent()).getAllByRole('textbox', { name: /^Block text/ }) as HTMLTextAreaElement[];
  const target = boxes.find((box) => shown.test(box.value));
  if (!target) {
    throw new Error(`No consent block textarea matched ${String(shown)}`);
  }
  fireEvent.focus(target);
  fireEvent.change(target, { target: { value: words } });
}

function rewriteFirstQuestion(words: string) {
  const changeBtn = screen.queryByRole('button', { name: 'Change Interview guide' });
  if (changeBtn) fireEvent.click(changeBtn);
  const boxes = within(guideStage()).getAllByRole('textbox', { name: 'What to ask' }) as HTMLTextAreaElement[];
  const target = boxes.find((box) => /How did you first use AI in a lesson\?/.test(box.value)) ?? boxes[0];
  if (!target) {
    throw new Error('No question textarea found in Interview guide');
  }
  fireEvent.focus(target);
  fireEvent.change(target, { target: { value: words } });
}

/** The text under one label of a `Changes` pair: what that side says, with its marked words. */
const sideOf = (container: HTMLElement, label: string) => within(container).getByText(label).nextElementSibling as HTMLElement;

const unfold = (title: string) => fireEvent.click(within(region(title)).getByRole('button', { name: `Show ${title}` }));

afterEach(() => {
  resetProviderCatalogCache();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('the Interview protocol place', () => {
  it('starts Stage 1 open with a live Protocol preview when the guide is empty or unconfigured, and steps Continue synchronously across all 5 stages', () => {
    const emptyGuideProtocol = upgradedProtocol();
    emptyGuideProtocol.guide = [];
    emptyGuideProtocol.researchQuestion = 'How do secondary teachers verify AI lesson materials?';
    const study = sharedStudy([upgradedRevision(emptyGuideProtocol)]);

    open({ study });

    // Shared framing context + Overview link + standalone .md download action at head.
    expect(screen.getAllByText('How do secondary teachers verify AI lesson materials?').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('link', { name: 'Edit on Overview' }))
      .toHaveAttribute('href', `/studies/${STUDY_ID}`);
    const downloadLink = screen.getByRole('link', { name: 'Download protocol (.md)' });
    expect(downloadLink).toHaveAttribute('href', `/api/export/studies/${STUDY_ID}?format=interview-protocol`);
    expect(downloadLink).toHaveAttribute('download');

    // Stage 1 starts open with live Protocol preview; Stages 2–5 start settled; zero Done buttons anywhere (Law 7).
    expect(guideStage()).toHaveAttribute('data-stage', 'open');
    expect(stimulusStage()).toHaveAttribute('data-stage', 'settled');
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    expect(voiceStage()).toHaveAttribute('data-stage', 'settled');
    expect(screen.queryByRole('button', { name: /Done/ })).toBeNull();

    // 1-click "+ Add question" adds a question, focuses its textarea synchronously, and updates Protocol preview live.
    fireEvent.click(within(guideStage()).getByRole('button', { name: '+ Add question' }));
    const questionInput = within(guideStage()).getByRole('textbox', { name: 'What to ask' });
    expect(document.activeElement).toBe(questionInput);
    fireEvent.change(questionInput, {
      target: { value: 'Walk me through the last lesson where you checked an AI draft.' },
    });
    fireEvent.change(within(guideStage()).getByRole('textbox', { name: 'Probes' }), {
      target: { value: 'What made you pause?' },
    });

    const protocolPreview = within(guideStage()).getByRole('region', { name: 'Protocol preview' });
    expect(within(protocolPreview).getByText('Classroom AI, spring — interview protocol')).toBeInTheDocument();
    expect(within(protocolPreview).getByText('1. [Question] Walk me through the last lesson where you checked an AI draft.')).toBeInTheDocument();
    expect(within(protocolPreview).getByText('Probes: What made you pause?')).toBeInTheDocument();

    // Continue 1 -> 2 settles Stage 1 (showing Changed + quoting item count + first question!) and focuses Stage 2 heading synchronously.
    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Continue' }));
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(guideStage()).getByText('Changed')).toBeInTheDocument();
    expect(within(guideStage()).getByText(/1 item/)).toBeInTheDocument();
    expect(within(guideStage()).getByText(/Walk me through the last lesson where you checked an AI draft\./)).toBeInTheDocument();
    expect(stimulusStage()).toHaveAttribute('data-stage', 'open');
    expect(within(stimulusStage()).getByRole('heading', { level: 2, name: '2. Prototype or stimulus' })).toHaveFocus();

    // Continue 2 -> 3
    fireEvent.click(within(stimulusStage()).getByRole('button', { name: 'Continue' }));
    expect(stimulusStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(stimulusStage()).queryByText('Changed')).toBeNull();
    expect(interviewerStage()).toHaveAttribute('data-stage', 'open');
    expect(within(interviewerStage()).getByRole('heading', { level: 2, name: '3. Live AI interviewer' })).toHaveFocus();

    // Continue 3 -> 4
    fireEvent.click(within(interviewerStage()).getByRole('button', { name: 'Continue' }));
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    expect(within(consentStage()).getByRole('heading', { level: 2, name: '4. Participant consent and ending' })).toHaveFocus();

    // Continue 4 -> 5 (last stage has no Continue)
    fireEvent.click(within(consentStage()).getByRole('button', { name: 'Continue' }));
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    expect(voiceStage()).toHaveAttribute('data-stage', 'open');
    expect(within(voiceStage()).getByRole('heading', { level: 2, name: '5. Voice and unfinished interviews' })).toHaveFocus();
    expect(within(voiceStage()).queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('starts all 5 stages settled with crisp summaries for returning configured studies, keeps at most one stage open, and honors #hash deep-links (including #instructions)', () => {
    open();
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(guideStage()).getByText(/6 items/)).toBeInTheDocument();
    expect(within(guideStage()).getByText(/How did you first use AI in a lesson\?/)).toBeInTheDocument();

    expect(stimulusStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(stimulusStage()).getByText('None.')).toBeInTheDocument();

    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(interviewerStage()).getByText('gemini-3.8-flash')).toBeInTheDocument();
    expect(within(interviewerStage()).getByText('Thinking: Low')).toBeInTheDocument();
    expect(within(interviewerStage()).getByText(/3 instructions/)).toBeInTheDocument();
    expect(within(interviewerStage()).getByText(/participants type/)).toBeInTheDocument();

    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(consentStage()).getByText(/English and French/)).toBeInTheDocument();
    expect(within(consentStage()).getByText(/5 consent blocks/)).toBeInTheDocument();
    expect(within(consentStage()).getByText(/This study asks teachers how they use AI in lessons\./)).toBeInTheDocument();

    expect(voiceStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(voiceStage()).getByText(/participants type/)).toBeInTheDocument();
    expect(within(voiceStage()).getByText(/questions shown as text/)).toBeInTheDocument();
    expect(within(voiceStage()).getByText(/unfinished interviews discarded/)).toBeInTheDocument();

    // Zero version clutter on version 1, and zero analysis fields on Interview protocol.
    expect(screen.queryByRole('region', { name: 'Versions' })).toBeNull();
    expect(screen.queryByText('Codebook')).toBeNull();
    expect(screen.queryByText('Reading instructions')).toBeNull();

    // Opening Stage 1 then opening Stage 4 automatically settles Stage 1 (single open stage).
    openStage('Interview guide');
    expect(guideStage()).toHaveAttribute('data-stage', 'open');
    openStage('Participant consent and ending');
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    cleanup();

    // Initial #instructions hash opens Stage 3 directly, and hashchange to #voice settles Stage 3 and focuses Stage 5.
    window.history.replaceState(null, '', '/studies/study-classroom/interview-protocol#instructions');
    open();
    expect(interviewerStage()).toHaveAttribute('data-stage', 'open');
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');

    act(() => {
      window.history.replaceState(null, '', '/studies/study-classroom/interview-protocol#voice');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(voiceStage()).toHaveAttribute('data-stage', 'open');
    expect(within(voiceStage()).getByRole('heading', { level: 2, name: '5. Voice and unfinished interviews' })).toHaveFocus();
  });

  it('shows Changed on modified settled stages and auto-collapses the open stage on Save', async () => {
    open();
    rewriteFirstQuestion('How did AI first enter your lesson preparation?');
    expect(guideStage()).toHaveAttribute('data-stage', 'open');

    // Moving to Stage 3 settles Stage 1 with a visible Changed indicator while unmodified stages show no Changed label.
    openStage('Live AI interviewer');
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(guideStage()).getByText('Changed')).toBeInTheDocument();
    expect(within(stimulusStage()).queryByText('Changed')).toBeNull();
    expect(within(consentStage()).queryByText('Changed')).toBeNull();
    expect(within(voiceStage()).queryByText('Changed')).toBeNull();

    // Saving auto-collapses Stage 3 to settled, clears Changed on Stage 1, and focuses the Outcome synchronously.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    expect(screen.queryByText('Changed')).toBeNull();
    expect(document.activeElement).toHaveTextContent(/^Saved as version 2\./);
  });

  it('opens Stage 3 and focuses #interviewer-model or #interviewer-effort synchronously from settled summary shortcuts', () => {
    open();
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');

    // 1-click model coordinate shortcut opens Stage 3 and focuses #interviewer-model.
    fireEvent.click(within(interviewerStage()).getByRole('button', { name: 'Interviewer model: gemini-3.8-flash' }));
    expect(interviewerStage()).toHaveAttribute('data-stage', 'open');
    const modelSelect = within(interviewerStage()).getByLabelText('Interviewer model');
    expect(modelSelect).toHaveAttribute('id', 'interviewer-model');
    expect(document.activeElement).toBe(modelSelect);

    // Escape settles Stage 3 back to summary.
    closeStage('Live AI interviewer');
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');

    // 1-click thinking shortcut opens Stage 3 and focuses #interviewer-effort.
    fireEvent.click(within(interviewerStage()).getByRole('button', { name: 'Interviewer thinking: Low' }));
    expect(interviewerStage()).toHaveAttribute('data-stage', 'open');
    const effortSelect = within(interviewerStage()).getByLabelText('Thinking');
    expect(effortSelect).toHaveAttribute('id', 'interviewer-effort');
    expect(document.activeElement).toBe(effortSelect);
  });

  it('updates official thinking levels and live /models catalog capabilities in 1 click, keeping models.interview.effort and conversationReasoning in lockstep', async () => {
    const customCatalog = fallbackProviderCatalog();
    customCatalog.providers.claude = {
      provider: 'claude',
      label: 'Anthropic Claude',
      configured: true,
      live: true,
      models: [
        {
          id: 'claude-opus-4-7',
          label: 'Claude Opus 4.7',
          desc: 'Frontier live-discovered model',
          supportedEfforts: ['none', 'low', 'medium', 'high', 'max'],
          defaultEffort: 'medium',
          live: true,
        },
      ],
    };

    const initial = upgradedProtocol();
    initial.models.reading = { provider: 'openai', model: 'gpt-6-mini', effort: 'medium' };
    initial.models.crossCase = { provider: 'openai', model: 'gpt-6', effort: 'medium' };
    initial.models.explore = { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' };
    const study = sharedStudy([upgradedRevision(initial)]);

    open({ study, loadCatalog: async () => customCatalog });
    openStage('Live AI interviewer');

    const modelSelect = await within(interviewerStage()).findByLabelText('Interviewer model') as HTMLSelectElement;
    await waitFor(() => expect(within(modelSelect).getByRole('option', { name: 'Claude Opus 4.7' })).toBeInTheDocument());

    // Change Gemini effort to 'xhigh' in 1 click.
    const effortSelect = within(interviewerStage()).getByLabelText('Thinking') as HTMLSelectElement;
    fireEvent.change(effortSelect, { target: { value: 'xhigh' } });
    expect(effortSelect.value).toBe('xhigh');

    // Switch to live-discovered Claude Opus 4.7 (whose supportedEfforts omits 'xhigh' and has defaultEffort 'medium'):
    // effort coerces deterministically to 'medium' and updates Thinking options to ['none', 'low', 'medium', 'high', 'max'].
    fireEvent.change(modelSelect, { target: { value: 'claude\u0000claude-opus-4-7' } });
    expect(effortSelect.value).toBe('medium');
    const optionValues = Array.from(effortSelect.options).map((opt) => opt.value);
    expect(optionValues).toEqual(['none', 'low', 'medium', 'high', 'max']);

    // Pick 'max' thinking effort in 1 click and save.
    fireEvent.change(effortSelect, { target: { value: 'max' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    expect(within(interviewerStage()).getByText('claude-opus-4-7')).toBeInTheDocument();
    expect(within(interviewerStage()).getByText('Thinking: Max')).toBeInTheDocument();

    const saved = study.current().protocol;
    expect(saved.conversationReasoning).toBe('max');
    expect(saved.models).toEqual({
      interview: { provider: 'claude', model: 'claude-opus-4-7', effort: 'max' },
      reading: { provider: 'openai', model: 'gpt-6-mini', effort: 'medium' },
      crossCase: { provider: 'openai', model: 'gpt-6', effort: 'medium' },
      explore: { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' },
    });
  });

  it('inserts new questions, aspects, background fields, and pasted questions before trailing closing items, and inserts next question on Enter', async () => {
    const study = sharedStudy([upgradedRevision(newProtocol())]);
    open({ study });
    // Starting protocol has [opening, closing] -> Stage 1 starts open!
    expect(guideStage()).toHaveAttribute('data-stage', 'open');

    // 1. "+ Add question" inserts BEFORE the trailing closing item and focuses the new textarea directly.
    fireEvent.click(within(guideStage()).getByRole('button', { name: '+ Add question' }));
    const firstQuestion = within(guideStage()).getByRole('textbox', { name: 'What to ask' });
    expect(document.activeElement).toBe(firstQuestion);
    fireEvent.change(firstQuestion, { target: { value: 'First core question?' } });

    // 2. Pressing Enter (without Shift, not composing) inside a question inserts a new question right after it and focuses it!
    fireEvent.keyDown(firstQuestion, { key: 'Enter', shiftKey: true });
    expect(within(guideStage()).getAllByRole('textbox', { name: 'What to ask' })).toHaveLength(1);

    // Composing Enter (IME) does not insert a new question.
    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composingEnter, 'isComposing', { value: true });
    act(() => {
      firstQuestion.dispatchEvent(composingEnter);
    });
    expect(within(guideStage()).getAllByRole('textbox', { name: 'What to ask' })).toHaveLength(1);

    // Plain Enter inserts a second question right after the first and focuses it synchronously.
    fireEvent.keyDown(firstQuestion, { key: 'Enter' });
    const questionBoxes = within(guideStage()).getAllByRole('textbox', { name: 'What to ask' });
    expect(questionBoxes).toHaveLength(2);
    expect(document.activeElement).toBe(questionBoxes[1]);
    fireEvent.change(questionBoxes[1], { target: { value: 'Second core question?' } });

    // 3. "Aspect" and "Background field" and bulk paste ALSO insert before trailing closing, while "Opening" goes to opening head and "Closing" appends at end!
    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Aspect' }));
    const aspectInput = within(guideStage()).getByRole('textbox', { name: 'What to explore' });
    expect(document.activeElement).toBe(aspectInput);
    fireEvent.change(aspectInput, { target: { value: 'Peer verification habits' } });

    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Background field' }));
    const profileInput = within(guideStage()).getByRole('textbox', { name: 'What to find out' });
    expect(document.activeElement).toBe(profileInput);
    fireEvent.change(profileInput, { target: { value: 'Subject taught' } });

    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Paste your interview guide' }));
    fireEvent.change(within(guideStage()).getByRole('textbox', { name: 'Paste your interview guide' }), {
      target: { value: 'Pasted question before closing?' },
    });
    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Add to this section' }));

    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Opening' }));
    const openingBoxes = within(guideStage()).getAllByRole('textbox', { name: 'Opening' });
    expect(openingBoxes).toHaveLength(2);
    expect(document.activeElement).toBe(openingBoxes[1]);
    fireEvent.change(openingBoxes[1], { target: { value: 'Second opening warm-up.' } });

    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Closing' }));
    const closingBoxes = within(guideStage()).getAllByRole('textbox', { name: 'Closing' });
    expect(closingBoxes).toHaveLength(2);
    expect(document.activeElement).toBe(closingBoxes[1]);
    fireEvent.change(closingBoxes[1], { target: { value: 'Final thank-you wrap-up.' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();

    const savedGuide = study.current().protocol.guide;
    expect(savedGuide.map((item) => [item.kind, item.kind === 'profile' ? item.field.label : item.text])).toEqual([
      ['opening', 'Invite them to describe their own situation.'],
      ['opening', 'Second opening warm-up.'],
      ['question', 'First core question?'],
      ['question', 'Second core question?'],
      ['aspect', 'Peer verification habits'],
      ['profile', 'Subject taught'],
      ['question', 'Pasted question before closing?'],
      ['closing', 'Ask whether there is anything else they want to add.'],
      ['closing', 'Final thank-you wrap-up.'],
    ]);
  });

  it('supports 1-click "+ Add instruction", 1-click "+ Add clause", and 1-click "Add translation…" language select', async () => {
    const { study } = open();

    // 1. 1-click "+ Add instruction" in Stage 3 focuses the new instruction's Title input synchronously.
    openStage('Live AI interviewer');
    const instructionsRegion = within(interviewerStage()).getByRole('region', { name: 'Interviewer instructions' });
    const initialTitleCount = within(instructionsRegion).getAllByRole('textbox', { name: 'Title' }).length;
    fireEvent.click(within(instructionsRegion).getByRole('button', { name: '+ Add instruction' }));
    const titleInputs = within(instructionsRegion).getAllByRole('textbox', { name: 'Title' });
    expect(titleInputs).toHaveLength(initialTitleCount + 1);
    expect(document.activeElement).toBe(titleInputs.at(-1));
    fireEvent.change(titleInputs.at(-1)!, { target: { value: 'Concrete examples' } });
    const bodyInputs = within(instructionsRegion).getAllByRole('textbox', { name: 'Instruction' });
    fireEvent.change(bodyInputs.at(-1)!, { target: { value: 'Ask for one recent classroom example.' } });

    // 2. 1-click language addition in Stage 4 via <select id="language-to-add"> ("Add translation…") with zero separate button.
    openStage('Participant consent and ending');
    const languagesRegion = region('Languages');
    expect(within(languagesRegion).queryByRole('button', { name: /Add .*language/i })).toBeNull();
    const addLangSelect = within(languagesRegion).getByLabelText('Language to add') as HTMLSelectElement;
    expect(addLangSelect).toHaveAttribute('id', 'language-to-add');
    expect(addLangSelect.options[0]?.textContent).toBe('Add translation…');
    fireEvent.change(addLangSelect, { target: { value: 'es' } });
    expect(addLangSelect.value).toBe('');
    expect(within(languagesRegion).getByText('Spanish')).toBeInTheDocument();

    // Remove Spanish so we can save English + French cleanly after adding a consent clause.
    fireEvent.click(within(languagesRegion).getByRole('button', { name: 'Remove, Spanish' }));

    // 3. 1-click "+ Add clause" focuses the new consent block textarea immediately.
    const beforeClauses = within(consent()).getAllByRole('textbox', { name: 'Block text (English)' }).length;
    fireEvent.click(within(consent()).getByRole('button', { name: '+ Add clause' }));
    const enClauses = within(consent()).getAllByRole('textbox', { name: 'Block text (English)' });
    expect(enClauses).toHaveLength(beforeClauses + 1);
    expect(document.activeElement).toBe(enClauses.at(-1));
    fireEvent.change(enClauses.at(-1)!, { target: { value: 'Participation is voluntary.' } });

    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    const frClauses = within(consent()).getAllByRole('textbox', { name: 'Block text (French)' });
    fireEvent.change(frClauses.at(-1)!, { target: { value: 'La participation est volontaire.' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.instructions.at(-1)).toEqual({
      title: 'Concrete examples',
      text: 'Ask for one recent classroom example.',
    });
    expect(study.current().protocol.consent.blocks.at(-1)?.text).toMatchObject({
      en: 'Participation is voluntary.',
      fr: 'La participation est volontaire.',
    });
  });

  it('opens an upgraded 5.4 study’s consent and thank-you previews in English and French inside Stage 4', () => {
    open();
    openStage('Participant consent and ending');
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })[0])
      .toHaveValue('This study asks teachers how they use AI in lessons.\n\nYou may stop at any time.');
    expect(within(preview()).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(within(preview()).getByRole('heading', { name: 'Classroom AI, spring' })).toBeInTheDocument();

    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect((within(consent()).getAllByRole('textbox', { name: 'Block text (French)' })[0] as HTMLTextAreaElement).value)
      .toMatch(/Cette étude demande aux enseignants/);
    expect(within(preview()).getByText('Consentement à la recherche')).toBeInTheDocument();
    expect(within(preview()).getByText(/Vous pouvez arrêter à tout moment/)).toBeInTheDocument();
  });

  it('shows a missing translation as a gap in the preview, refuses the save, and reopens Stage 4 to focus the block on Show me', async () => {
    const { study } = open();
    openStage('Participant consent and ending');
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    rewriteConsentBlock(/Cette étude demande/, '');
    expect(within(preview()).getByText('No French text for this block (1)')).toBeInTheDocument();

    closeStage('Participant consent and ending');
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Add French text for 1 part, or stop offering French\./)).toBeInTheDocument();
    expect(study.saves).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement).toBe(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' })[0]);
  });

  it('opens a settled stage to focus the problem inside it, and focuses an already-mounted field immediately without arming deferred focus theft', async () => {
    const drafts = tabStorage();
    const draft = upgradedProtocol();
    draft.researcherContact = 'c'.repeat(500);
    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, draft, Date.UTC(2026, 10, 2));
    open({ drafts });
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    const contactInput = within(region('Thank-you page')).getByRole('textbox', { name: 'Contact' });
    expect(document.activeElement).toBe(contactInput);

    // Triggering Save -> Show me again while Contact is already mounted focuses Contact immediately without deferred focus theft.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(contactInput);

    const tryButton = screen.getByRole('button', { name: 'Try interview' });
    tryButton.focus();
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(document.activeElement).toBe(tryButton);
  });

  it('offers a setting’s consent sentence once in Stage 5, and never again after it is removed', () => {
    open();
    openStage('Voice and unfinished interviews');
    fireEvent.click(within(voiceStage()).getByRole('radio', { name: /Browser turns speech into text/ }));
    fireEvent.click(within(voiceStage()).getByRole('button', { name: 'Add this sentence to the consent page' }));
    expect(within(voiceStage()).getByText('Added as block 6.')).toBeInTheDocument();

    openStage('Participant consent and ending');
    const blocks = within(consent()).getAllByRole('textbox', { name: 'Block text (English)' });
    expect(blocks.at(-1)).toHaveValue(VOICE_SENTENCES.browser.en!);

    fireEvent.focus(blocks.at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: `Remove, consent block ${blocks.length}` }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })).toHaveLength(blocks.length - 1);

    openStage('Voice and unfinished interviews');
    expect(within(voiceStage()).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
  });

  it('offers the sentence for speech turned into text by the study’s AI provider', () => {
    open();
    openStage('Voice and unfinished interviews');
    fireEvent.click(within(voiceStage()).getByRole('radio', { name: /^Study’s AI provider/ }));
    expect(within(voiceStage()).getByText(VOICE_SENTENCES.provider.en!)).toBeInTheDocument();
    fireEvent.click(within(voiceStage()).getByRole('button', { name: 'Add this sentence to the consent page' }));
    expect(within(voiceStage()).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();

    openStage('Participant consent and ending');
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' }).at(-1))
      .toHaveValue(VOICE_SENTENCES.provider.en!);
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' }).at(-1))
      .toHaveValue(VOICE_SENTENCES.provider.fr!);
  });

  it('hides “Study’s AI provider” voice option when the interviewer is Claude or OpenRouter, unless already selected', () => {
    open();
    openStage('Voice and unfinished interviews');
    const voiceLabel = /^Study’s AI provider/;
    expect(within(voiceStage()).getByRole('radio', { name: voiceLabel })).toBeInTheDocument();

    openStage('Live AI interviewer');
    fireEvent.change(within(interviewerStage()).getByLabelText('Interviewer model'), {
      target: { value: 'claude\u0000claude-sonnet-5-5' },
    });

    openStage('Voice and unfinished interviews');
    expect(within(voiceStage()).queryByRole('radio', { name: voiceLabel })).toBeNull();

    // If a study already has voice: 'provider' when switched to Claude, the active choice stays visible.
    openStage('Live AI interviewer');
    fireEvent.change(within(interviewerStage()).getByLabelText('Interviewer model'), {
      target: { value: 'gemini\u0000gemini-3.8-flash' },
    });
    openStage('Voice and unfinished interviews');
    fireEvent.click(within(voiceStage()).getByRole('radio', { name: voiceLabel }));
    openStage('Live AI interviewer');
    fireEvent.change(within(interviewerStage()).getByLabelText('Interviewer model'), {
      target: { value: 'claude\u0000claude-sonnet-5-5' },
    });
    openStage('Voice and unfinished interviews');
    expect(within(voiceStage()).getByRole('radio', { name: voiceLabel })).toBeChecked();
  });

  it('has the interviewer’s questions spoken, offers the voice service’s sentence only for a voice service, and saves the choice', async () => {
    const { study } = open();
    openStage('Voice and unfinished interviews');
    const spoken = within(voiceStage()).getByRole('group', { name: 'Spoken interviewer questions' });
    expect(within(spoken).getByRole('radio', { name: /^Off\b.*Text only/ })).toBeChecked();

    // The browser's own voice sends nothing anywhere: no sentence to add.
    fireEvent.click(within(spoken).getByRole('radio', { name: /^Participant’s browser\b.*Spoken aloud/ }));
    expect(within(voiceStage()).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();

    // Off again is the version as it was saved, not a change: sticky ActionBar hides.
    fireEvent.click(within(spoken).getByRole('radio', { name: /^Off\b.*Text only/ }));
    expect(document.querySelector('[data-action-bar]')).toBeNull();

    fireEvent.click(within(spoken).getByRole('radio', { name: /^AI voice service\b.*Questions spoken aloud/ }));
    expect(within(voiceStage()).getByText(INTERVIEWER_VOICE_SENTENCES.provider.en!)).toBeInTheDocument();
    fireEvent.click(within(voiceStage()).getByRole('button', { name: 'Add this sentence to the consent page' }));
    expect(within(voiceStage()).getByText('Added as block 6.')).toBeInTheDocument();

    openStage('Participant consent and ending');
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' }).at(-1))
      .toHaveValue(INTERVIEWER_VOICE_SENTENCES.provider.fr!);

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.interviewerVoice).toBe('provider');
    cleanup();

    // Someone who can only read sees all stages open as words with zero radios, selects, or edit buttons (Law 6).
    open({ who: MEI, role: 'read', study });
    expect(within(voiceStage()).getByText('AI voice service · Questions spoken aloud')).toBeInTheDocument();
    expect(within(voiceStage()).queryAllByRole('radio')).toHaveLength(0);
    expect(within(interviewerStage()).queryAllByRole('combobox')).toHaveLength(0);
  });

  it('configures ONLY models.interview in Stage 3 in 1 selection without touching reading, crossCase, or explore models', async () => {
    const initial = upgradedProtocol();
    initial.models.reading = { provider: 'openai', model: 'gpt-6-mini' };
    initial.models.crossCase = { provider: 'openai', model: 'gpt-6' };
    initial.models.explore = { provider: 'gemini', model: 'gemini-4-neon' };
    const study = sharedStudy([upgradedRevision(initial)]);

    open({ study });
    expect(within(interviewerStage()).getByText('gemini-3.8-flash')).toBeInTheDocument();

    openStage('Live AI interviewer');
    const modelSelect = within(interviewerStage()).getByLabelText('Interviewer model') as HTMLSelectElement;
    expect(modelSelect.value).toBe('gemini\u0000gemini-3.8-flash');
    expect(within(interviewerStage()).getByText('gemini-3.8-flash')).toBeInTheDocument();
    expect(within(interviewerStage()).queryByText(/Choose a model for each part/)).toBeNull();
    expect(within(interviewerStage()).queryByText(/Comparing interviews uses/)).toBeNull();

    fireEvent.change(modelSelect, { target: { value: 'claude\u0000claude-sonnet-5-5' } });
    expect(within(interviewerStage()).getByText('claude-sonnet-5-5')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.models).toEqual({
      interview: { provider: 'claude', model: 'claude-sonnet-5-5', effort: 'low' },
      reading: { provider: 'openai', model: 'gpt-6-mini', effort: 'medium' },
      crossCase: { provider: 'openai', model: 'gpt-6', effort: 'medium' },
      explore: { provider: 'gemini', model: 'gemini-4-neon', effort: 'medium' },
    });
  });

  it('“Try interview” runs a practice interview on the unsaved draft and returns focus to whichever trigger opened it', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      bodies.push({ url, ...JSON.parse(init.body as string) });
      return Response.json({ reply: { text: 'Tell me about the first lesson.', covered: [], revisit: [], profile: [], concludes: false } });
    }));
    open();
    rewriteConsentBlock(/This study asks teachers/, 'A draft sentence nobody has saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Try interview' }));

    expect(screen.getByText(/This is a practice interview\. It uses the study’s model and won’t appear in Interviews\./)).toBeInTheDocument();
    const page = screen.getByRole('region', { name: 'What a participant sees' });
    expect(page).toHaveAttribute('data-theme', 'paper');
    expect(within(page).getByText('A draft sentence nobody has saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'I consent — begin the interview' }));

    expect(await screen.findByText('Tell me about the first lesson.')).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toBe(`/api/studies/${STUDY_ID}/try`);
    expect(bodies[0]).toMatchObject({ language: 'en', turns: [] });
    expect((bodies[0].protocol as { consent: { blocks: { text: { en: string } }[] } }).consent.blocks[0].text.en)
      .toBe('A draft sentence nobody has saved.');

    fireEvent.click(screen.getByRole('button', { name: 'Back to the protocol' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try interview' }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })[0])
      .toHaveValue('A draft sentence nobody has saved.');

    // Opening Try interview from Stage 3's inline button returns focus to Stage 3's inline button on Back.
    openStage('Live AI interviewer');
    const inlineTry = within(interviewerStage()).getByRole('button', { name: 'Try interview' });
    fireEvent.click(inlineTry);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to the protocol' }));
    expect(document.activeElement).toBe(within(interviewerStage()).getByRole('button', { name: 'Try interview' }));
  });

  it('saves via port.saveInterviewProtocol without conflicting against concurrent framing or codebook edits on the server', async () => {
    const study = sharedStudy();
    const start = study.current();

    // Ana opens Interview protocol at version 1 and edits a guide question.
    open({ study, start });
    rewriteFirstQuestion('How did AI first enter your lesson planning?');

    // Meanwhile Ben updates study framing on Overview (version 2) AND adds a code in Analysis (version 3).
    await study.portFor(BEN).saveStudyFraming({
      studyId: STUDY_ID,
      base: extractStudyFraming(start.protocol),
      framing: {
        ...extractStudyFraming(start.protocol),
        researchQuestion: 'How do teachers verify AI drafts with colleagues?',
      },
      idempotencyKey: 'ben-framing-v2',
    });
    const afterFraming = study.current();
    await study.portFor(BEN).saveRevision({
      studyId: STUDY_ID,
      expectedRevision: afterFraming.revision,
      protocol: {
        ...afterFraming.protocol,
        reading: {
          ...afterFraming.protocol.reading,
          codebook: [{ id: 'code-peer', label: 'Peer check', addedBy: BEN.id }],
        },
      },
      idempotencyKey: 'ben-codebook-v3',
    });
    expect(study.current().revision).toBe(3);

    // Ana clicks Save: slice-CAS succeeds as version 4 with ZERO stale conflict, preserving Ben's framing and codebook!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 4\./)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /saved version/ })).toBeNull();

    const v4 = study.current().protocol;
    expect(v4.researchQuestion).toBe('How do teachers verify AI drafts with colleagues?');
    expect(v4.reading.codebook).toEqual([{ id: 'code-peer', label: 'Peer check', addedBy: BEN.id }]);
    expect(v4.guide.find((item) => item.kind === 'question')).toMatchObject({
      text: 'How did AI first enter your lesson planning?',
    });
    // Framing context at top of Interview protocol also reflects the server's updated research question!
    expect(screen.getAllByText('How do teachers verify AI drafts with colleagues?').length).toBeGreaterThanOrEqual(1);
  });

  it('when someone else saved a conflicting interview protocol first, says who, shows both texts where they differ, and saves the draft as the next version', async () => {
    const study = sharedStudy();
    const start = study.current();

    const ana = open({ study, start });
    rewriteConsentBlock(/This study asks teachers/, 'Ana’s first block.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved as version 2. Anyone opening the participant link now will see this version.')).toBeInTheDocument();
    ana.unmount();

    open({ study, start, who: BEN, role: 'write' });
    rewriteFirstQuestion('When did AI first come into your lessons?');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const stale = await screen.findByRole('region', { name: 'Ana Silva saved version 2 while you were editing; your draft is still here.' });
    expect(screen.getByText('Your draft started from version 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    const consentDifference = within(stale).getByText('Consent page (English)').parentElement!;
    const theirs = sideOf(consentDifference, 'Saved version (2), block 1');
    expect(theirs).toHaveTextContent(/^removed: Ana’s first block\.$/);
    expect(theirs).toHaveAttribute('lang', 'en');
    expect(sideOf(consentDifference, 'Your draft, block 1')).toHaveTextContent(/added: This study asks teachers how they use AI in lessons\./);
    const guideDifference = within(stale).getByText('Interview guide').parentElement!;
    const question = sideOf(guideDifference, 'Your draft, item 3');
    expect(question).toHaveTextContent('Question: added: When did AI added: first come into your lessons?');
    expect(sideOf(guideDifference, 'Saved version (2), item 3')).toHaveTextContent('Question: removed: How did removed: you first use AI removed: in a lesson?');

    fireEvent.click(within(stale).getByRole('button', { name: 'Save my draft as the next version' }));
    expect(await screen.findByText('Saved as version 3. Anyone opening the participant link now will see this version.')).toBeInTheDocument();
    expect(study.saves.map((save) => [save.by, save.expectedRevision])).toEqual([[ANA.id, 1], [BEN.id, 2]]);
    expect(study.current().protocol.consent.blocks[0].text.en).toBe('This study asks teachers how they use AI in lessons.\n\nYou may stop at any time.');
  });

  it('keeps a separate interview-protocol draft in each of two tabs without colliding with analysis-protocol storage keys', async () => {
    const study = sharedStudy();
    const start = study.current();
    const tabA = tabStorage();
    const tabB = tabStorage();
    // Seed an analysis-protocol draft key in tabB to verify namespace isolation.
    tabB.setItem(`oi:analysis-protocol:${ANA.id}:${STUDY_ID}:1`, JSON.stringify({ protocol: { bogus: true }, at: 1 }));

    const a = open({ study, start, drafts: tabA });
    rewriteConsentBlock(/This study asks teachers/, 'Written in tab A.');
    expect(tabA.getItem(`oi:interview-protocol:${ANA.id}:${STUDY_ID}:1`)).not.toBeNull();
    a.unmount();

    const b = open({ study, start, drafts: tabB });
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    rewriteFirstQuestion('Written in tab B.');
    expect(tabB.getItem(`oi:analysis-protocol:${ANA.id}:${STUDY_ID}:1`)).not.toBeNull();
    b.unmount();

    // Tab A comes back to its own draft and saves it.
    const a2 = open({ study, start, drafts: tabA });
    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    openStage('Interview guide');
    expect(within(guideStage()).getAllByRole('textbox', { name: 'What to ask' }).some((b) => (b as HTMLTextAreaElement).value === 'Written in tab B.')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    a2.unmount();

    // Tab B still has only its own draft, from version 1.
    open({ study, start, drafts: tabB });
    openStage('Interview guide');
    expect(within(guideStage()).getAllByRole('textbox', { name: 'What to ask' })[0]).toHaveValue('Written in tab B.');
    openStage('Participant consent and ending');
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })[0]).not.toHaveValue('Written in tab A.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', { name: 'You saved version 2 in another tab while you were editing here; this draft is still here.' });
    expect(sideOf(within(stale).getByText('Consent page (English)').parentElement!, 'Saved version (2), block 1'))
      .toHaveTextContent('removed: Written in removed: tab A.');
  });

  it('restores only this person’s interview-protocol draft from this starting version, and only for someone who can edit', () => {
    const draft = upgradedProtocol();
    draft.researcherContact = 'draft.contact@uni.edu';
    const at = Date.UTC(2026, 10, 2, 14, 2);
    const drafts = tabStorage();
    writeDraft(drafts, { personId: BEN.id, studyId: STUDY_ID, startingVersion: 1 }, draft, at);
    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 0 }, draft, at);

    open({ drafts });
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    cleanup();

    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, draft, at);
    open({ drafts, role: 'read' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    cleanup();

    open({ drafts });
    expect(screen.getByText(/Restored your unsaved changes from/)).toBeInTheDocument();
    openStage('Participant consent and ending');
    expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('draft.contact@uni.edu');
  });

  it('shows a person who can only read all 5 stages open as plain text, with Download protocol (.md) and zero edit controls (Law 6)', () => {
    open({ who: MEI, role: 'read' });
    expect(screen.getByText('You can read this project')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download protocol (.md)' }))
      .toHaveAttribute('href', `/api/export/studies/${STUDY_ID}?format=interview-protocol`);
    expect(screen.queryByRole('link', { name: /Edit on Overview|Add on Overview/ })).toBeNull();
    expect(within(within(consent()).getByRole('list')).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    const buttons = screen.queryAllByRole('button').map((button) => button.textContent ?? '');
    expect(buttons.filter((label) => !/what a participant reads/.test(label))).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('hides Versions on version 1, shows Versions folded at the foot once > 1 version exists, and opens an earlier version cleanly', async () => {
    const study = sharedStudy([upgradedRevision()], { 1: { interviews: 4, inProgress: 0 }, 2: { interviews: 1, inProgress: 2 } });
    const start = study.current();
    const ana = open({ study, start });
    expect(screen.queryByRole('region', { name: 'Versions' })).toBeNull();

    rewriteConsentBlock(/This study asks teachers/, 'Ana’s second version.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Saved as version 2\./);

    unfold('Versions');
    const list = await within(region('Versions')).findByRole('list', { name: 'Versions of this protocol' });
    await waitFor(() => expect(within(list).getAllByRole('link')[0]).toHaveTextContent(/saved by Ana Silva/));
    const rows = within(list).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/interview-protocol', '/interview-protocol?version=1']);
    expect(rows[0]).toHaveTextContent(/Version 2.*current.*saved by Ana Silva.*1 interview.*2 in progress/);
    expect(rows[1]).toHaveTextContent(/Version 1.*written by the upgrade to 6\.0.*4 interviews/);
    ana.unmount();

    open({ study, who: BEN, role: 'write', viewing: 1 });
    expect(await screen.findByText('The current version is 2. An earlier version stays as it was saved and cannot be changed.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download protocol (.md)' }))
      .toHaveAttribute('href', `/api/export/studies/${STUDY_ID}?format=interview-protocol&version=1`);
    expect(within(within(consent()).getByRole('list')).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to the current version' })).toHaveAttribute('href', '/interview-protocol');
  });

  it('names a person who has not chosen a name yet by their address, from the reply alone', async () => {
    const noName: Person = { ...BEN, name: null };
    const study = sharedStudy([upgradedRevision()], undefined, [ANA, noName]);
    const ben = open({ study, who: noName, role: 'write' });
    rewriteFirstQuestion('Ben’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    // Live sheet omits a top VersionLine under h1; version attribution lives in the folded Versions footer.
    expect(screen.queryByText(/Version 2 · saved by/)).toBeNull();
    unfold('Versions');
    expect(await within(region('Versions')).findByText(/saved by b\.okafor@uni\.edu/)).toBeInTheDocument();
    ben.unmount();

    open({ study, start: upgradedRevision() });
    rewriteFirstQuestion('Ana’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('region', { name: 'b.okafor@uni.edu saved version 2 while you were editing; your draft is still here.' })).toBeInTheDocument();
  });

  it('asks the shell to refresh its frame after a save, and not after a refused one', async () => {
    const refresh = vi.fn();
    open({ refresh });
    openStage('Participant consent and ending');
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    rewriteConsentBlock(/Cette étude demande/, '');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Add French text for 1 part/);
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.change(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' })[0], { target: { value: 'Une phrase.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Saved as version 2\./);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('after a save, and after “Use saved version”, settles open stages and puts focus on the sentence that says what happened', async () => {
    const study = sharedStudy();
    const start = study.current();
    const ana = open({ study, start });
    rewriteConsentBlock(/This study asks teachers/, 'Ana’s first block.');
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(document.activeElement).toHaveTextContent(
      'Saved as version 2. Anyone opening the participant link now will see this version.',
    ));
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    expect(document.activeElement?.closest('[role="status"], [aria-live]')).toBeNull();
    ana.unmount();

    open({ study, start, who: BEN, role: 'write' });
    rewriteFirstQuestion('Ben’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', { name: /^Ana Silva saved version 2/ });
    fireEvent.click(within(stale).getByRole('button', { name: 'Use saved version' }));
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Showing version 2 as it was saved. Your draft was discarded.'));
    expect(guideStage()).toHaveAttribute('data-stage', 'settled');
    openStage('Participant consent and ending');
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })[0]).toHaveValue('Ana’s first block.');
  });

  it('says so in place when a version cannot be found', async () => {
    open({ viewing: 7 });
    expect(await screen.findByText('There is no version 7 of this study.')).toBeInTheDocument();
    await act(async () => {});
  });

  it('adds an aspect in 1 click, switches a focused question to an aspect inline, and saves both', async () => {
    const { study } = open();
    openStage('Interview guide');

    fireEvent.click(within(guideStage()).getByRole('button', { name: 'Aspect' }));
    const addedAspect = within(guideStage()).getByRole('textbox', { name: 'What to explore' });
    expect(document.activeElement).toBe(addedAspect);
    fireEvent.change(addedAspect, {
      target: { value: 'How teachers decide what to check by hand' },
    });

    const firstQuestion = within(guideStage()).getAllByRole('textbox', { name: 'What to ask' })[0];
    fireEvent.focus(firstQuestion);
    fireEvent.click(within(guideStage()).getByRole('radio', { name: 'Aspect' }));
    const aspectBoxes = within(guideStage()).getAllByRole('textbox', { name: 'What to explore' });
    expect(aspectBoxes[0]).toHaveValue('How did you first use AI in a lesson?');
    expect(aspectBoxes[1]).toHaveValue('How teachers decide what to check by hand');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    const aspects = study.current().protocol.guide.filter((item) => item.kind === 'aspect');
    expect(aspects.map((item) => item.kind === 'aspect' && item.text)).toEqual([
      'How did you first use AI in a lesson?',
      'How teachers decide what to check by hand',
    ]);
  });

  it('omits ActionBar at rest on saved studies, keeps Download + Try interview in StudyFrame actions, and supports unsaved new-study mode', () => {
    const saved = open();
    expect(document.querySelector('[data-action-bar]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download protocol (.md)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try interview' })).toBeInTheDocument();
    saved.unmount();

    const study = sharedStudy([]);
    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'New study',
          role: 'owner',
          unsaved: true,
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={{ status: 'new', protocol: newProtocol() }}
        port={study.portFor(ANA)}
        versionHref={versionHref}
        drafts={tabStorage()}
      />,
    );
    const bar = document.querySelector('[data-action-bar]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(screen.getAllByText('Not saved yet')).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Download protocol (.md)' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Try interview' })).toBeInTheDocument();
    // Unconfigured startingProtocol guide opens Stage 1 immediately!
    expect(guideStage()).toHaveAttribute('data-stage', 'open');
    // Single-language new study does not open a dead language editor.
    openStage('Participant consent and ending');
    const languagesList = within(region('Languages')).getByRole('list', { name: 'Languages' });
    expect(within(languagesList).queryAllByRole('button')).toHaveLength(0);
    expect(within(languagesList).getByText('English')).toBeInTheDocument();
  });

  it('renders Consent Page label and Accept button directly side-by-side without EditRow Done buttons and focuses them deterministically on “Show me”', async () => {
    open();
    openStage('Participant consent and ending');
    const labelInput = within(consent()).getByRole('textbox', { name: 'Page label' });
    const acceptInput = within(consent()).getByRole('textbox', { name: 'Accept button' });
    expect(labelInput).toHaveAttribute('id', 'consent-label');
    expect(acceptInput).toHaveAttribute('id', 'consent-accept');

    // Clear French Page label, switch back to English, settle Stage 4, then verify "Show me" reopens Stage 4 in French and focuses #consent-label.
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    fireEvent.change(within(consent()).getByRole('textbox', { name: 'Page label' }), { target: { value: '' } });

    fireEvent.click(within(consent()).getByRole('radio', { name: 'English' }));
    closeStage('Participant consent and ending');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Add French text for 1 part/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Page label' }));

    // Clicking Save again while #consent-label is already mounted still focuses #consent-label immediately on "Show me".
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Add French text for 1 part/);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Page label' }));
  });

  it('moves focus to Undo when removing the second language leaves a single uneditable language row', () => {
    open();
    openStage('Participant consent and ending');
    const languagesRegion = region('Languages');
    const languagesList = within(languagesRegion).getByRole('list', { name: 'Languages' });

    fireEvent.click(within(languagesList).getByRole('button', { name: 'Remove, French' }));

    const undo = within(languagesRegion).getByRole('button', { name: 'Undo' });
    expect(within(languagesList).queryAllByRole('button')).toHaveLength(0);
    expect(document.activeElement).toBe(undo);
  });

  it('preserves edits typed while saveInterviewProtocol is in flight, keeps the stage open without stealing focus, and auto-collapses once post-flight edits are saved', async () => {
    const study = sharedStudy();
    const drafts = tabStorage();
    const basePort = study.portFor(ANA);
    let releaseFirstSave: (() => void) | null = null;
    let saveCalls = 0;

    const port: ProtocolPort = {
      ...basePort,
      async saveInterviewProtocol(input) {
        saveCalls += 1;
        if (saveCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstSave = resolve;
          });
        }
        return basePort.saveInterviewProtocol(input);
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study.start()}
        port={port}
        versionHref={versionHref}
        drafts={drafts}
      />,
    );

    openStage('Participant consent and ending');
    const contactInput = screen.getByRole('textbox', { name: 'Contact' });
    fireEvent.change(contactInput, { target: { value: 'v2@uni.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(releaseFirstSave).not.toBeNull());

    // Type further edits while version 2 save is still in flight.
    contactInput.focus();
    fireEvent.change(contactInput, { target: { value: 'v3@uni.edu' } });
    expect(document.activeElement).toBe(contactInput);

    // Resolve version 2 save: because draftEditSeq advanced, Stage 4 stays open with focus intact!
    await act(async () => {
      releaseFirstSave!();
    });

    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    expect(within(region('Versions')).getByText('2 versions.')).toBeInTheDocument();
    expect(contactInput).toHaveValue('v3@uni.edu');
    expect(document.activeElement).toBe(contactInput);
    expect(screen.queryByText(/^Saved as version 2\./)).toBeNull();
    const bar = document.querySelector('[data-action-bar]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(within(bar).getByText(/Unsaved changes/)).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Save' })).not.toBeDisabled();
    expect(within(bar).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })).toBeNull();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 })?.protocol.researcherContact)
      .toBe('v3@uni.edu');

    // Saving again sends v2's slice as base, commits version 3, and auto-collapses Stage 4!
    fireEvent.click(within(bar).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    expect(saveCalls).toBe(2);
    expect(study.current().revision).toBe(3);
    expect(study.current().protocol.researcherContact).toBe('v3@uni.edu');
  });

  it('switches to the offending language synchronously on “Show me” for localized too-long errors in thank-you, consent label, accept button, and consent block', async () => {
    const thankYou = () => region('Thank-you page');

    // 1. Thank-you text too long in French while Stage 4 is settled and viewing English.
    const tyDraft = upgradedProtocol();
    tyDraft.thankYou.fr = 'a'.repeat(4001);
    const tyDrafts = tabStorage();
    writeDraft(tyDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, tyDraft, Date.UTC(2026, 10, 2));
    const ty = open({ drafts: tyDrafts });
    expect(consentStage()).toHaveAttribute('data-stage', 'settled');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(consentStage()).toHaveAttribute('data-stage', 'open');
    expect(within(thankYou()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(thankYou()).getByRole('textbox', { name: 'Thank-you text (French)' }));
    ty.unmount();

    // 2. Consent label too long in French while Stage 4 is settled.
    const labelDraft = upgradedProtocol();
    labelDraft.consent.label.fr = 'b'.repeat(201);
    const labelDrafts = tabStorage();
    writeDraft(labelDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, labelDraft, Date.UTC(2026, 10, 2));
    const lbl = open({ drafts: labelDrafts });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    const labelInput = within(consent()).getByRole('textbox', { name: 'Page label' });
    expect(labelInput).toHaveValue('b'.repeat(201));
    expect(document.activeElement).toBe(labelInput);
    lbl.unmount();

    // 3. Consent accept button too long in French while Stage 4 is settled.
    const acceptDraft = upgradedProtocol();
    acceptDraft.consent.acceptLabel.fr = 'c'.repeat(201);
    const acceptDrafts = tabStorage();
    writeDraft(acceptDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, acceptDraft, Date.UTC(2026, 10, 2));
    const acc = open({ drafts: acceptDrafts });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    const acceptInput = within(consent()).getByRole('textbox', { name: 'Accept button' });
    expect(acceptInput).toHaveValue('c'.repeat(201));
    expect(document.activeElement).toBe(acceptInput);
    acc.unmount();

    // 4. Consent block too long in French (both when settled and when already open in English).
    const blockDraft = upgradedProtocol();
    blockDraft.consent.blocks[0].text.fr = 'd'.repeat(20001);
    const blockDrafts = tabStorage();
    writeDraft(blockDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, blockDraft, Date.UTC(2026, 10, 2));
    open({ drafts: blockDrafts });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' })[0]);

    // Switch back to English while Stage 4 remains open, click Save -> Show me: switches back to French and focuses block 0.
    fireEvent.click(within(consent()).getByRole('radio', { name: 'English' }));
    expect(within(consent()).getAllByRole('textbox', { name: 'Block text (English)' })[0]).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(consent()).getAllByRole('textbox', { name: 'Block text (French)' })[0]);
  });

  it('clears the restored notice on save, disables Use saved version while saving, and prevents overlapping retry/check calls', async () => {
    // 1. Restored notice clears when saving starts so Discard cannot race an in-flight save.
    const study1 = sharedStudy();
    const drafts1 = tabStorage();
    const restoredDraft = upgradedProtocol();
    restoredDraft.researcherContact = 'restored@uni.edu';
    writeDraft(drafts1, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, restoredDraft, Date.UTC(2026, 10, 2));

    let releaseSave1: (() => void) | null = null;
    const basePort1 = study1.portFor(ANA);
    const port1: ProtocolPort = {
      ...basePort1,
      async saveInterviewProtocol(input) {
        await new Promise<void>((resolve) => {
          releaseSave1 = resolve;
        });
        return basePort1.saveInterviewProtocol(input);
      },
    };

    const first = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study1.start()}
        port={port1}
        versionHref={versionHref}
        drafts={drafts1}
      />,
    );

    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(releaseSave1).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Discard them' })).toBeNull();
    await act(async () => {
      releaseSave1!();
    });
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    first.unmount();

    // 2. Stale conflict: Use saved version is disabled while Save my draft is in flight.
    const study2 = sharedStudy();
    const start2 = study2.current();
    await study2.portFor(BEN).saveRevision({
      studyId: STUDY_ID,
      expectedRevision: 1,
      protocol: { ...start2.protocol, researcherContact: 'ben@uni.edu' },
      idempotencyKey: 'ben-v2',
    });

    let saveCalls2 = 0;
    let releaseSave2: (() => void) | null = null;
    const basePort2 = study2.portFor(ANA);
    const port2: ProtocolPort = {
      ...basePort2,
      async saveInterviewProtocol(input) {
        saveCalls2 += 1;
        if (saveCalls2 === 2) {
          await new Promise<void>((resolve) => {
            releaseSave2 = resolve;
          });
        }
        return basePort2.saveInterviewProtocol(input);
      },
    };

    const second = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study2.start(start2)}
        port={port2}
        versionHref={versionHref}
        drafts={tabStorage()}
      />,
    );

    openStage('Participant consent and ending');
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact' }), { target: { value: 'ana.updated@uni.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', { name: /^Ben Okafor saved version 2/ });
    fireEvent.click(within(stale).getByRole('button', { name: 'Save my draft as the next version' }));
    await waitFor(() => expect(releaseSave2).not.toBeNull());

    const useSavedBtn = within(stale).getByRole('button', { name: 'Use saved version' });
    expect(useSavedBtn).toBeDisabled();
    fireEvent.click(useSavedBtn);
    await act(async () => {
      releaseSave2!();
    });
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(study2.current().protocol.researcherContact).toBe('ana.updated@uni.edu');
    second.unmount();

    // 3. Overlapping Try again clicks while a save retry is in flight only issue one saveInterviewProtocol call.
    const study3 = sharedStudy();
    let saveCalls3 = 0;
    let releaseRetry: (() => void) | null = null;
    const basePort3 = study3.portFor(ANA);
    const port3: ProtocolPort = {
      ...basePort3,
      async saveInterviewProtocol(input) {
        saveCalls3 += 1;
        if (saveCalls3 === 1) return { status: 'unavailable' };
        await new Promise<void>((resolve) => {
          releaseRetry = resolve;
        });
        return basePort3.saveInterviewProtocol(input);
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study3.start()}
        port={port3}
        versionHref={versionHref}
        drafts={tabStorage()}
      />,
    );

    openStage('Participant consent and ending');
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact' }), { target: { value: 'retry@uni.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That didn’t go through. Nothing was saved.')).toBeInTheDocument();

    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(tryAgain);
    await waitFor(() => expect(releaseRetry).not.toBeNull());
    fireEvent.click(tryAgain);
    expect(saveCalls3).toBe(2);

    await act(async () => {
      releaseRetry!();
    });
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(saveCalls3).toBe(2);
  });

  it('confirms an ambiguous saveInterviewProtocol via Check against the attempted slice while preserving edits typed afterwards', async () => {
    const study = sharedStudy();
    const drafts = tabStorage();
    const basePort = study.portFor(ANA);
    let firstSave = true;

    const port: ProtocolPort = {
      ...basePort,
      async saveInterviewProtocol(input) {
        const reply = await basePort.saveInterviewProtocol(input);
        if (firstSave) {
          firstSave = false;
          // Server committed version 2, AND Ben concurrently updated study framing (version 3), while reply was lost!
          const v2 = study.current().protocol;
          await study.portFor(BEN).saveStudyFraming({
            studyId: STUDY_ID,
            base: extractStudyFraming(v2),
            framing: { ...extractStudyFraming(v2), researchQuestion: 'Updated RQ on v3' },
            idempotencyKey: 'ben-rq-v3',
          });
          return { status: 'ambiguous' };
        }
        return reply;
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study.start()}
        port={port}
        versionHref={versionHref}
        drafts={drafts}
      />,
    );

    openStage('Participant consent and ending');
    const contactInput = screen.getByRole('textbox', { name: 'Contact' });
    fireEvent.change(contactInput, { target: { value: 'ambiguous-v2@uni.edu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t confirm whether that was saved.')).toBeInTheDocument();

    // Researcher types further edits before clicking Check.
    fireEvent.change(contactInput, { target: { value: 'followup-v4@uni.edu' } });

    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    // Check recognizes the server's interview slice matched our attempted slice (even at version 3!) and preserves post-flight edits.
    await waitFor(() => expect(within(region('Versions')).getByText('3 versions.')).toBeInTheDocument());
    expect(screen.getAllByText('Updated RQ on v3').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('region', { name: /saved version/ })).toBeNull();
    expect(contactInput).toHaveValue('followup-v4@uni.edu');
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 3 })?.protocol.researcherContact)
      .toBe('followup-v4@uni.edu');

    // Saving again saves v4 cleanly while preserving Ben's v3 framing update!
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 4\./)).toBeInTheDocument();
    expect(study.current().revision).toBe(4);
    expect(study.current().protocol.researcherContact).toBe('followup-v4@uni.edu');
    expect(study.current().protocol.researchQuestion).toBe('Updated RQ on v3');
  });

  it('rebases an unsaved tab draft seamlessly when Study framing saves a new version on Overview, and preserves conflicts when the interview slice itself changed', async () => {
    const startProtocol = upgradedProtocol();
    startProtocol.researchQuestion = '';
    const study = sharedStudy([upgradedRevision(startProtocol)]);
    const drafts = tabStorage();

    // 1. Ana edits the interview guide at version 1 (no research question yet -> "Add on Overview"), then visits Overview.
    const firstVisit = open({ study, drafts });
    expect(screen.getByRole('link', { name: 'Add on Overview' })).toHaveAttribute('href', `/studies/${STUDY_ID}`);
    rewriteFirstQuestion('How do you verify AI lesson drafts before class?');
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })).not.toBeNull();
    firstVisit.unmount();

    // On Overview, Ana saves a research question (advancing revision from 1 to 2 without touching the interview slice).
    const v1 = study.current();
    await study.portFor(ANA).saveStudyFraming({
      studyId: STUDY_ID,
      base: extractStudyFraming(v1.protocol),
      framing: {
        ...extractStudyFraming(v1.protocol),
        researchQuestion: 'How do secondary teachers verify AI lesson drafts?',
      },
      idempotencyKey: 'ana-overview-rq-v2',
    });
    expect(study.current().revision).toBe(2);

    // Returning to Interview protocol at version 2 rebases Ana's unsaved guide draft onto version 2!
    const secondVisit = open({ study, drafts });
    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit on Overview' })).toHaveAttribute('href', `/studies/${STUDY_ID}`);
    expect(screen.getAllByText('How do secondary teachers verify AI lesson drafts?').length).toBeGreaterThanOrEqual(1);
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })).toBeNull();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 })).not.toBeNull();

    openStage('Interview guide');
    expect(within(guideStage()).getAllByRole('textbox', { name: 'What to ask' })[0])
      .toHaveValue('How do you verify AI lesson drafts before class?');

    // Saving commits version 3 cleanly with zero stale conflict, preserving both the v2 research question and the guide edit.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(study.current().revision).toBe(3);
    expect(study.current().protocol.researchQuestion).toBe('How do secondary teachers verify AI lesson drafts?');
    expect(study.current().protocol.guide.find((item) => item.kind === 'question')).toMatchObject({
      text: 'How do you verify AI lesson drafts before class?',
    });
    secondVisit.unmount();

    // 2. If a teammate edits the interview slice itself while Ana is away, returning preserves her draft against v3's baseSlice so Save surfaces the diff rather than silently clobbering.
    const thirdVisit = open({ study, drafts });
    openStage('Participant consent and ending');
    fireEvent.change(screen.getByRole('textbox', { name: 'Contact' }), { target: { value: 'ana.draft@uni.edu' } });
    thirdVisit.unmount();

    const v3 = study.current();
    await study.portFor(BEN).saveRevision({
      studyId: STUDY_ID,
      expectedRevision: 3,
      protocol: { ...v3.protocol, researcherContact: 'ben.saved@uni.edu' },
      idempotencyKey: 'ben-contact-v4',
    });
    expect(study.current().revision).toBe(4);

    open({ study, drafts });
    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    openStage('Participant consent and ending');
    expect(screen.getByRole('textbox', { name: 'Contact' })).toHaveValue('ana.draft@uni.edu');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('region', { name: /^Ben Okafor saved version 4 while you were editing/ })).toBeInTheDocument();
  });

  it('focuses #interviewer-model-id on Show me when an unlisted custom interviewer model is invalid, both while Stage 3 is open and when settled', async () => {
    open();
    openStage('Live AI interviewer');

    const modelSelect = within(interviewerStage()).getByLabelText('Interviewer model');
    fireEvent.change(modelSelect, { target: { value: '__custom__' } });
    const modelIdInput = within(interviewerStage()).getByRole('textbox', { name: 'Model identifier' });
    expect(modelIdInput).toHaveAttribute('id', 'interviewer-model-id');
    fireEvent.change(modelIdInput, { target: { value: '' } });

    // With Stage 3 open, Save -> Show me focuses #interviewer-model-id immediately.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(modelIdInput);

    // With Stage 3 settled via Escape, Save -> Show me reopens Stage 3 and focuses #interviewer-model-id synchronously!
    closeStage('Live AI interviewer');
    expect(interviewerStage()).toHaveAttribute('data-stage', 'settled');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(interviewerStage()).toHaveAttribute('data-stage', 'open');
    expect(document.activeElement).toBe(within(interviewerStage()).getByRole('textbox', { name: 'Model identifier' }));
  });

  it('fetches /api/providers/models automatically in a live workspace and falls back cleanly on catalog failure', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/providers/models') {
        const live = fallbackProviderCatalog();
        live.providers.openrouter = {
          provider: 'openrouter',
          label: 'OpenRouter',
          configured: true,
          live: true,
          models: [
            {
              id: 'deepseek/deepseek-r2',
              label: 'DeepSeek R2 (Live)',
              desc: 'Live gateway listing',
              supportedEfforts: ['low', 'medium', 'high'],
              defaultEffort: 'medium',
              live: true,
            },
          ],
        };
        return Response.json(live);
      }
      return Response.json({ status: 'revisions', revisions: [], people: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const study = sharedStudy();
    const { unmount } = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'interview-protocol',
          heading: 'Interview protocol',
          role: 'owner',
        }}
        projectId={PROJECT_ID}
        person={ANA}
        start={study.start()}
        port={liveResearcherPorts.protocol}
        versionHref={versionHref}
        drafts={tabStorage()}
      />,
    );

    openStage('Live AI interviewer');
    const modelSelect = within(interviewerStage()).getByLabelText('Interviewer model');
    await waitFor(() =>
      expect(within(modelSelect).getByRole('option', { name: 'DeepSeek R2 (Live)' })).toBeInTheDocument(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/providers/models',
      expect.objectContaining({ method: 'GET' }),
    );
    unmount();

    // Rejected loadCatalog falls back quietly to static SDK_PROVIDER_EFFORTS with zero console noise.
    open({ loadCatalog: () => Promise.reject(new Error('offline')) });
    openStage('Live AI interviewer');
    const effortSelect = within(interviewerStage()).getByLabelText('Thinking') as HTMLSelectElement;
    expect(Array.from(effortSelect.options).map((o) => o.value)).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
  });

  it('closes an open PasteTarget on Escape and restores focus to its trigger without collapsing the parent Stage', () => {
    open();
    openStage('Interview guide');
    expect(guideStage()).toHaveAttribute('data-stage', 'open');

    const pasteTrigger = within(guideStage()).getByRole('button', { name: 'Paste your interview guide' });
    fireEvent.click(pasteTrigger);
    const pasteBox = within(guideStage()).getByRole('textbox', { name: 'Paste your interview guide' });
    expect(document.activeElement).toBe(pasteBox);

    fireEvent.keyDown(pasteBox, { key: 'Escape' });
    expect(guideStage()).toHaveAttribute('data-stage', 'open');
    expect(within(guideStage()).queryByRole('textbox', { name: 'Paste your interview guide' })).toBeNull();
    expect(document.activeElement).toBe(within(guideStage()).getByRole('button', { name: 'Paste your interview guide' }));
  });
});
