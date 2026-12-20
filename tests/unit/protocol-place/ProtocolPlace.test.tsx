import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProtocolPlace } from '@/components/protocol/ProtocolPlace';
import { readDraft, writeDraft } from '@/components/protocol/draftStore';
import type { ProtocolPort } from '@/components/protocol/store';
import type { Person, ProjectRole } from '@/lib/people/types';
import { studyGround } from '@/lib/protocol/ground';
import { INTERVIEWER_VOICE_SENTENCES, VOICE_SENTENCES } from '@/lib/protocol/startingTexts';
import type { StudyRevision } from '@/lib/protocol/types';
import { ANA, BEN, MEI, newProtocol, PROJECT_ID, STUDY_ID, sharedStudy, tabStorage, upgradedProtocol, upgradedRevision } from './fixtures';

const region = (name: string | RegExp) => screen.getByRole('region', { name });
const consent = () => region('Consent page');
const preview = () => within(consent()).getByRole('region', { name: 'What a participant reads' });
const versionHref = (version: number | null) => (version === null ? '/protocol' : `/protocol?version=${version}`);

/** The place as the shell renders it, with its frame, for one person in one tab. */
function open({ who = ANA, role = 'owner', study = sharedStudy(), drafts = tabStorage(), viewing = null, start, refresh, frameGround }: {
  who?: Person;
  role?: ProjectRole;
  study?: ReturnType<typeof sharedStudy>;
  drafts?: Storage;
  viewing?: number | null;
  start?: StudyRevision;
  refresh?: () => void;
  frameGround?: ReturnType<typeof studyGround>;
} = {}) {
  const utils = render(
    <ProtocolPlace
      frame={{ studyId: STUDY_ID, studyName: 'Classroom AI, spring', ground: frameGround, project: { name: 'Teachers and AI', href: '/projects/p' }, place: 'protocol', heading: 'Protocol', role }}
      projectId={PROJECT_ID}
      person={who}
      start={study.start(start)}
      refresh={refresh}
      port={study.portFor(who)}
      versionHref={versionHref}
      viewing={viewing}
      drafts={drafts}
    />,
  );
  return { study, drafts, ...utils };
}

/** Opens a consent block by the words it shows and types new words into its field. */
function rewriteConsentBlock(shown: RegExp, words: string) {
  fireEvent.click(within(consent()).getByRole('button', { name: shown }));
  fireEvent.change(within(consent()).getByRole('textbox', { name: /^Block text/ }), { target: { value: words } });
}

function rewriteFirstQuestion(words: string) {
  fireEvent.click(within(region('Interview guide')).getByRole('button', { name: /How did you first use AI in a lesson\?/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'What to ask' }), { target: { value: words } });
}

/** The text under one label of a `Changes` pair: what that side says, with its marked words. */
const sideOf = (container: HTMLElement, label: string) => within(container).getByText(label).nextElementSibling as HTMLElement;

const unfold = (title: string) => fireEvent.click(within(region(title)).getByRole('button', { name: `Show ${title}` }));

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('the Protocol place', () => {
  it('opens an upgraded 5.4 study with its own words in English and French, beside the participant’s page', () => {
    open();
    expect(within(consent()).getByRole('button', { name: /This study asks teachers how they use AI in lessons/ })).toBeInTheDocument();
    expect(within(preview()).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(within(preview()).getByRole('heading', { name: 'Classroom AI, spring' })).toBeInTheDocument();
    expect(within(region('Interview guide')).getByText('How did you first use AI in a lesson?')).toBeInTheDocument();

    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(consent()).getByRole('button', { name: /Cette étude demande aux enseignants/ })).toBeInTheDocument();
    expect(within(preview()).getByText('Consentement à la recherche')).toBeInTheDocument();
    expect(within(preview()).getByText(/Vous pouvez arrêter à tout moment/)).toBeInTheDocument();
  });

  it('shows a missing translation as a gap in the preview, refuses the save and shows the block', async () => {
    const { study } = open();
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    rewriteConsentBlock(/Cette étude demande/, '');
    expect(within(preview()).getByText('No French text for this block (1)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Add French text for 1 part, or stop offering French\./)).toBeInTheDocument();
    expect(study.saves).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Block text (French)' }));
  });

  it('opens a folded section to show the problem in it', async () => {
    const drafts = tabStorage();
    const draft = upgradedProtocol();
    draft.researchQuestion = 'Why? '.repeat(900);
    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, draft, Date.UTC(2026, 10, 2));
    open({ drafts });
    expect(within(region('About this study')).queryByRole('textbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    await waitFor(() => expect(document.activeElement).toBe(within(region('About this study')).getByRole('textbox', { name: 'Research question' })));
  });

  it('focuses an already-mounted field immediately on “Show me” without arming deferred focus theft', async () => {
    open();
    const nameInput = screen.getByRole('textbox', { name: 'Study name' });
    fireEvent.change(nameInput, { target: { value: 'N'.repeat(250) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(nameInput);

    const tryItButton = screen.getByRole('button', { name: 'Try it' });
    tryItButton.focus();
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(document.activeElement).toBe(tryItButton);
  });

  it('offers a setting’s consent sentence once, and never again after it is removed', () => {
    open();
    unfold('Settings');
    const settings = region('Settings');
    fireEvent.click(within(settings).getByRole('radio', { name: /Browser turns speech into text/ }));
    fireEvent.click(within(settings).getByRole('button', { name: 'Add this sentence to the consent page' }));

    const blocks = within(within(consent()).getByRole('list', { name: 'Consent page' })).getAllByRole('listitem');
    expect(blocks.at(-1)).toHaveTextContent(VOICE_SENTENCES.browser.en!);
    expect(within(settings).getByText(`Added as block ${blocks.length}.`)).toBeInTheDocument();

    fireEvent.click(within(blocks.at(-1)!).getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: `Remove, consent block ${blocks.length}` }));
    expect(within(consent()).queryByText(VOICE_SENTENCES.browser.en!)).toBeNull();
    expect(within(settings).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
  });

  it('offers the sentence for speech turned into text by the study’s AI provider', () => {
    open();
    unfold('Settings');
    const settings = region('Settings');
    fireEvent.click(within(settings).getByRole('radio', { name: /^Study’s AI provider/ }));
    expect(within(settings).getByText(VOICE_SENTENCES.provider.en!)).toBeInTheDocument();
    fireEvent.click(within(settings).getByRole('button', { name: 'Add this sentence to the consent page' }));

    const blocks = within(within(consent()).getByRole('list', { name: 'Consent page' })).getAllByRole('listitem');
    expect(blocks.at(-1)).toHaveTextContent(VOICE_SENTENCES.provider.en!);
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    expect(within(within(consent()).getByRole('list', { name: 'Consent page' })).getAllByRole('listitem').at(-1))
      .toHaveTextContent(VOICE_SENTENCES.provider.fr!);
    expect(within(settings).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();
  });

  it('hides “Study’s AI provider” voice option when the interviewer is Claude or OpenRouter, unless already selected', () => {
    open();
    unfold('Settings');
    const settings = region('Settings');
    const voiceLabel = /^Study’s AI provider/;
    expect(within(settings).getByRole('radio', { name: voiceLabel })).toBeInTheDocument();

    fireEvent.click(within(settings).getByRole('button', { name: /^Change/ }));
    fireEvent.click(within(within(settings).getByRole('group', { name: 'Anthropic Claude' })).getByRole('radio', { name: /Claude Sonnet 5\.5/ }));
    expect(within(settings).queryByRole('radio', { name: voiceLabel })).toBeNull();

    // If a study already has voice: 'provider' when switched to Claude, the active choice stays visible.
    fireEvent.click(within(within(settings).getByRole('group', { name: 'Google Gemini' })).getByRole('radio', { name: /Gemini 3\.8 Flash/ }));
    fireEvent.click(within(settings).getByRole('radio', { name: voiceLabel }));
    fireEvent.click(within(within(settings).getByRole('group', { name: 'Anthropic Claude' })).getByRole('radio', { name: /Claude Sonnet 5\.5/ }));
    expect(within(settings).getByRole('radio', { name: voiceLabel })).toBeChecked();
  });

  it('has the interviewer’s questions spoken, offers the voice service’s sentence only for a voice service, and saves the choice', async () => {
    const { study } = open();
    unfold('Settings');
    const settings = region('Settings');
    const spoken = within(settings).getByRole('group', { name: 'Spoken interviewer questions' });
    expect(within(spoken).getByRole('radio', { name: /^Off\b.*Text only/ })).toBeChecked();

    // The browser's own voice sends nothing anywhere: no sentence to add.
    fireEvent.click(within(spoken).getByRole('radio', { name: /^Participant’s browser\b.*Spoken aloud/ }));
    expect(within(settings).queryByRole('button', { name: 'Add this sentence to the consent page' })).toBeNull();

    // Off again is the version as it was saved, not a change: sticky ActionBar hides.
    fireEvent.click(within(spoken).getByRole('radio', { name: /^Off\b.*Text only/ }));
    expect(document.querySelector('[data-action-bar]')).toBeNull();

    fireEvent.click(within(spoken).getByRole('radio', { name: /^AI voice service\b.*Questions spoken aloud/ }));
    expect(within(settings).getByText(INTERVIEWER_VOICE_SENTENCES.provider.en!)).toBeInTheDocument();
    fireEvent.click(within(settings).getByRole('button', { name: 'Add this sentence to the consent page' }));
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    const blocks = within(within(consent()).getByRole('list', { name: 'Consent page' })).getAllByRole('listitem');
    expect(blocks.at(-1)).toHaveTextContent(INTERVIEWER_VOICE_SENTENCES.provider.fr!);
    expect(within(settings).getByText(`Added as block ${blocks.length}.`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.interviewerVoice).toBe('provider');
    cleanup();

    // Someone who can only read sees the setting as words.
    open({ who: MEI, role: 'read', study });
    expect(within(region('Settings')).getByText(/questions spoken by an AI voice service/)).toBeInTheDocument();
    unfold('Settings');
    expect(within(region('Settings')).getByText('AI voice service · Questions spoken aloud')).toBeInTheDocument();
    expect(within(region('Settings')).queryAllByRole('radio')).toHaveLength(0);
  });

  it('says which model does what in words, with the identifier as a fact, and changes it by name', () => {
    open();
    expect(within(region('Settings')).getByText(/Gemini 3.8 Flash/)).toBeInTheDocument();
    unfold('Settings');
    const settings = region('Settings');
    expect(within(settings).getByText('The interviewer and every reading use Gemini 3.8 Flash.')).toBeInTheDocument();
    expect(within(settings).getByText('gemini-3.8-flash')).toBeInTheDocument();

    fireEvent.click(within(settings).getByRole('button', { name: /^Change/ }));
    fireEvent.click(within(within(settings).getByRole('group', { name: 'Anthropic Claude' })).getByRole('radio', { name: /Claude Sonnet 5\.5/ }));
    expect(within(settings).getByText('The interviewer and every reading use Claude Sonnet 5.5.')).toBeInTheDocument();
    expect(within(settings).getByText('claude-sonnet-5-5')).toBeInTheDocument();

    fireEvent.click(within(settings).getByRole('button', { name: 'Done' }));
    fireEvent.click(within(settings).getByRole('button', { name: 'Choose a model for each part' }));
    expect(within(settings).getByText('The interviewer uses Claude Sonnet 5.5.')).toBeInTheDocument();
    expect(within(settings).getByText('Comparing interviews uses Claude Sonnet 5.5.')).toBeInTheDocument();
  });

  it('“Try it” runs a practice interview on the unsaved draft', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      bodies.push({ url, ...JSON.parse(init.body as string) });
      return Response.json({ reply: { text: 'Tell me about the first lesson.', covered: [], revisit: [], profile: [], concludes: false } });
    }));
    open();
    rewriteConsentBlock(/This study asks teachers/, 'A draft sentence nobody has saved.');
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }));

    expect(screen.getByText(/This is a practice interview\. It uses the study’s model and won’t appear in Interviews\./)).toBeInTheDocument();
    // The practice is the participant's own page, Paper inside the researcher's screen in either theme.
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
    expect(within(consent()).getByRole('textbox', { name: 'Block text (English)' })).toHaveValue('A draft sentence nobody has saved.');
  });

  it('when someone else saved first, says who, shows both texts where they differ, and saves the draft as the next version', async () => {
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
    expect(study.saves.map((save) => [save.by, save.expectedRevision])).toEqual([[ANA.id, 1], [BEN.id, 1], [BEN.id, 2]]);
    expect(study.current().protocol.consent.blocks[0].text.en).toBe('This study asks teachers how they use AI in lessons.\n\nYou may stop at any time.');
  });

  it('keeps a separate draft in each of two tabs, and says “you, in another tab” when the other tab saved first', async () => {
    const study = sharedStudy();
    const start = study.current();
    const tabA = tabStorage();
    const tabB = tabStorage();

    const a = open({ study, start, drafts: tabA });
    rewriteConsentBlock(/This study asks teachers/, 'Written in tab A.');
    a.unmount();
    const b = open({ study, start, drafts: tabB });
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    rewriteFirstQuestion('Written in tab B.');
    b.unmount();

    // Tab A comes back to its own draft and saves it.
    const a2 = open({ study, start, drafts: tabA });
    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    expect(within(region('Interview guide')).queryByText('Written in tab B.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    a2.unmount();

    // Tab B still has only its own draft, from version 1.
    open({ study, start, drafts: tabB });
    expect(within(region('Interview guide')).getByText('Written in tab B.')).toBeInTheDocument();
    expect(within(consent()).queryByText('Written in tab A.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', { name: 'You saved version 2 in another tab while you were editing here; this draft is still here.' });
    expect(sideOf(within(stale).getByText('Consent page (English)').parentElement!, 'Saved version (2), block 1'))
      .toHaveTextContent('removed: Written in removed: tab A.');
  });

  it('restores only this person’s draft from this starting version, and only for someone who can edit', () => {
    const draft = upgradedProtocol();
    draft.name = 'A draft name';
    const at = Date.UTC(2026, 10, 2, 14, 2);
    const drafts = tabStorage();
    writeDraft(drafts, { personId: BEN.id, studyId: STUDY_ID, startingVersion: 1 }, draft, at);
    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 0 }, draft, at);

    open({ drafts });
    expect(screen.getByRole('textbox', { name: 'Study name' })).toHaveValue('Classroom AI, spring');
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    cleanup();

    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, draft, at);
    open({ drafts, role: 'read' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    cleanup();

    open({ drafts });
    expect(screen.getByRole('textbox', { name: 'Study name' })).toHaveValue('A draft name');
    expect(screen.getByText(/Restored your unsaved changes from/)).toBeInTheDocument();
  });

  it('shows a person who can only read the same words, with no controls and one line saying so', () => {
    open({ who: MEI, role: 'read' });
    expect(screen.getByText('You can read this project')).toBeInTheDocument();
    expect(within(within(consent()).getByRole('list')).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    const buttons = screen.queryAllByRole('button').map((button) => button.textContent ?? '');
    expect(buttons.filter((label) => !/what a participant reads|^(Show|Hide)$/.test(label))).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('lists the versions with who saved each and when, and opens one as it was saved', async () => {
    const study = sharedStudy([upgradedRevision()], { 1: { interviews: 4, inProgress: 0 }, 2: { interviews: 1, inProgress: 2 } });
    const start = study.current();
    const ana = open({ study, start });
    rewriteConsentBlock(/This study asks teachers/, 'Ana’s second version.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Saved as version 2\./);

    unfold('Versions');
    const list = await within(region('Versions')).findByRole('list', { name: 'Versions of this protocol' });
    await waitFor(() => expect(within(list).getAllByRole('link')[0]).toHaveTextContent(/saved by Ana Silva/));
    const rows = within(list).getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/protocol', '/protocol?version=1']);
    expect(rows[0]).toHaveTextContent(/Version 2.*current.*saved by Ana Silva.*1 interview.*2 in progress/);
    expect(rows[1]).toHaveTextContent(/Version 1.*written by the upgrade to 6\.0.*4 interviews/);
    ana.unmount();

    open({ study, who: BEN, role: 'write', viewing: 1 });
    expect(await screen.findByText('The current version is 2. An earlier version stays as it was saved and cannot be changed.')).toBeInTheDocument();
    expect(within(within(consent()).getByRole('list')).getByText(/This study asks teachers how they use AI in lessons/)).toBeInTheDocument();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to the current version' })).toHaveAttribute('href', '/protocol');
  });

  it('names a person who has not chosen a name yet by their address, from the reply alone', async () => {
    const noName: Person = { ...BEN, name: null };
    const study = sharedStudy([upgradedRevision()], undefined, [ANA, noName]);
    const ben = open({ study, who: noName, role: 'write' });
    rewriteFirstQuestion('Ben’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(screen.getByText(/saved by b\.okafor@uni\.edu/)).toBeInTheDocument();
    ben.unmount();

    open({ study, start: upgradedRevision() });
    rewriteFirstQuestion('Ana’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('region', { name: 'b.okafor@uni.edu saved version 2 while you were editing; your draft is still here.' })).toBeInTheDocument();
  });

  it('asks the shell to refresh its frame after a save, and not after a refused one', async () => {
    const refresh = vi.fn();
    open({ refresh });
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    rewriteConsentBlock(/Cette étude demande/, '');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Add French text for 1 part/);
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.change(within(consent()).getByRole('textbox', { name: 'Block text (French)' }), { target: { value: 'Une phrase.' } });

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Classroom AI, autumn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/^Saved as version 2\./);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('after a save, and after “Use saved version”, puts focus on the sentence that says what happened', async () => {
    const study = sharedStudy();
    const start = study.current();
    const ana = open({ study, start });
    rewriteConsentBlock(/This study asks teachers/, 'Ana’s first block.');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(document.activeElement).toHaveTextContent(
      'Saved as version 2. Anyone opening the participant link now will see this version.',
    ));
    // Heard once: the focus reads it, and no live region says it again.
    expect(document.activeElement?.closest('[role="status"], [aria-live]')).toBeNull();
    ana.unmount();

    open({ study, start, who: BEN, role: 'write' });
    rewriteFirstQuestion('Ben’s question.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stale = await screen.findByRole('region', { name: /^Ana Silva saved version 2/ });
    fireEvent.click(within(stale).getByRole('button', { name: 'Use saved version' }));
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Showing version 2 as it was saved. Your draft was discarded.'));
    expect(within(consent()).getByRole('button', { name: /Ana’s first block\./ })).toBeInTheDocument();
  });

  it('says so in place when a version cannot be found', async () => {
    open({ viewing: 7 });
    expect(await screen.findByText('There is no version 7 of this study.')).toBeInTheDocument();
    await act(async () => {});
  });

  it('previews a newly picked study colour on the frame before saving, reverts it with focus when discarded, and keeps the saved colour on earlier versions and read-only views', async () => {
    const study = sharedStudy();
    const drafts = tabStorage();
    const initialGround = studyGround(STUDY_ID, study.current().protocol.ground);
    expect(initialGround).not.toBe('cobalt');

    const first = open({ study, drafts, frameGround: 'plum' });
    const frameEl = () => document.querySelector('[data-study]');
    expect(frameEl()).toHaveAttribute('data-ground', initialGround);

    fireEvent.click(screen.getByRole('radio', { name: 'Cobalt' }));
    expect(frameEl()).toHaveAttribute('data-ground', 'cobalt');
    expect(study.saves).toHaveLength(0);

    const discardButton = screen.getByRole('button', { name: 'Discard changes' });
    discardButton.focus();
    fireEvent.click(discardButton);
    expect(frameEl()).toHaveAttribute('data-ground', initialGround);
    expect(document.activeElement).toHaveTextContent('Discarded your unsaved changes.');

    fireEvent.click(screen.getByRole('radio', { name: 'Forest' }));
    expect(frameEl()).toHaveAttribute('data-ground', 'forest');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(study.current().protocol.ground).toBe('forest');
    expect(frameEl()).toHaveAttribute('data-ground', 'forest');
    first.unmount();

    const unsavedPlum = structuredClone(study.current().protocol);
    unsavedPlum.ground = 'plum';
    writeDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 }, unsavedPlum, Date.UTC(2026, 10, 3));

    const reader = open({ study, drafts, who: MEI, role: 'read' });
    expect(frameEl()).toHaveAttribute('data-ground', 'forest');
    reader.unmount();

    const earlier = open({ study, drafts, viewing: 1 });
    expect(await screen.findByText('The current version is 2. An earlier version stays as it was saved and cannot be changed.')).toBeInTheDocument();
    expect(frameEl()).toHaveAttribute('data-ground', 'forest');
    earlier.unmount();

    open({ study, drafts });
    expect(frameEl()).toHaveAttribute('data-ground', 'plum');
    const discardRestored = screen.getByRole('button', { name: 'Discard them' });
    discardRestored.focus();
    fireEvent.click(discardRestored);
    expect(frameEl()).toHaveAttribute('data-ground', 'forest');
    expect(document.activeElement).toHaveTextContent('Discarded your unsaved changes.');
  });

  it('adds an aspect to the interview guide, switches a question to an aspect, and saves both', async () => {
    const { study } = open();
    const guide = region('Interview guide');

    fireEvent.click(within(guide).getByRole('button', { name: /Add to the guide/ }));
    fireEvent.click(within(guide).getByRole('button', { name: 'Aspect' }));
    fireEvent.change(within(guide).getByRole('textbox', { name: 'What to explore' }), {
      target: { value: 'How teachers decide what to check by hand' },
    });
    fireEvent.click(within(guide).getByRole('button', { name: 'Done' }));

    fireEvent.click(within(guide).getByRole('button', { name: /How did you first use AI in a lesson\?/ }));
    fireEvent.click(within(guide).getByRole('radio', { name: 'Aspect' }));
    expect(within(guide).getByRole('textbox', { name: 'What to explore' })).toHaveValue('How did you first use AI in a lesson?');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    const aspects = study.current().protocol.guide.filter((item) => item.kind === 'aspect');
    expect(aspects.map((item) => item.kind === 'aspect' && item.text)).toEqual([
      'How did you first use AI in a lesson?',
      'How teachers decide what to check by hand',
    ]);
  });

  it('omits ActionBar at rest on saved studies, keeps Try it in StudyFrame actions, and says Not saved yet once on /studies/new', () => {
    const saved = open();
    expect(document.querySelector('[data-action-bar]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try it' })).toBeInTheDocument();
    saved.unmount();

    const study = sharedStudy([]);
    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Untitled study',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'protocol',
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
    // "Not saved yet" appears once in StudyFrame rather than echoing in the version line and ActionBar.
    expect(screen.getAllByText('Not saved yet')).toHaveLength(1);
    expect(within(bar).queryByText('Not saved yet')).toBeNull();
    expect(within(bar).queryByText('No unsaved changes')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try it' })).toBeInTheDocument();
    // Single-language new study does not open a dead language editor.
    unfold('Settings');
    const languagesList = within(region('Settings')).getByRole('list', { name: 'Languages' });
    expect(within(languagesList).queryAllByRole('button')).toHaveLength(0);
    expect(within(languagesList).getByText('English')).toBeInTheDocument();
  });

  it('renders Consent Page label and Accept button as click-to-edit rows and focuses them deterministically on “Show me”', async () => {
    open();
    expect(within(consent()).queryByRole('textbox', { name: 'Page label' })).toBeNull();
    expect(within(consent()).queryByRole('textbox', { name: 'Accept button' })).toBeNull();

    // Open Page label, clear French translation, close it, then verify "Show me" reopens and focuses #consent-label.
    fireEvent.click(within(consent()).getByRole('radio', { name: 'French' }));
    fireEvent.click(within(consent()).getByRole('button', { name: /Page label/ }));
    const labelInput = within(consent()).getByRole('textbox', { name: 'Page label' });
    expect(document.activeElement).toBe(labelInput);
    fireEvent.change(labelInput, { target: { value: '' } });
    fireEvent.click(within(consent()).getByRole('button', { name: 'Done' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('button', { name: /Page label/ }));

    fireEvent.click(within(consent()).getByRole('radio', { name: 'English' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Add French text for 1 part/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Page label' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();

    // Clicking Save again while #consent-label is already open still focuses #consent-label on "Show me".
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText(/Add French text for 1 part/);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Page label' }));
  });

  it('moves focus to Undo when removing the second language leaves a single uneditable language row', () => {
    open();
    unfold('Settings');
    const settings = region('Settings');
    const languagesList = within(settings).getByRole('list', { name: 'Languages' });

    fireEvent.click(within(languagesList).getByRole('button', { name: /French/ }));
    fireEvent.click(within(languagesList).getByRole('button', { name: 'Remove, French' }));

    const undo = within(settings).getByRole('button', { name: 'Undo' });
    expect(within(languagesList).queryAllByRole('button')).toHaveLength(0);
    expect(document.activeElement).toBe(undo);
  });

  it('returns focus synchronously to Try it when leaving PracticeInterview via Back to the protocol', async () => {
    open();
    const tryIt = screen.getByRole('button', { name: 'Try it' });
    fireEvent.click(tryIt);

    const back = await screen.findByRole('button', { name: 'Back to the protocol' });
    fireEvent.click(back);

    const returnedTryIt = screen.getByRole('button', { name: 'Try it' });
    expect(document.activeElement).toBe(returnedTryIt);
  });

  it('preserves edits typed while saveRevision is in flight, advances base, keeps ActionBar dirty without stealing focus, and saves post-flight edits as the next version', async () => {
    const study = sharedStudy();
    const drafts = tabStorage();
    const basePort = study.portFor(ANA);
    let releaseFirstSave: (() => void) | null = null;
    const expectedRevisions: number[] = [];

    const port: ProtocolPort = {
      ...basePort,
      async saveRevision(input) {
        expectedRevisions.push(input.expectedRevision);
        if (expectedRevisions.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstSave = resolve;
          });
        }
        return basePort.saveRevision(input);
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'protocol',
          heading: 'Protocol',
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

    const nameInput = screen.getByRole('textbox', { name: 'Study name' });
    fireEvent.change(nameInput, { target: { value: 'Classroom AI, spring v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(releaseFirstSave).not.toBeNull());

    // Type further edits while version 2 save is still in flight.
    nameInput.focus();
    fireEvent.change(nameInput, { target: { value: 'Classroom AI, spring v3' } });
    expect(document.activeElement).toBe(nameInput);

    // Resolve version 2 save.
    await act(async () => {
      releaseFirstSave!();
    });

    // Base advanced to version 2, post-flight draft is preserved, focus stays on the input, and ActionBar remains dirty.
    expect(screen.getByText(/Version 2/)).toBeInTheDocument();
    expect(nameInput).toHaveValue('Classroom AI, spring v3');
    expect(document.activeElement).toBe(nameInput);
    expect(screen.queryByText(/^Saved as version 2\./)).toBeNull();
    const bar = document.querySelector('[data-action-bar]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(within(bar).getByText(/Unsaved changes/)).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Save' })).not.toBeDisabled();
    expect(within(bar).getByRole('button', { name: 'Discard changes' })).toBeInTheDocument();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 })).toBeNull();
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 })?.protocol.name)
      .toBe('Classroom AI, spring v3');

    // Saving again sends expectedRevision: 2 and stores version 3 with the post-flight edits.
    fireEvent.click(within(bar).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(expectedRevisions).toEqual([1, 2]);
    expect(study.current().revision).toBe(3);
    expect(study.current().protocol.name).toBe('Classroom AI, spring v3');
  });

  it('switches to the offending language synchronously on “Show me” for localized too-long errors in thank-you, consent label, accept button, and consent block', async () => {
    const thankYou = () => region('Thank-you page');

    // 1. Thank-you text too long in French while viewing English.
    const tyDraft = upgradedProtocol();
    tyDraft.thankYou.fr = 'a'.repeat(4001);
    const tyDrafts = tabStorage();
    writeDraft(tyDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, tyDraft, Date.UTC(2026, 10, 2));
    const ty = open({ drafts: tyDrafts });
    expect(within(thankYou()).getByRole('radio', { name: 'English' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(thankYou()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(thankYou()).getByRole('textbox', { name: 'Thank-you text (French)' }));
    ty.unmount();

    // 2. Consent label too long in French while viewing English.
    const labelDraft = upgradedProtocol();
    labelDraft.consent.label.fr = 'b'.repeat(201);
    const labelDrafts = tabStorage();
    writeDraft(labelDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, labelDraft, Date.UTC(2026, 10, 2));
    const lbl = open({ drafts: labelDrafts });
    expect(within(consent()).getByRole('radio', { name: 'English' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    const labelInput = within(consent()).getByRole('textbox', { name: 'Page label' });
    expect(labelInput).toHaveValue('b'.repeat(201));
    expect(document.activeElement).toBe(labelInput);
    lbl.unmount();

    // 3. Consent accept button too long in French while viewing English.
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

    // 4. Consent block too long in French while viewing English (both closed and already open).
    const blockDraft = upgradedProtocol();
    blockDraft.consent.blocks[0].text.fr = 'd'.repeat(20001);
    const blockDrafts = tabStorage();
    writeDraft(blockDrafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, blockDraft, Date.UTC(2026, 10, 2));
    open({ drafts: blockDrafts });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Block text (French)' }));

    // Leave block 0 open, switch back to English, click Save -> Show me: switches back to French and refocuses block 0.
    fireEvent.click(within(consent()).getByRole('radio', { name: 'English' }));
    expect(within(consent()).getByRole('textbox', { name: 'Block text (English)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^1 part of this protocol can.t be saved as written\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(within(consent()).getByRole('radio', { name: 'French' })).toBeChecked();
    expect(document.activeElement).toBe(within(consent()).getByRole('textbox', { name: 'Block text (French)' }));
  });

  it('clears the restored notice on save, disables Use saved version while saving, and prevents overlapping retry/check calls', async () => {
    // 1. Restored notice clears when saving starts so Discard cannot race an in-flight save.
    const study1 = sharedStudy();
    const drafts1 = tabStorage();
    const restoredDraft = upgradedProtocol();
    restoredDraft.name = 'Restored name';
    writeDraft(drafts1, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 1 }, restoredDraft, Date.UTC(2026, 10, 2));

    let releaseSave1: (() => void) | null = null;
    const basePort1 = study1.portFor(ANA);
    const port1: ProtocolPort = {
      ...basePort1,
      async saveRevision(input) {
        await new Promise<void>((resolve) => {
          releaseSave1 = resolve;
        });
        return basePort1.saveRevision(input);
      },
    };

    const first = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'protocol',
          heading: 'Protocol',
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
    // Restored notice and its Discard button are gone while saving.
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
      protocol: { ...start2.protocol, name: 'Ben’s version' },
      idempotencyKey: 'ben-v2',
    });

    let saveCalls2 = 0;
    let releaseSave2: (() => void) | null = null;
    const basePort2 = study2.portFor(ANA);
    const port2: ProtocolPort = {
      ...basePort2,
      async saveRevision(input) {
        saveCalls2 += 1;
        if (saveCalls2 === 2) {
          await new Promise<void>((resolve) => {
            releaseSave2 = resolve;
          });
        }
        return basePort2.saveRevision(input);
      },
    };

    const second = render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'protocol',
          heading: 'Protocol',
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

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Ana’s version' } });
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
    expect(study2.current().protocol.name).toBe('Ana’s version');
    second.unmount();

    // 3. Overlapping Try again clicks while a save retry is in flight only issue one saveRevision call.
    const study3 = sharedStudy();
    let saveCalls3 = 0;
    let releaseRetry: (() => void) | null = null;
    const basePort3 = study3.portFor(ANA);
    const port3: ProtocolPort = {
      ...basePort3,
      async saveRevision(input) {
        saveCalls3 += 1;
        if (saveCalls3 === 1) return { status: 'unavailable' };
        await new Promise<void>((resolve) => {
          releaseRetry = resolve;
        });
        return basePort3.saveRevision(input);
      },
    };

    render(
      <ProtocolPlace
        frame={{
          studyId: STUDY_ID,
          studyName: 'Classroom AI, spring',
          project: { name: 'Teachers and AI', href: '/projects/p' },
          place: 'protocol',
          heading: 'Protocol',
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

    fireEvent.change(screen.getByRole('textbox', { name: 'Study name' }), { target: { value: 'Retry once' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('That didn’t go through. Nothing was saved.')).toBeInTheDocument();

    const tryAgain = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(tryAgain);
    await waitFor(() => expect(releaseRetry).not.toBeNull());
    // Clicking Try again a second time while in flight must NOT start an overlapping save.
    fireEvent.click(tryAgain);
    expect(saveCalls3).toBe(2);

    await act(async () => {
      releaseRetry!();
    });
    expect(await screen.findByText(/^Saved as version 2\./)).toBeInTheDocument();
    expect(saveCalls3).toBe(2);
  });

  it('confirms an ambiguous save via Check against the attempted protocol while preserving edits typed afterwards', async () => {
    const study = sharedStudy();
    const drafts = tabStorage();
    const basePort = study.portFor(ANA);
    let firstSave = true;

    const port: ProtocolPort = {
      ...basePort,
      async saveRevision(input) {
        const reply = await basePort.saveRevision(input);
        if (firstSave) {
          firstSave = false;
          // Server committed version 2, but the reply was lost in transit.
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
          place: 'protocol',
          heading: 'Protocol',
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

    const nameInput = screen.getByRole('textbox', { name: 'Study name' });
    fireEvent.change(nameInput, { target: { value: 'Ambiguous v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('We couldn’t confirm whether that was saved.')).toBeInTheDocument();

    // Researcher types further edits before clicking Check.
    fireEvent.change(nameInput, { target: { value: 'Follow-up v3' } });

    fireEvent.click(screen.getByRole('button', { name: 'Check' }));

    // Check recognizes version 2 matched the attempted protocol (not a stale conflict!) and preserves v3 edits.
    await waitFor(() => expect(screen.getByText(/Version 2/)).toBeInTheDocument());
    expect(screen.queryByRole('region', { name: /saved version 2 while you were editing/ })).toBeNull();
    expect(nameInput).toHaveValue('Follow-up v3');
    expect(readDraft(drafts, { personId: ANA.id, studyId: STUDY_ID, startingVersion: 2 })?.protocol.name)
      .toBe('Follow-up v3');

    // Saving again saves v3 cleanly as version 3.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved as version 3\./)).toBeInTheDocument();
    expect(study.current().revision).toBe(3);
    expect(study.current().protocol.name).toBe('Follow-up v3');
  });
});
